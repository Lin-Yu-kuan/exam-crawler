/**
 * 任務層級 ZIP 匯出器（fflate 零壓縮快速打包，PDF 本身已壓縮，level 0 最快最省記憶體）。
 * 只收錄指定任務成功處理之實體檔案，同一路徑只收錄一次。
 */

import { zipSync } from 'fflate';
import { AttachmentStatus } from './models';
import type { DownloadResult } from './downloader';
import type { FileSystemPort } from '../storage/fileSystemAdapter';

export interface ZipExportOutput {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly fileCount: number;
}

export function formatZipFilename(prefix = '國考題庫', now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
  return `${prefix}_${stamp}.zip`;
}

export async function buildTaskZip(
  results: readonly DownloadResult[],
  fs: FileSystemPort,
  options: { prefix?: string; now?: Date } = {},
): Promise<ZipExportOutput> {
  const entries: Record<string, Uint8Array> = {};
  const seenPaths = new Set<string>();

  for (const res of results) {
    if (res.status !== AttachmentStatus.COMPLETED && res.status !== AttachmentStatus.SKIPPED) {
      continue;
    }
    if (!res.relativePath || seenPaths.has(res.relativePath)) {
      continue;
    }
    const data = await fs.readBytes(res.relativePath);
    if (!data || data.byteLength === 0) {
      throw new Error(`無法匯出 ZIP：檔案遺失或為空（${res.relativePath}）`);
    }
    seenPaths.add(res.relativePath);
    entries[res.relativePath] = data;
  }

  const fileCount = seenPaths.size;
  if (fileCount === 0) {
    throw new Error('本次任務沒有可匯出的成功檔案');
  }

  const zipped = zipSync(entries, { level: 0 });
  return {
    filename: formatZipFilename(options.prefix, options.now),
    bytes: zipped,
    fileCount,
  };
}

export function triggerBrowserZipDownload(zip: ZipExportOutput): void {
  const blob = new Blob([zip.bytes.slice().buffer as ArrayBuffer], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  if (typeof chrome !== 'undefined' && chrome.downloads?.download) {
    chrome.downloads.download(
      {
        url,
        filename: zip.filename,
        saveAs: true,
      },
      () => {
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      },
    );
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.download = zip.filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
