import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import 'fake-indexeddb/auto';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { freezeSelection } from '../src/core/filter';
import {
  AssetRole,
  AssetScope,
  AttachmentStatus,
  type ExamRecord,
  ParseStatus,
  type QuerySnapshot,
  QuestionType,
  SOURCE_PAGE,
  TaskStatus,
} from '../src/core/models';
import { DEFAULT_TEMPLATES } from '../src/core/pathBuilder';
import { extractFirstPageInProcess } from '../src/core/pdfInspector';
import { RateLimiter } from '../src/core/rateLimiter';
import { TaskService } from '../src/core/taskService';
import { buildTaskZip } from '../src/core/zipExporter';
import { MemoryFileSystemAdapter } from '../src/storage/fileSystemAdapter';
import { ManifestStore } from '../src/storage/manifestStore';

const PDF_MIXED = new Uint8Array(
  readFileSync(resolve(__dirname, 'fixtures/pdf/112090_301_0101_Q.pdf')),
);
const PDF_CHOICE = new Uint8Array(
  readFileSync(resolve(__dirname, 'fixtures/pdf/113010_501_0101_Q.pdf')),
);

function buildSnapshot(records: ExamRecord[]): QuerySnapshot {
  return {
    snapshotId: 'snap-test-1',
    cacheKey: 'cache-test-1',
    spec: {
      startYear: 112,
      endYear: 112,
      examCode: '',
      examNameKeyword: '',
      categoryKeyword: '',
      subjectKeyword: '',
    },
    records,
    status: ParseStatus.OK,
    years: [],
    acquiredAt: '2026-11-01T00:00:00+00:00',
    parserVersion: 'html-v1',
    sourceUrl: SOURCE_PAGE,
    warnings: [],
    cached: false,
  };
}

describe('TaskService — 試卷共用下載、原地搬移重組、清理重複檔與 ZIP 匯出', () => {
  it('同試卷群組僅發送 1 次網路請求，切換歸檔模式後原地搬移不重抓並能安全匯出 ZIP', async () => {
    const rec1: ExamRecord = {
      recordId: 'moex:112090:301:0101',
      officialId: 'moex:112090:301:0101',
      year: 112,
      examName: '112年公務人員高等考試三級考試',
      examShortName: null,
      category: '一般行政',
      subject: '國文',
      level: null,
      sourcePage: SOURCE_PAGE,
      examNameKey: '112年公務人員高等考試三級考試',
      categoryKey: '一般行政',
      subjectKey: '國文',
      observedAt: '2026-11-01T00:00:00+00:00',
      idStrategy: 'moex-v1',
      assets: [
        {
          assetId: 'moex:112090:301:0101#q1',
          officialId: 'moex:112090:301:0101:Q1',
          role: AssetRole.QUESTION,
          originalLabel: '試題',
          url: 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=Q&code=112090&c=301&s=0101&q=1',
          observedAt: '2026-11-01T00:00:00+00:00',
          sourceVersion: null,
          evidence: {
            questionType: QuestionType.UNKNOWN,
            source: 'html',
            reason: '',
            ruleVersion: 'html-v1',
          },
          scope: AssetScope.SUBJECT,
          contentHint: 'pdf',
        },
      ],
    };

    // 跨類科共用同一試卷（examCode=112090, subjectCode=0101, Q1）
    const rec2: ExamRecord = {
      ...rec1,
      recordId: 'moex:112090:302:0101',
      officialId: 'moex:112090:302:0101',
      category: '人事行政',
      categoryKey: '人事行政',
      assets: [
        {
          ...rec1.assets[0],
          assetId: 'moex:112090:302:0101#q1',
          officialId: 'moex:112090:302:0101:Q1',
          url: 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=Q&code=112090&c=302&s=0101&q=1',
        },
      ],
    };

    let networkHits = 0;
    const mockFetch: typeof fetch = async () => {
      networkHits += 1;
      return new Response(PDF_MIXED, {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(PDF_MIXED.byteLength),
        },
      });
    };

    const fs = new MemoryFileSystemAdapter('測試題庫');
    const store = new ManifestStore(`test-task-db-${Date.now()}`);
    const limiter = new RateLimiter({
      minIntervalMs: 0,
      maxIntervalMs: 0,
      sleep: async () => undefined,
    });

    const service = new TaskService({
      fs,
      store,
      rateLimiter: limiter,
      fetchImpl: mockFetch,
      pdfExtractor: extractFirstPageInProcess,
    });

    const snapshot = buildSnapshot([rec1, rec2]);
    const frozen = freezeSelection([rec1, rec2], snapshot.snapshotId);

    // 1. 首次下載（模式 A 依科目）
    const state = await service.runDownload({
      snapshot,
      frozen,
      template: DEFAULT_TEMPLATES.A,
      concurrency: 2,
    });

    expect(state.status).toBe(TaskStatus.COMPLETED);
    expect(networkHits).toBe(1); // 試卷去重：2 筆考科只發 1 次請求
    expect(state.completed).toBe(1);
    expect(state.shared).toBe(1);
    expect(state.results[0].questionType).toBe(QuestionType.MIXED);

    const pathsAfterA = fs.allPaths();
    expect(pathsAfterA.length).toBe(1);
    expect(pathsAfterA[0]).toBe('國文/112_112年公務人員高等考試三級考試_一般行政_混合試題.pdf');

    // 2. 匯出 ZIP：只收錄 1 份去重後的實體 PDF
    const zipOut = await buildTaskZip(state.results, fs);
    expect(zipOut.fileCount).toBe(1);
    const unzipped = unzipSync(zipOut.bytes);
    expect(Object.keys(unzipped)).toEqual(pathsAfterA);

    // 3. 切換為模式 B（依年度考試）執行原地重組：不發網路請求、搬移檔案且移除舊檔
    const reorg = await service.reorganize({
      snapshot,
      frozen,
      template: DEFAULT_TEMPLATES.B,
    });
    expect(networkHits).toBe(1);
    expect(reorg.moved).toBe(1);
    expect(reorg.failed).toBe(0);
    const pathsAfterB = fs.allPaths();
    expect(pathsAfterB.length).toBe(1);
    expect(pathsAfterB[0]).toBe('112/112年公務人員高等考試三級考試_一般行政/國文_混合試題.pdf');

    // 4. 驗證共用跟隨者 manifest 路徑也已同步更新
    const followerAtt = await store.getAttachment('moex:112090:302:0101#q1');
    expect(followerAtt?.relativePath).toBe(pathsAfterB[0]);
    expect(followerAtt?.status).toBe(AttachmentStatus.SKIPPED);

    // 5. 寫入一份未追蹤的重複舊 PDF + 一份使用者自建不同內容 PDF，驗證 cleanup 只刪前者
    await fs.writeAtomic('舊重複檔.pdf', PDF_MIXED);
    await fs.writeAtomic('我的筆記.pdf', PDF_CHOICE);
    const cleanup = await service.cleanupUntrackedDuplicates();
    expect(cleanup.removedPaths).toEqual(['舊重複檔.pdf']);
    expect((await fs.stat('我的筆記.pdf')).exists).toBe(true);

    await store.close();
  });
});
