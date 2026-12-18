import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyFacetedSelection,
  buildFacetedCandidates,
  computeSelectionStats,
  expandExamQuery,
  matchesCommonSubjectPreset,
} from '../src/core/filter';
import { parseResultPage } from '../src/core/parser';

const SAMPLE_HTML = readFileSync(resolve(__dirname, 'fixtures/html/result_sample.html'), 'utf-8');

describe('filter — 三欄交叉收斂、共同科目家族與試卷去重統計', () => {
  const page = parseResultPage(SAMPLE_HTML);

  it('簡稱對照表能正確展開常用簡稱，未命中時回退原字串', () => {
    expect(expandExamQuery('初考')).toEqual(['初等考試']);
    expect(expandExamQuery('高考三級')).toEqual(['高等考試三級']);
    expect(expandExamQuery('冷門專技')).toEqual(['冷門專技']);
  });

  it('共同科目家族規則能精確命中並排除子字串偽陽性', () => {
    expect(matchesCommonSubjectPreset('國文（作文與測驗）', 'chinese')).toBe(true);
    expect(matchesCommonSubjectPreset('外國文(英文)', 'chinese')).toBe(false);

    expect(matchesCommonSubjectPreset('英文', 'english')).toBe(true);
    expect(matchesCommonSubjectPreset('外國文(英文)', 'english')).toBe(true);
    expect(matchesCommonSubjectPreset('輪機工程（包括輪機英文）', 'english')).toBe(false);

    expect(matchesCommonSubjectPreset('法學大意', 'law_knowledge')).toBe(true);
    expect(matchesCommonSubjectPreset('公民與英文', 'civics')).toBe(true);
  });

  it('三欄交叉收斂與試卷群組去重能正確統計省下的重複下載數', () => {
    const candidates = buildFacetedCandidates(page.records);
    expect(candidates.exams.length).toBe(2);
    expect(candidates.categories.length).toBeGreaterThan(10);

    const firstExam = candidates.exams[0].value;
    const filtered = applyFacetedSelection(page.records, {
      selectedExams: new Set([firstExam]),
    });
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((r) => r.examName === firstExam)).toBe(true);

    const stats = computeSelectionStats(page.records);
    expect(stats.records).toBe(371);
    expect(stats.totalFiles).toBe(371 + 239);
    // 跨類科共用共同科目，試卷去重後實際需下載數顯著小於總附件數
    expect(stats.uniquePapers).toBeLessThan(stats.totalFiles);
    expect(stats.sharedFiles).toBeGreaterThan(0);
  });
});
