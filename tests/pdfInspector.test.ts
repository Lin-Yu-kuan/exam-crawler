import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PdfStatus, QuestionType } from '../src/core/models';
import {
  classifyFirstPageText,
  extractFirstPageInProcess,
  inspectPdfBytes,
  isPdfMagic,
} from '../src/core/pdfInspector';

const PDF_DIR = resolve(__dirname, 'fixtures/pdf');
const readPdf = (name: string) => new Uint8Array(readFileSync(resolve(PDF_DIR, name)));

describe('pdfInspector — 官方 7 份 PDF 樣本與保守題型規則', () => {
  it('純函式題型判定符合排他與衝突規則', () => {
    expect(classifyFirstPageText('   ').questionType).toBe(QuestionType.UNKNOWN);
    expect(
      classifyFirstPageText('本科目試題包括作文及測驗兩部分').questionType,
    ).toBe(QuestionType.MIXED);
    expect(
      classifyFirstPageText('本試題全部為測驗題，請以2B鉛筆作答').questionType,
    ).toBe(QuestionType.CHOICE);
    expect(
      classifyFirstPageText('本試題共 50 題，其中單選題 40 題，複選題 10 題').questionType,
    ).toBe(QuestionType.CHOICE);
    expect(
      classifyFirstPageText('本試題單選題請作答於試卡上，其餘申論').questionType,
    ).toBe(QuestionType.UNKNOWN);
  });

  it('能識別 HTML 偽裝檔、空檔與嗅探逾時（SNIFF_FAILED）', async () => {
    const fakeHtml = new TextEncoder().encode('<html><body>Error 404</body></html>');
    expect(isPdfMagic(fakeHtml)).toBe(false);
    const badRes = await inspectPdfBytes(fakeHtml, { extractor: extractFirstPageInProcess });
    expect(badRes.status).toBe(PdfStatus.INVALID);
    expect(badRes.reasonCode).toBe('not-pdf-magic');

    const realPdf = readPdf('112090_301_0101_Q.pdf');
    const timeoutRes = await inspectPdfBytes(realPdf, {
      extractor: async () => ({ status: 'timeout', pageCount: null, text: '嗅探逾時（5 秒）' }),
    });
    expect(timeoutRes.status).toBe(PdfStatus.SNIFF_FAILED);
    expect(timeoutRes.evidence.questionType).toBe(QuestionType.UNKNOWN);
  });

  it('7 份官方 PDF 樣本首頁前 300 字判定結果與 source-validation.md 一致', async () => {
    const cases: Array<{ file: string; isAnswer: boolean; expectedType: QuestionType }> = [
      { file: '112090_301_0101_Q.pdf', isAnswer: false, expectedType: QuestionType.MIXED },
      { file: '113010_501_0101_Q.pdf', isAnswer: false, expectedType: QuestionType.CHOICE },
      { file: '112090_301_0305_Q.pdf', isAnswer: false, expectedType: QuestionType.UNKNOWN },
      { file: '112090_301_0403_Q.pdf', isAnswer: false, expectedType: QuestionType.UNKNOWN },
      { file: '112190_001_0301_Q.pdf', isAnswer: false, expectedType: QuestionType.UNKNOWN },
      { file: '113010_501_0101_S.pdf', isAnswer: true, expectedType: QuestionType.UNKNOWN },
      { file: '112090_301_0403_S.pdf', isAnswer: true, expectedType: QuestionType.UNKNOWN },
    ];

    for (const c of cases) {
      const res = await inspectPdfBytes(readPdf(c.file), {
        isAnswer: c.isAnswer,
        extractor: extractFirstPageInProcess,
      });
      expect(res.status, c.file).toBe(PdfStatus.VALID);
      expect(res.evidence.questionType, c.file).toBe(c.expectedType);
    }
  });
});
