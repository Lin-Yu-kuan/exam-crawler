/**
 * 共用資料模型、列舉、穩定 ID 與文字正規化（純邏輯，不做任何 I/O）。
 */

import { sha256TextSync } from './sha256';

export const SOURCE_PAGE = 'https://wwwq.moex.gov.tw/exam/wFrmExamQandASearch.aspx';
export const ASSET_ENDPOINT = 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx';
export const ID_STRATEGY_VERSION = 'moex-v1';
export const PAPER_GROUP_RULE_VERSION = 'paper-v1';

export const MIN_YEAR = 81;
export const MAX_YEAR = 115;

export enum QuestionType {
  ESSAY = '申論題',
  CHOICE = '測驗題',
  MIXED = '混合題',
  UNKNOWN = '未確認',
}

export enum AssetRole {
  QUESTION = '試題',
  CHOICE_ANSWER = '測驗答案',
  OTHER = '其他',
}

export enum AssetScope {
  SUBJECT = '考科',
  EXAM = '考試',
}

export enum ParseStatus {
  OK = '完整',
  OK_WITH_DIFF = '完整（統計差異）',
  NO_RESULT = '無結果',
  LIMIT_EXCEEDED = '結果過大',
  INCOMPLETE = '結果未完整',
  ERROR_PAGE = '來源錯誤頁',
  STRUCTURE_CHANGED = '結構變更',
}

export enum AttachmentStatus {
  PENDING = '待下載',
  DOWNLOADING = '下載中',
  VERIFYING = '驗證中',
  COMPLETED = '已完成',
  SKIPPED = '已略過',
  FAILED = '失敗',
  CANCELLED = '已取消',
}

export enum TaskStatus {
  PENDING = '待開始',
  QUERYING = '查詢中',
  SELECTING = '待勾選',
  DOWNLOADING = '下載中',
  CANCELLING = '取消中',
  CANCELLED = '已取消',
  COMPLETED = '完成',
  PARTIAL = '部分完成',
  FAILED = '失敗',
}

export enum PdfStatus {
  VALID = '有效',
  INVALID = '無效',
  SNIFF_FAILED = '嗅探失敗',
}

export interface TypeEvidence {
  readonly questionType: QuestionType;
  readonly source: string;
  readonly reason: string;
  readonly ruleVersion: string;
  readonly conflicted?: boolean;
}

export interface PdfInspection {
  readonly status: PdfStatus;
  readonly reasonCode: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly pageCount: number | null;
  readonly hasText: boolean;
  readonly textLength: number;
  readonly textPreview: string;
  readonly evidence: TypeEvidence;
  readonly elapsedMs: number;
}

export interface ExamAsset {
  readonly assetId: string;
  readonly officialId: string | null;
  readonly role: AssetRole;
  readonly originalLabel: string;
  readonly url: string;
  readonly observedAt: string;
  readonly sourceVersion: string | null;
  readonly evidence: TypeEvidence;
  readonly scope: AssetScope;
  readonly contentHint: string | null;
}

export interface ExamRecord {
  readonly recordId: string;
  readonly officialId: string | null;
  readonly year: number;
  readonly examName: string;
  readonly examShortName: string | null;
  readonly category: string;
  readonly subject: string;
  readonly level: string | null;
  readonly sourcePage: string;
  readonly assets: readonly ExamAsset[];
  readonly examNameKey: string;
  readonly categoryKey: string;
  readonly subjectKey: string;
  readonly observedAt: string;
  readonly idStrategy: string;
}

export interface OfficialCounts {
  readonly exams: number;
  readonly categories: number;
  readonly subjects: number;
}

export interface ParsedCounts {
  readonly exams: number;
  readonly categories: number;
  readonly subjects: number;
  readonly duplicateRows: number;
}

export interface ParsedPage {
  readonly status: ParseStatus;
  readonly records: readonly ExamRecord[];
  readonly examAssets: readonly ExamAsset[];
  readonly officialCounts: OfficialCounts | null;
  readonly parsedCounts: ParsedCounts;
  readonly statsText: string;
  readonly sourceUrl: string;
  readonly observedAt: string;
  readonly warnings: readonly string[];
}

export interface SelectOption {
  readonly value: string;
  readonly text: string;
  readonly selected: boolean;
}

export interface SearchFormPage {
  readonly action: string;
  readonly hiddenFields: Record<string, string>;
  readonly yearOptions: readonly SelectOption[];
  readonly examOptions: readonly SelectOption[];
  readonly controlNames: readonly string[];
  readonly postbackTargets: readonly string[];
  readonly textFields: readonly string[];
  readonly selectValues: Record<string, string>;
}

export interface QuerySpec {
  readonly startYear: number;
  readonly endYear: number;
  readonly examCode: string;
  readonly examNameKeyword: string;
  readonly categoryKeyword: string;
  readonly subjectKeyword: string;
}

export interface YearDiagnostics {
  readonly year: number;
  readonly status: ParseStatus;
  readonly official: OfficialCounts | null;
  readonly parsed: ParsedCounts;
  readonly statsText: string;
  readonly warnings: readonly string[];
}

export interface QuerySnapshot {
  readonly snapshotId: string;
  readonly cacheKey: string;
  readonly spec: QuerySpec;
  readonly records: readonly ExamRecord[];
  readonly status: ParseStatus;
  readonly years: readonly YearDiagnostics[];
  readonly acquiredAt: string;
  readonly parserVersion: string;
  readonly sourceUrl: string;
  readonly warnings: readonly string[];
  readonly cached: boolean;
}

const WHITESPACE_RE = /\s+/g;

export function normalizeText(text: string | null | undefined): string {
  const normalized = (text ?? '').normalize('NFKC');
  return normalized.replace(WHITESPACE_RE, ' ').trim();
}

export function compactKey(text: string | null | undefined): string {
  return normalizeText(text).replace(WHITESPACE_RE, '').toLowerCase();
}

export function stableHash(payload: string, length = 16): string {
  return sha256TextSync(payload).slice(0, length);
}

export function isSnapshotComplete(status: ParseStatus): boolean {
  return status === ParseStatus.OK || status === ParseStatus.OK_WITH_DIFF;
}

export function parseStatusMessage(status: ParseStatus): string {
  switch (status) {
    case ParseStatus.OK:
      return '查詢結果完整';
    case ParseStatus.OK_WITH_DIFF:
      return '查詢結果完整，但官方統計與實際列數有差異（已保留兩組數字）';
    case ParseStatus.NO_RESULT:
      return '查無符合條件的資料';
    case ParseStatus.LIMIT_EXCEEDED:
      return '查詢結果超過官方上限，請縮小查詢條件';
    case ParseStatus.INCOMPLETE:
      return '查詢結果未完整，統計筆數與實際列數不一致';
    case ParseStatus.ERROR_PAGE:
      return '來源回應為錯誤頁，查詢未成功';
    case ParseStatus.STRUCTURE_CHANGED:
      return '來源頁面結構與預期不同，無法完成解析';
  }
}

export function querySpecYears(spec: QuerySpec): number[] {
  const years: number[] = [];
  for (let y = spec.startYear; y <= spec.endYear; y++) {
    years.push(y);
  }
  return years;
}

export function querySpecCachePayload(spec: QuerySpec): string {
  return [
    String(spec.startYear),
    String(spec.endYear),
    spec.examCode,
    compactKey(spec.examNameKeyword),
    compactKey(spec.categoryKeyword),
    compactKey(spec.subjectKeyword),
  ].join('|');
}

export function validateQueryInputs(startYear: number, endYear: number): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || startYear <= 0 || endYear <= 0) {
    errors.push('年度必須是正的民國年');
    return errors;
  }
  if (startYear > endYear) {
    errors.push('起年不得大於迄年');
  }
  if (startYear < MIN_YEAR || endYear > MAX_YEAR) {
    errors.push(`年度需介於民國 ${MIN_YEAR}～${MAX_YEAR} 年`);
  }
  return errors;
}

export function buildRecordId(
  examCode: string | null,
  categoryCode: string | null,
  subjectCode: string | null,
  examName: string,
  category: string,
  subject: string,
): { recordId: string; officialId: string | null; idStrategy: string } {
  if (examCode && categoryCode && subjectCode) {
    const officialId = `moex:${examCode}:${categoryCode}:${subjectCode}`;
    return { recordId: officialId, officialId, idStrategy: ID_STRATEGY_VERSION };
  }
  const payload = [compactKey(examName), compactKey(category), compactKey(subject)].join('|');
  return {
    recordId: `h1:${stableHash(payload)}`,
    officialId: null,
    idStrategy: ID_STRATEGY_VERSION,
  };
}

export function buildAssetId(recordId: string, roleCode: string, ordinal: number): string {
  return `${recordId}#${roleCode.toLowerCase()}${ordinal}`;
}

export function buildExamAssetId(examCode: string | null, roleCode: string, ordinal = 1): string {
  const key = examCode || stableHash(`${roleCode}${ordinal}`, 12);
  return `exam:${key}#${roleCode.toLowerCase()}${ordinal}`;
}

export function paperGroupKey(asset: ExamAsset): string | null {
  if (asset.scope !== AssetScope.SUBJECT || !asset.officialId) {
    return null;
  }
  const parts = asset.officialId.split(':');
  if (parts.length !== 5 || parts[0] !== 'moex') {
    return null;
  }
  const [, examCode, , subjectCode, typeAndSeq] = parts;
  if (!examCode || !subjectCode || !typeAndSeq) {
    return null;
  }
  if (typeAndSeq[0] === 'A' || typeAndSeq[0] === 'B') {
    return null;
  }
  return `paper:${examCode}:${subjectCode}:${typeAndSeq}`;
}
