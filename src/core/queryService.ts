/**
 * 查詢服務：年度分批查詢、合併去重、雙軌完整性核對與 24 小時快照快取。
 */

import { recordsMatchingKeywords } from './filter';
import {
  type ExamRecord,
  type OfficialCounts,
  type ParsedCounts,
  ParseStatus,
  type QuerySnapshot,
  type QuerySpec,
  SOURCE_PAGE,
  type YearDiagnostics,
  querySpecCachePayload,
  querySpecYears,
  stableHash,
} from './models';
import { type KeywordTuple } from './moexClient';
import { RULE_VERSION, parseResultPage } from './parser';

export const MAX_YEARS = 20;
export const DEFAULT_CACHE_TTL_MS = 24 * 3600 * 1000;

export class QueryCancelledError extends Error {
  constructor(message = '查詢已取消') {
    super(message);
    this.name = 'QueryCancelledError';
  }
}

export interface SearchClientPort {
  search(params: {
    yearRoc: number;
    examCode?: string;
    keywords?: KeywordTuple | null;
    signal?: AbortSignal;
  }): Promise<string>;
  reset?(): Promise<void>;
}

export interface SnapshotStorePort {
  findFreshSnapshot(cacheKey: string, ttlMs: number, now?: number): Promise<QuerySnapshot | null>;
  saveSnapshot(snapshot: QuerySnapshot): Promise<void>;
}

export type QueryProgressCallback = (
  completed: number,
  total: number,
  diag: YearDiagnostics,
) => void;

export interface QueryServiceOptions {
  client: SearchClientPort;
  store?: SnapshotStorePort;
  cacheTtlMs?: number;
  sourceUrl?: string;
  parserVersion?: string;
  now?: () => number;
}

export class QueryService {
  private readonly client: SearchClientPort;
  private readonly store?: SnapshotStorePort;
  private readonly cacheTtlMs: number;
  private readonly sourceUrl: string;
  private readonly parserVersion: string;
  private readonly nowFn: () => number;

  constructor(options: QueryServiceOptions) {
    this.client = options.client;
    this.store = options.store;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.sourceUrl = options.sourceUrl ?? SOURCE_PAGE;
    this.parserVersion = options.parserVersion ?? RULE_VERSION;
    this.nowFn = options.now ?? (() => Date.now());
  }

  cacheKey(spec: QuerySpec): string {
    const payload = [querySpecCachePayload(spec), this.sourceUrl, this.parserVersion].join('|');
    return stableHash(payload, 32);
  }

  async query(
    spec: QuerySpec,
    options: {
      forceRefresh?: boolean;
      onProgress?: QueryProgressCallback;
      signal?: AbortSignal;
    } = {},
  ): Promise<QuerySnapshot> {
    const { forceRefresh = false, onProgress, signal } = options;
    const years = querySpecYears(spec);
    if (years.length === 0) {
      throw new Error('年度範圍無效');
    }
    if (years.length > MAX_YEARS) {
      throw new Error(`年度範圍過大（${years.length} 年），單次最多 ${MAX_YEARS} 年`);
    }

    const key = this.cacheKey(spec);
    if (!forceRefresh && this.store) {
      const cached = await this.store.findFreshSnapshot(key, this.cacheTtlMs, this.nowFn());
      if (cached) {
        cached.years.forEach((diag, idx) => onProgress?.(idx + 1, cached.years.length, diag));
        return { ...cached, cached: true };
      }
    }

    const keywords: KeywordTuple = [
      spec.examNameKeyword.trim(),
      spec.categoryKeyword.trim(),
      spec.subjectKeyword.trim(),
    ];
    const hasKeywords = Boolean(keywords[0] || keywords[1] || keywords[2]);
    let useServerKeywords = hasKeywords;

    const recordMap = new Map<string, ExamRecord>();
    const diagnostics: YearDiagnostics[] = [];
    const warnings: string[] = [];
    let expectedRecords = 0;
    const pendingYearSnapshots: QuerySnapshot[] = [];

    for (let i = 0; i < years.length; i++) {
      if (signal?.aborted) {
        throw new QueryCancelledError();
      }
      const year = years[i];
      const singleSpec: QuerySpec = { ...spec, startYear: year, endYear: year };
      const singleKey = this.cacheKey(singleSpec);

      let cachedYear: QuerySnapshot | null = null;
      if (!forceRefresh && years.length > 1 && this.store) {
        cachedYear = await this.store.findFreshSnapshot(singleKey, this.cacheTtlMs, this.nowFn());
      }

      if (cachedYear && cachedYear.years.length === 1) {
        const diag = cachedYear.years[0];
        diagnostics.push(diag);
        expectedRecords += cachedYear.records.length;
        for (const rec of cachedYear.records) {
          if (!recordMap.has(rec.recordId)) {
            recordMap.set(rec.recordId, rec);
          }
        }
        onProgress?.(i + 1, years.length, diag);
        continue;
      }

      let html: string;
      try {
        html = await this.client.search({
          yearRoc: year,
          examCode: spec.examCode,
          keywords: useServerKeywords ? keywords : null,
          signal,
        });
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          throw new QueryCancelledError();
        }
        if (useServerKeywords) {
          // 伺服端關鍵字查詢失敗時，整批回退至完整查詢＋本機篩選（SPEC §3.1）
          warnings.push('伺服端關鍵字前篩失敗，改用完整查詢並於本機套用關鍵字過濾');
          useServerKeywords = false;
          if (this.client.reset) {
            await this.client.reset();
          }
          // 若先前已有部分年度結果，重新開始確保整份快照範圍一致
          if (i > 0) {
            recordMap.clear();
            diagnostics.length = 0;
            pendingYearSnapshots.length = 0;
            expectedRecords = 0;
            i = -1;
            continue;
          }
          html = await this.client.search({
            yearRoc: year,
            examCode: spec.examCode,
            keywords: null,
            signal,
          });
        } else {
          throw err;
        }
      }

      const page = parseResultPage(html, { sourceUrl: this.sourceUrl });
      const yearDiag: YearDiagnostics = {
        year,
        status: page.status,
        official: page.officialCounts,
        parsed: page.parsedCounts,
        statsText: page.statsText,
        warnings: page.warnings,
      };
      diagnostics.push(yearDiag);

      const pageRecords = hasKeywords
        ? recordsMatchingKeywords(page.records, {
            examName: keywords[0],
            category: keywords[1],
            subject: keywords[2],
          })
        : page.records;

      expectedRecords += pageRecords.length;
      for (const rec of pageRecords) {
        if (!recordMap.has(rec.recordId)) {
          recordMap.set(rec.recordId, rec);
        }
      }

      if (
        years.length > 1 &&
        (page.status === ParseStatus.OK || page.status === ParseStatus.OK_WITH_DIFF)
      ) {
        const yearAcquired = new Date(this.nowFn()).toISOString();
        pendingYearSnapshots.push({
          snapshotId: `snap-${stableHash(`${singleKey}${yearAcquired}${pageRecords.length}`, 20)}`,
          cacheKey: singleKey,
          spec: singleSpec,
          records: pageRecords,
          status: page.status,
          years: [yearDiag],
          acquiredAt: yearAcquired,
          parserVersion: this.parserVersion,
          sourceUrl: this.sourceUrl,
          warnings: [...page.warnings],
          cached: false,
        });
      }

      onProgress?.(i + 1, years.length, yearDiag);
    }

    if (signal?.aborted) {
      throw new QueryCancelledError();
    }

    const records = Array.from(recordMap.values());
    const evaluation = this.evaluate(diagnostics, records, expectedRecords);
    warnings.push(...evaluation.warnings);

    const acquiredAt = new Date(this.nowFn()).toISOString();
    const snapshot: QuerySnapshot = {
      snapshotId: `snap-${stableHash(`${key}${acquiredAt}${records.length}`, 20)}`,
      cacheKey: key,
      spec,
      records,
      status: evaluation.status,
      years: diagnostics,
      acquiredAt,
      parserVersion: this.parserVersion,
      sourceUrl: this.sourceUrl,
      warnings,
      cached: false,
    };

    if (
      this.store &&
      (snapshot.status === ParseStatus.OK ||
        snapshot.status === ParseStatus.OK_WITH_DIFF ||
        snapshot.status === ParseStatus.NO_RESULT)
    ) {
      for (const sub of pendingYearSnapshots) {
        await this.store.saveSnapshot(sub);
      }
      await this.store.saveSnapshot(snapshot);
    }

    return snapshot;
  }

  private evaluate(
    diagnostics: readonly YearDiagnostics[],
    mergedRecords: readonly ExamRecord[],
    expectedRecords: number,
  ): {
    status: ParseStatus;
    totalsOfficial: OfficialCounts | null;
    totalsParsed: ParsedCounts;
    warnings: string[];
  } {
    const warnings: string[] = [];
    let hasOfficial = false;
    let offExams = 0;
    let offCats = 0;
    let offSubs = 0;
    let pExams = 0;
    let pCats = 0;
    let pSubs = 0;
    let dupRows = 0;

    for (const d of diagnostics) {
      if (d.official) {
        hasOfficial = true;
        offExams += d.official.exams;
        offCats += d.official.categories;
        offSubs += d.official.subjects;
      }
      pExams += d.parsed.exams;
      pCats += d.parsed.categories;
      pSubs += d.parsed.subjects;
      dupRows += d.parsed.duplicateRows;
      warnings.push(...d.warnings);
    }

    const totalsOfficial: OfficialCounts | null = hasOfficial
      ? { exams: offExams, categories: offCats, subjects: offSubs }
      : null;
    const totalsParsed: ParsedCounts = {
      exams: pExams,
      categories: pCats,
      subjects: pSubs,
      duplicateRows: dupRows,
    };

    const statuses = diagnostics.map((d) => d.status);
    if (statuses.includes(ParseStatus.ERROR_PAGE)) {
      return { status: ParseStatus.ERROR_PAGE, totalsOfficial, totalsParsed, warnings };
    }
    if (statuses.includes(ParseStatus.STRUCTURE_CHANGED)) {
      return { status: ParseStatus.STRUCTURE_CHANGED, totalsOfficial, totalsParsed, warnings };
    }
    if (statuses.includes(ParseStatus.LIMIT_EXCEEDED)) {
      return { status: ParseStatus.LIMIT_EXCEEDED, totalsOfficial, totalsParsed, warnings };
    }
    if (statuses.includes(ParseStatus.INCOMPLETE)) {
      return { status: ParseStatus.INCOMPLETE, totalsOfficial, totalsParsed, warnings };
    }

    if (mergedRecords.length !== expectedRecords) {
      warnings.push(
        `跨年度合併後發生紀錄重複（預期 ${expectedRecords} 筆、去重後 ${mergedRecords.length} 筆），標示結果未完整`,
      );
      return { status: ParseStatus.INCOMPLETE, totalsOfficial, totalsParsed, warnings };
    }

    if (statuses.every((s) => s === ParseStatus.NO_RESULT) || mergedRecords.length === 0) {
      return { status: ParseStatus.NO_RESULT, totalsOfficial, totalsParsed, warnings };
    }

    if (statuses.includes(ParseStatus.OK_WITH_DIFF)) {
      return { status: ParseStatus.OK_WITH_DIFF, totalsOfficial, totalsParsed, warnings };
    }

    return { status: ParseStatus.OK, totalsOfficial, totalsParsed, warnings };
  }
}
