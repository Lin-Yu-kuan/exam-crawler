import { describe, expect, it } from 'vitest';
import {
  AssetRole,
  AssetScope,
  type ExamRecord,
  QuestionType,
} from '../src/core/models';
import {
  DEFAULT_TEMPLATES,
  PathEscapeError,
  TemplateError,
  buildPathPlan,
  collapseSharedPaperPaths,
  normalizeRelativePath,
  sanitizeSegment,
  simplifyExamName,
  validateTemplate,
} from '../src/core/pathBuilder';

function sampleRecord(overrides: Partial<ExamRecord> = {}): ExamRecord {
  return {
    recordId: 'moex:113010:501:0101',
    officialId: 'moex:113010:501:0101',
    year: 113,
    examName: '113年公務人員初等考試',
    examShortName: null,
    category: '一般行政',
    subject: '國文',
    level: null,
    sourcePage: 'https://wwwq.moex.gov.tw/exam/wFrmExamQandASearch.aspx',
    examNameKey: '113年公務人員初等考試',
    categoryKey: '一般行政',
    subjectKey: '國文',
    observedAt: '2026-11-01T00:00:00+00:00',
    idStrategy: 'moex-v1',
    assets: [
      {
        assetId: 'moex:113010:501:0101#q1',
        officialId: 'moex:113010:501:0101:Q1',
        role: AssetRole.QUESTION,
        originalLabel: '試題',
        url: 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=Q&code=113010&c=501&s=0101&q=1',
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
      {
        assetId: 'moex:113010:501:0101#s1',
        officialId: 'moex:113010:501:0101:S1',
        role: AssetRole.CHOICE_ANSWER,
        originalLabel: '答案',
        url: 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=S&code=113010&c=501&s=0101&q=1',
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
      {
        assetId: 'moex:113010:501:0101#m1',
        officialId: 'moex:113010:501:0101:M1',
        role: AssetRole.CHOICE_ANSWER,
        originalLabel: '更正答案',
        url: 'https://wwwq.moex.gov.tw/exam/wHandExamQandA_File.ashx?t=M&code=113010&c=501&s=0101&q=1',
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
    ...overrides,
  };
}

describe('pathBuilder — 模板安全、UTF-8 截斷、更正答案消歧與試卷收斂', () => {
  it('拒絕未知變數、目錄逃逸、反斜線與未以 {題型}.pdf 結尾的模板', () => {
    expect(() => validateTemplate('{科目}/{未知}_{題型}.pdf')).toThrow(TemplateError);
    expect(() => validateTemplate('../{科目}/{題型}.pdf')).toThrow(TemplateError);
    expect(() => validateTemplate('{科目}\\{題型}.pdf')).toThrow(TemplateError);
    expect(() => validateTemplate('{科目}/{年度}.pdf')).toThrow(TemplateError);
    expect(() => normalizeRelativePath('../evil.pdf')).toThrow(PathEscapeError);
  });

  it('正確清理 Windows 保留名稱、非法字元並於超過 UTF-8 位元組上限時安全截斷', () => {
    expect(sanitizeSegment('CON')).toBe('_CON');
    expect(sanitizeSegment('行政法:總論/分論?')).toBe('行政法_總論_分論_');

    const longChinese = '中華民國公務人員高等考試三級考試暨普通考試'.repeat(5) + '_測驗試題.pdf';
    const truncated = sanitizeSegment(longChinese);
    expect(new TextEncoder().encode(truncated).byteLength).toBeLessThanOrEqual(200);
    expect(truncated.endsWith('.pdf')).toBe(true);
  });

  it('同考科同時含答案 (S) 與更正答案 (M) 時會自動以短 ID 消歧且不覆寫', () => {
    const rec = sampleRecord();
    const plan = buildPathPlan([rec], { root: '題庫', template: DEFAULT_TEMPLATES.A });
    expect(plan.files.length).toBe(3);
    const paths = new Set(plan.files.map((f) => f.relativePath));
    expect(paths.size).toBe(3);
  });

  it('跨類科共用同一試卷（相同 exam_code + subject_code + t/q）時預覽會收斂為代表檔案', () => {
    const rec1 = sampleRecord();
    const rec2 = sampleRecord({
      recordId: 'moex:113010:502:0101',
      officialId: 'moex:113010:502:0101',
      category: '人事行政',
      categoryKey: '人事行政',
      assets: [
        {
          ...rec1.assets[0],
          assetId: 'moex:113010:502:0101#q1',
          officialId: 'moex:113010:502:0101:Q1',
        },
      ],
    });

    const raw = buildPathPlan([rec1, rec2], { root: '題庫', template: DEFAULT_TEMPLATES.A });
    expect(raw.files.length).toBe(4);
    const collapsed = collapseSharedPaperPaths(raw, [rec1, rec2]);
    expect(collapsed.files.length).toBe(3);
    expect(collapsed.warnings[0]).toContain('試卷層級去重');
  });

  it('能將過長合併特考名稱智慧精簡', () => {
    const longExam =
      '113年公務人員特種考試警察人員、一般警察人員、國家安全局國家安全情報人員、移民行政人員考試';
    const simplified = simplifyExamName(longExam, '三等移民行政');
    expect(simplified).toContain('移民行政');
    expect(simplified.length).toBeLessThan(longExam.length);
  });
});
