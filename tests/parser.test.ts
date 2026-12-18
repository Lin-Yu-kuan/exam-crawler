import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AssetRole, ParseStatus } from '../src/core/models';
import {
  YEAR_END_CONTROL,
  decodeHtmlBytes,
  parseResultPage,
  parseSearchForm,
} from '../src/core/parser';

const HTML_DIR = resolve(__dirname, 'fixtures/html');
const EXPECTED_JSON = resolve(__dirname, 'fixtures/expected/result_sample.expected.json');

function readHtml(name: string): string {
  return readFileSync(resolve(HTML_DIR, name), 'utf-8');
}

describe('parser — 真實考選部 HTML Fixtures 1:1 驗證', () => {
  it('能完整解析簡易與進階查詢表單之 hidden fields、年度與 postback 目標', () => {
    const simple = parseSearchForm(readHtml('search_form.html'));
    expect(Object.keys(simple.hiddenFields)).toContain('__VIEWSTATE');
    expect(Object.keys(simple.hiddenFields)).toContain('__EVENTVALIDATION');
    expect(simple.yearOptions.length).toBeGreaterThan(20);
    expect(simple.postbackTargets).toContain(YEAR_END_CONTROL);

    const adv = parseSearchForm(readHtml('full_form.html'));
    expect(adv.textFields).toContain('ctl00$holderContent$txtSubjectName');
    expect(adv.textFields).toContain('ctl00$holderContent$txtCategoryName');
  });

  it('result_sample.html 解析結果與 expected JSON 完全一致（含 t=M 更正答案與雙層 tr 去重）', () => {
    const html = readHtml('result_sample.html');
    const expected = JSON.parse(readFileSync(EXPECTED_JSON, 'utf-8')) as {
      counts: {
        exam_assets: number;
        categories: number;
        subjects: number;
        subjects_with_answer: number;
        subjects_without_answer: number;
      };
    };

    const page = parseResultPage(html);
    expect(page.status).toBe(ParseStatus.OK);
    expect(page.parsedCounts.exams).toBe(expected.counts.exam_assets);
    expect(page.parsedCounts.categories).toBe(expected.counts.categories);
    expect(page.parsedCounts.subjects).toBe(expected.counts.subjects);
    expect(page.parsedCounts.duplicateRows).toBe(0);

    const withAnswer = page.records.filter((r) =>
      r.assets.some((a) => a.role === AssetRole.CHOICE_ANSWER),
    ).length;
    expect(withAnswer).toBe(expected.counts.subjects_with_answer);
    expect(page.records.length - withAnswer).toBe(expected.counts.subjects_without_answer);

    const allAssets = page.records.flatMap((r) => r.assets);
    const questions = allAssets.filter((a) => a.role === AssetRole.QUESTION);
    const answers = allAssets.filter((a) => a.role === AssetRole.CHOICE_ANSWER);
    const correctedAnswers = answers.filter((a) => a.url.includes('t=M'));

    expect(questions.length).toBe(371);
    expect(answers.length).toBe(239);
    expect(correctedAnswers.length).toBe(5);
  });

  it('能精確區分統計差異（OK_WITH_DIFF）、查無結果、6,000 筆上限與 HTTP 200 錯誤頁', () => {
    const mismatch = parseResultPage(readHtml('result_stats_mismatch.html'));
    expect(mismatch.status).toBe(ParseStatus.OK_WITH_DIFF);
    expect(mismatch.warnings.length).toBeGreaterThan(0);

    const noRes = parseResultPage(readHtml('result_noresult.html'));
    expect(noRes.status).toBe(ParseStatus.NO_RESULT);
    expect(noRes.records.length).toBe(0);

    const limit = parseResultPage(readHtml('result_limit_exceeded.html'));
    expect(limit.status).toBe(ParseStatus.LIMIT_EXCEEDED);
    expect(limit.records.length).toBe(0);

    const errPage = parseResultPage(readHtml('error_notfound.html'));
    expect(errPage.status).toBe(ParseStatus.ERROR_PAGE);
  });

  it('decodeHtmlBytes 能安全解碼 UTF-8 與 Big5 宣告頁面', () => {
    const utf8Bytes = new TextEncoder().encode('<title>考畢試題查詢平臺</title>');
    const decodedUtf8 = decodeHtmlBytes(utf8Bytes, 'text/html; charset=utf-8');
    expect(decodedUtf8.html).toContain('考畢試題查詢平臺');
    expect(decodedUtf8.encoding).toBe('utf-8');

    // Big5 編碼 "404 - 測試"（純 ASCII + Big5 雙位元組 0xB4 0xFA 0xB8 0xD5 = 測試）
    const big5Bytes = new Uint8Array([0x34, 0x30, 0x34, 0x20, 0xb4, 0xfa, 0xb8, 0xd5]);
    const decodedBig5 = decodeHtmlBytes(big5Bytes, 'text/html; charset=big5');
    expect(decodedBig5.html).toContain('404 測試');
    expect(decodedBig5.encoding).toBe('big5');
  });
});
