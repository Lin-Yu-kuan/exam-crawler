/**
 * PDF 首頁文字抽取 Web Worker（執行於獨立執行緒，主執行緒可在 5 秒逾時後強制 terminate）。
 */

import * as pdfjsLib from 'pdfjs-dist';

if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdf.worker.min.mjs');
} else {
  pdfjsLib.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs';
}

export interface PdfSniffRequest {
  id: number;
  bytes: Uint8Array;
  maxChars: number;
}

export interface PdfSniffResponse {
  id: number;
  status: 'ok' | 'empty' | 'error';
  pageCount: number | null;
  text: string;
}

self.onmessage = async (event: MessageEvent<PdfSniffRequest>) => {
  const { id, bytes, maxChars } = event.data;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: bytes,
      useSystemFonts: true,
      disableFontFace: true,
    });
    const doc = await loadingTask.promise;
    const pageCount = doc.numPages;
    if (pageCount === 0) {
      await doc.destroy();
      const resp: PdfSniffResponse = { id, status: 'empty', pageCount: 0, text: '' };
      self.postMessage(resp);
      return;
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
    const resp: PdfSniffResponse = { id, status: 'ok', pageCount, text };
    self.postMessage(resp);
  } catch (err) {
    const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const resp: PdfSniffResponse = { id, status: 'error', pageCount: null, text: message };
    self.postMessage(resp);
  }
};
