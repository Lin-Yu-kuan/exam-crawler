/**
 * PDF 有效性檢查與首頁前 300 字題型證據判定（SPEC §4.1）。
 *
 * - 只讀第一頁前 300 字元；不做 OCR、不掃描後續頁。
 * - 瀏覽器中以獨立 Web Worker 執行，預設 5 秒硬逾時（超時直接 worker.terminate() 強制終止）。
 * - 無效 PDF（INVALID）與嗅探逾時（SNIFF_FAILED）明確區分；有效但證據不足維持 UNKNOWN 歸檔。
 */

import { type PdfInspection, PdfStatus, QuestionType, type TypeEvidence } from './models';
import { sha256Bytes } from './sha256';
import type { PdfSniffRequest, PdfSniffResponse } from '../workers/pdfSniffer.worker';

export const PDF_RULE_VERSION = 'pdf-v1';
export const DEFAULT_SNIFF_TIMEOUT_MS = 5000;
export const MAX_PREVIEW_CHARS = 300;
export const MIN_TEXT_CHARS = 10;
export const PDF_MAGIC_WINDOW = 1024;

const MIXED_PATTERNS = [
  /(試題|科目)[^。\n]{0,12}(包括|包含|分為)[^。\n]{0,10}(作文|申論)[^。\n]{0,8}(及|與|和)[^。\n]{0,8}測驗/,
  /(作文|申論)[^。\n]{0,8}(及|與|和)[^。\n]{0,8}測驗[^。\n]{0,8}(兩部分|二部分|两部分)/,
  /測驗[^。\n]{0,8}(及|與|和)[^。\n]{0,8}(作文|申論)[^。\n]{0,8}(兩部分|二部分)/,
];
const EXCLUSIVE_CHOICE_PATTERNS = [
  /全部(均)?為(測驗題|選擇題)/,
  /本(試題|科目)全部為(測驗題|選擇題)/,
];
const EXCLUSIVE_ESSAY_PATTERNS = [
  /全部(均)?為申論(題|試題)/,
  /本(試題|科目)全部為申論(題|試題)/,
];
const COUNT_TOTAL = /共\s*(\d+)\s*題/;
const COUNT_SINGLE = /單選題\s*(\d+)\s*題/;
const COUNT_MULTI = /(?:複選題|多選題)\s*(\d+)\s*題/;
const WEAK_HINTS = ['單選題', '選擇題', '申論', '不必抄題', '作答'];

function makeEvidence(
  questionType: QuestionType,
  source: string,
  reason: string,
  conflicted = false,
): TypeEvidence {
  return {
    questionType,
    source,
    reason,
    ruleVersion: PDF_RULE_VERSION,
    conflicted,
  };
}

export function classifyFirstPageText(text: string): TypeEvidence {
  const trimmed = text.trim();
  if (trimmed.length < MIN_TEXT_CHARS) {
    return makeEvidence(
      QuestionType.UNKNOWN,
      'pdf:no-text-layer',
      '首頁沒有可用文字層（可能為掃描檔），無法判定題型，保留未確認',
    );
  }

  const mixed = MIXED_PATTERNS.some((p) => p.test(trimmed));
  const exclusiveChoice = EXCLUSIVE_CHOICE_PATTERNS.some((p) => p.test(trimmed));
  const exclusiveEssay = EXCLUSIVE_ESSAY_PATTERNS.some((p) => p.test(trimmed));

  if (mixed) {
    const conflicted = exclusiveChoice || exclusiveEssay;
    return makeEvidence(
      QuestionType.MIXED,
      'pdf:explicit-mixed',
      '首頁明確指出同時包含申論／作文與測驗部分' +
        (conflicted ? '；另有排他性敘述與此衝突，標示待確認' : ''),
      conflicted,
    );
  }

  if (exclusiveChoice && exclusiveEssay) {
    return makeEvidence(
      QuestionType.UNKNOWN,
      'pdf:conflicting-exclusive',
      '同時出現純測驗與純申論的排他敘述，證據互相衝突，保留未確認',
      true,
    );
  }

  if (exclusiveChoice) {
    return makeEvidence(
      QuestionType.CHOICE,
      'pdf:exclusive-choice',
      '首頁出現排他性敘述，指出全部題目皆為測驗題',
    );
  }

  if (exclusiveEssay) {
    return makeEvidence(
      QuestionType.ESSAY,
      'pdf:exclusive-essay',
      '首頁出現排他性敘述，指出全部題目皆為申論題',
    );
  }

  const totalMatch = COUNT_TOTAL.exec(trimmed);
  const singleMatch = COUNT_SINGLE.exec(trimmed);
  const multiMatch = COUNT_MULTI.exec(trimmed);
  if (totalMatch && singleMatch) {
    const total = Number.parseInt(totalMatch[1], 10);
    const single = Number.parseInt(singleMatch[1], 10);
    const multi = multiMatch ? Number.parseInt(multiMatch[1], 10) : 0;
    if (total > 0 && single + multi === total) {
      return makeEvidence(
        QuestionType.CHOICE,
        'pdf:choice-count',
        `首頁載明共 ${total} 題，其中單選 ${single} 題、複選／多選 ${multi} 題，加總等於總題數，具排他性`,
      );
    }
    if (total > 0 && single + multi !== total) {
      return makeEvidence(
        QuestionType.UNKNOWN,
        'pdf:insufficient-evidence',
        `首頁題數為 ${total}，但只列出 ${single + multi} 題選擇題，可能含有其他題型，證據不足`,
      );
    }
  }

  const weak = WEAK_HINTS.filter((h) => trimmed.includes(h));
  const hintText = weak.length > 0 ? `（僅見跡象：${weak.join('、')}）` : '';
  return makeEvidence(
    QuestionType.UNKNOWN,
    'pdf:insufficient-evidence',
    `首頁沒有可據以判定的排他證據，維持未確認${hintText}`,
  );
}

export function isPdfMagic(bytes: Uint8Array): boolean {
  const len = Math.min(bytes.length, PDF_MAGIC_WINDOW);
  // 搜尋 ASCII "%PDF-" = [0x25, 0x50, 0x44, 0x46, 0x2d]
  for (let i = 0; i <= len - 5; i++) {
    if (
      bytes[i] === 0x25 &&
      bytes[i + 1] === 0x50 &&
      bytes[i + 2] === 0x44 &&
      bytes[i + 3] === 0x46 &&
      bytes[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export type FirstPageExtractor = (
  bytes: Uint8Array,
  maxChars: number,
  timeoutMs: number,
) => Promise<{ status: 'ok' | 'empty' | 'error' | 'timeout'; pageCount: number | null; text: string }>;

let nextWorkerReqId = 1;

export function createWorkerExtractor(): FirstPageExtractor {
  return (bytes, maxChars, timeoutMs) =>
    new Promise((resolve) => {
      let worker: Worker;
      try {
        worker = new Worker(new URL('../workers/pdfSniffer.worker.ts', import.meta.url), {
          type: 'module',
        });
      } catch (err) {
        resolve({
          status: 'error',
          pageCount: null,
          text: err instanceof Error ? err.message : String(err),
        });
        return;
      }

      const id = nextWorkerReqId++;
      let settled = false;

      const finish = (result: {
        status: 'ok' | 'empty' | 'error' | 'timeout';
        pageCount: number | null;
        text: string;
      }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.terminate();
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({
          status: 'timeout',
          pageCount: null,
          text: `嗅探逾時（${Math.round(timeoutMs / 1000)} 秒）`,
        });
      }, timeoutMs);

      worker.onmessage = (event: MessageEvent<PdfSniffResponse>) => {
        if (event.data.id !== id) return;
        finish({
          status: event.data.status,
          pageCount: event.data.pageCount,
          text: event.data.text,
        });
      };

      worker.onerror = (event) => {
        finish({
          status: 'error',
          pageCount: null,
          text: event.message || 'Worker 執行失敗',
        });
      };

      const copy = new Uint8Array(bytes);
      const req: PdfSniffRequest = { id, bytes: copy, maxChars };
      worker.postMessage(req, [copy.buffer]);
    });
}

export async function extractFirstPageInProcess(
  bytes: Uint8Array,
  maxChars: number,
  timeoutMs: number,
): Promise<{ status: 'ok' | 'empty' | 'error' | 'timeout'; pageCount: number | null; text: string }> {
  const work = (async (): Promise<{
    status: 'ok' | 'empty' | 'error' | 'timeout';
    pageCount: number | null;
    text: string;
  }> => {
    try {
      const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(bytes),
        useSystemFonts: true,
        disableFontFace: true,
        verbosity: 0,
      });
      const doc = await loadingTask.promise;
      const pageCount = doc.numPages;
      if (pageCount === 0) {
        await doc.destroy();
        return { status: 'empty', pageCount: 0, text: '' };
      }
      const page = await doc.getPage(1);
      const content = await page.getTextContent();
      const parts: string[] = [];
      for (const item of content.items) {
        if ('str' in item && typeof item.str === 'string') {
          parts.push(item.str);
        }
      }
      const text = parts.join('').slice(0, maxChars);
      await doc.destroy();
      return { status: 'ok', pageCount, text };
    } catch (err) {
      return {
        status: 'error',
        pageCount: null,
        text: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      };
    }
  })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<{
    status: 'timeout';
    pageCount: null;
    text: string;
  }>((resolve) => {
    timer = setTimeout(
      () => resolve({ status: 'timeout', pageCount: null, text: `嗅探逾時（${timeoutMs / 1000} 秒）` }),
      timeoutMs,
    );
  });

  const result = await Promise.race([work, timeoutPromise]);
  if (timer) clearTimeout(timer);
  return result;
}

export interface InspectPdfOptions {
  isAnswer?: boolean;
  timeoutMs?: number;
  maxChars?: number;
  extractor?: FirstPageExtractor;
}

export async function inspectPdfBytes(
  bytes: Uint8Array,
  options: InspectPdfOptions = {},
): Promise<PdfInspection> {
  const start = performance.now();
  const sizeBytes = bytes.byteLength;
  const sha256 = await sha256Bytes(bytes);

  if (sizeBytes === 0) {
    return {
      status: PdfStatus.INVALID,
      reasonCode: 'empty-file',
      sizeBytes: 0,
      sha256,
      pageCount: null,
      hasText: false,
      textLength: 0,
      textPreview: '',
      evidence: makeEvidence(QuestionType.UNKNOWN, 'pdf:invalid', '檔案大小為 0 位元組'),
      elapsedMs: performance.now() - start,
    };
  }

  if (!isPdfMagic(bytes)) {
    return {
      status: PdfStatus.INVALID,
      reasonCode: 'not-pdf-magic',
      sizeBytes,
      sha256,
      pageCount: null,
      hasText: false,
      textLength: 0,
      textPreview: '',
      evidence: makeEvidence(
        QuestionType.UNKNOWN,
        'pdf:invalid',
        '檔頭缺少 %PDF- 特徵（可能為 HTML 錯誤頁或非 PDF 檔案）',
      ),
      elapsedMs: performance.now() - start,
    };
  }

  const extractor =
    options.extractor ??
    (typeof Worker !== 'undefined' ? createWorkerExtractor() : extractFirstPageInProcess);
  const timeoutMs = options.timeoutMs ?? DEFAULT_SNIFF_TIMEOUT_MS;
  const maxChars = options.maxChars ?? MAX_PREVIEW_CHARS;

  const extracted = await extractor(bytes, maxChars, timeoutMs);
  const elapsedMs = performance.now() - start;

  if (extracted.status === 'timeout') {
    return {
      status: PdfStatus.SNIFF_FAILED,
      reasonCode: 'sniff-timeout',
      sizeBytes,
      sha256,
      pageCount: null,
      hasText: false,
      textLength: 0,
      textPreview: '',
      evidence: makeEvidence(QuestionType.UNKNOWN, 'pdf:timeout', extracted.text),
      elapsedMs,
    };
  }

  if (extracted.status === 'error') {
    return {
      status: PdfStatus.INVALID,
      reasonCode: 'pdf-corrupt',
      sizeBytes,
      sha256,
      pageCount: null,
      hasText: false,
      textLength: 0,
      textPreview: '',
      evidence: makeEvidence(
        QuestionType.UNKNOWN,
        'pdf:invalid',
        `PDF 解析失敗（可能損壞或截斷）：${extracted.text}`,
      ),
      elapsedMs,
    };
  }

  if (extracted.status === 'empty' || extracted.pageCount === 0) {
    return {
      status: PdfStatus.INVALID,
      reasonCode: 'pdf-no-pages',
      sizeBytes,
      sha256,
      pageCount: 0,
      hasText: false,
      textLength: 0,
      textPreview: '',
      evidence: makeEvidence(QuestionType.UNKNOWN, 'pdf:invalid', 'PDF 沒有任何頁面'),
      elapsedMs,
    };
  }

  const preview = extracted.text;
  const hasText = preview.trim().length >= MIN_TEXT_CHARS;
  const evidence = options.isAnswer
    ? makeEvidence(
        QuestionType.UNKNOWN,
        'pdf:insufficient-evidence',
        '答案附件不作為題型判定依據，維持未確認',
      )
    : classifyFirstPageText(preview);

  return {
    status: PdfStatus.VALID,
    reasonCode: 'ok',
    sizeBytes,
    sha256,
    pageCount: extracted.pageCount,
    hasText,
    textLength: preview.length,
    textPreview: preview,
    evidence,
    elapsedMs,
  };
}
