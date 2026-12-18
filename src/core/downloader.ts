/**
 * 單一附件安全下載器：
 * - 透過全域 RateLimiter 直連考選部，不經過任何中轉伺服器。
 * - 串流檢查 100 MiB 大小上限，避免記憶體爆衝。
 * - 驗證非 HTML 錯誤頁、Content-Length、%PDF- 檔頭、首頁前 300 字題型嗅探與 SHA-256。
 * - 支援增量略過、試卷共用（shareExisting）、跨群組 SHA-256 去重、原地搬移與官方更新版本保留。
 */

import {
  AssetRole,
  AttachmentStatus,
  type ExamAsset,
  type ExamRecord,
  PdfStatus,
  QuestionType,
} from './models';
import { DEFAULT_ALLOWED_HOSTS, parseRetryAfterSeconds } from './moexClient';
import {
  buildPathPlan,
  withVersionHashSuffix,
} from './pathBuilder';
import {
  type FirstPageExtractor,
  inspectPdfBytes,
} from './pdfInspector';
import { RateLimiter } from './rateLimiter';
import { sha256Bytes } from './sha256';
import type { FileSystemPort } from '../storage/fileSystemAdapter';
import type { AttachmentRecord, ManifestStore } from '../storage/manifestStore';

export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024; // 100 MiB

export interface DownloadTarget {
  readonly record: ExamRecord;
  readonly asset: ExamAsset;
  readonly template: string;
}

export interface DownloadResult {
  readonly assetId: string;
  readonly recordId: string;
  readonly status: AttachmentStatus;
  readonly relativePath: string | null;
  readonly sizeBytes: number | null;
  readonly sha256: string | null;
  readonly questionType: QuestionType;
  readonly sharedWith: string | null;
  readonly relocatedFrom: string | null;
  readonly version: number;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}

class DownloadError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  constructor(message: string, code: string, retryable = false) {
    super(message);
    this.name = 'DownloadError';
    this.code = code;
    this.retryable = retryable;
  }
}

export interface DownloaderOptions {
  fs: FileSystemPort;
  store: ManifestStore;
  rateLimiter: RateLimiter;
  snapshotId: string;
  fetchImpl?: typeof fetch;
  allowedHosts?: readonly string[];
  maxFileBytes?: number;
  maxAttempts?: number;
  timeoutMs?: number;
  pdfExtractor?: FirstPageExtractor;
}

export class Downloader {
  private readonly fs: FileSystemPort;
  private readonly store: ManifestStore;
  private readonly limiter: RateLimiter;
  private readonly snapshotId: string;
  private readonly fetchFn: typeof fetch;
  private readonly allowedHosts: Set<string>;
  private readonly maxFileBytes: number;
  private readonly maxAttempts: number;
  private readonly timeoutMs: number;
  private readonly pdfExtractor?: FirstPageExtractor;

  constructor(options: DownloaderOptions) {
    this.fs = options.fs;
    this.store = options.store;
    this.limiter = options.rateLimiter;
    this.snapshotId = options.snapshotId;
    this.fetchFn = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    this.allowedHosts = new Set(
      (options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS).map((h) => h.toLowerCase()),
    );
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.maxAttempts = Math.max(1, options.maxAttempts ?? 4);
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.pdfExtractor = options.pdfExtractor;
  }

  private validateUrl(url: string): void {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new DownloadError(`無效網址：${url}`, 'blocked-host', false);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new DownloadError(`不允許的協定：${url}`, 'blocked-host', false);
    }
    if (!this.allowedHosts.has(parsed.hostname.toLowerCase())) {
      throw new DownloadError(`網址不在允許的官方網域內：${url}`, 'blocked-host', false);
    }
  }

  private async isIntact(existing: AttachmentRecord): Promise<boolean> {
    if (!existing.relativePath || !existing.sha256 || existing.sizeBytes === null) {
      return false;
    }
    const st = await this.fs.stat(existing.relativePath);
    if (!st.exists || st.sizeBytes !== existing.sizeBytes) {
      return false;
    }
    const bytes = await this.fs.readBytes(existing.relativePath);
    if (!bytes) return false;
    const actualSha = await sha256Bytes(bytes);
    return actualSha === existing.sha256;
  }

  private computeDesiredPath(
    target: DownloadTarget,
    questionType: QuestionType,
    existingVersion = 1,
    existingSha?: string | null,
  ): string {
    const knownTypes = new Map<string, QuestionType>([[target.asset.assetId, questionType]]);
    const plan = buildPathPlan([target.record], {
      root: this.fs.rootName,
      template: target.template,
      knownTypes,
    });
    const planned = plan.files.find((f) => f.assetId === target.asset.assetId);
    if (!planned) {
      throw new DownloadError(`無法為附件計算歸檔路徑：${target.asset.assetId}`, 'path-error', false);
    }
    let relPath = planned.relativePath;
    if (existingVersion > 1 && existingSha) {
      relPath = withVersionHashSuffix(relPath, existingSha);
    }
    return relPath;
  }

  async relocate(
    target: DownloadTarget,
    existing: AttachmentRecord,
    desiredRelative?: string,
  ): Promise<DownloadResult> {
    if (!existing.relativePath || !existing.sha256) {
      return {
        assetId: target.asset.assetId,
        recordId: target.record.recordId,
        status: AttachmentStatus.FAILED,
        relativePath: null,
        sizeBytes: null,
        sha256: null,
        questionType: existing.questionType,
        sharedWith: existing.dedupeOf,
        relocatedFrom: null,
        version: existing.version,
        errorCode: 'missing-path',
        errorMessage: 'manifest 缺少既有路徑，無法搬移',
      };
    }

    // 共用檔僅允許擁有者（dedupeOf === null）搬移
    if (existing.dedupeOf) {
      return {
        assetId: target.asset.assetId,
        recordId: target.record.recordId,
        status: AttachmentStatus.SKIPPED,
        relativePath: existing.relativePath,
        sizeBytes: existing.sizeBytes,
        sha256: existing.sha256,
        questionType: existing.questionType,
        sharedWith: existing.dedupeOf,
        relocatedFrom: null,
        version: existing.version,
        errorCode: null,
        errorMessage: null,
      };
    }

    let nextPath =
      desiredRelative ??
      this.computeDesiredPath(target, existing.questionType, existing.version, existing.sha256);

    if (nextPath === existing.relativePath) {
      return {
        assetId: target.asset.assetId,
        recordId: target.record.recordId,
        status: AttachmentStatus.SKIPPED,
        relativePath: existing.relativePath,
        sizeBytes: existing.sizeBytes,
        sha256: existing.sha256,
        questionType: existing.questionType,
        sharedWith: null,
        relocatedFrom: null,
        version: existing.version,
        errorCode: null,
        errorMessage: null,
      };
    }

    const oldPath = existing.relativePath;
    const destBytes = await this.fs.readBytes(nextPath);
    if (destBytes) {
      const destSha = await sha256Bytes(destBytes);
      if (destSha === existing.sha256) {
        // 目標已有完全相同內容：移除舊檔並沿用目標檔
        await this.fs.deleteFile(oldPath);
      } else {
        // 內容不同：禁止覆寫，改用帶內容雜湊檔名
        nextPath = withVersionHashSuffix(nextPath, existing.sha256);
        await this.fs.moveFile(oldPath, nextPath);
      }
    } else {
      await this.fs.moveFile(oldPath, nextPath);
    }

    await this.store.updateSharedPaths(oldPath, nextPath);

    return {
      assetId: target.asset.assetId,
      recordId: target.record.recordId,
      status: AttachmentStatus.SKIPPED,
      relativePath: nextPath,
      sizeBytes: existing.sizeBytes,
      sha256: existing.sha256,
      questionType: existing.questionType,
      sharedWith: null,
      relocatedFrom: oldPath,
      version: existing.version,
      errorCode: null,
      errorMessage: null,
    };
  }

  async shareExisting(
    target: DownloadTarget,
    sourceAssetId: string,
    sourceResult: DownloadResult,
  ): Promise<DownloadResult> {
    if (!sourceResult.relativePath || !sourceResult.sha256) {
      return {
        assetId: target.asset.assetId,
        recordId: target.record.recordId,
        status: AttachmentStatus.FAILED,
        relativePath: null,
        sizeBytes: null,
        sha256: null,
        questionType: QuestionType.UNKNOWN,
        sharedWith: null,
        relocatedFrom: null,
        version: 1,
        errorCode: 'share-source-invalid',
        errorMessage: '代表檔案不存在或無效，無法共用',
      };
    }

    const record: AttachmentRecord = {
      assetId: target.asset.assetId,
      snapshotId: this.snapshotId,
      recordId: target.record.recordId,
      url: target.asset.url,
      role: target.asset.role,
      status: AttachmentStatus.SKIPPED,
      relativePath: sourceResult.relativePath,
      sizeBytes: sourceResult.sizeBytes,
      sha256: sourceResult.sha256,
      etag: null,
      lastModified: null,
      questionType: sourceResult.questionType,
      typeSource: 'shared:paper-group',
      typeReason: `與試卷代表 ${sourceAssetId} 共用實體檔案`,
      version: 1,
      dedupeOf: sourceAssetId,
      errorCode: null,
      errorMessage: null,
      updatedAt: new Date().toISOString(),
    };
    await this.store.upsertAttachment(record);

    return {
      assetId: target.asset.assetId,
      recordId: target.record.recordId,
      status: AttachmentStatus.SKIPPED,
      relativePath: sourceResult.relativePath,
      sizeBytes: sourceResult.sizeBytes,
      sha256: sourceResult.sha256,
      questionType: sourceResult.questionType,
      sharedWith: sourceAssetId,
      relocatedFrom: null,
      version: 1,
      errorCode: null,
      errorMessage: null,
    };
  }

  private async fetchPdfBytes(
    url: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; etag: string | null; lastModified: string | null }> {
    this.validateUrl(url);
    return this.limiter.run(async () => {
      const controller = new AbortController();
      const onAbort = () => controller.abort(signal?.reason);
      if (signal?.aborted) {
        throw new DOMException('操作已取消', 'AbortError');
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('下載逾時')), this.timeoutMs);

      try {
        const response = await this.fetchFn(url, {
          method: 'GET',
          credentials: 'include',
          redirect: 'follow',
          signal: controller.signal,
        });

        if (response.url) {
          this.validateUrl(response.url);
        }

        const status = response.status;
        if (status === 429 || status === 503) {
          this.limiter.recordThrottle();
          const retryAfter = parseRetryAfterSeconds(response.headers.get('retry-after'));
          if (retryAfter !== null && retryAfter > 0) {
            this.limiter.applyRetryAfter(retryAfter);
          }
          throw new DownloadError(`來源限流（HTTP ${status}）`, 'rate-limited', true);
        }
        if (status === 403) {
          throw new DownloadError('來源拒絕存取（HTTP 403），已停止重試', 'access-denied', false);
        }
        if (status === 404) {
          throw new DownloadError('官方找不到此試題附件（HTTP 404）', 'not-found', false);
        }
        if (status >= 500) {
          this.limiter.recordThrottle();
          throw new DownloadError(`伺服器錯誤（HTTP ${status}）`, 'server-error', true);
        }
        if (status < 200 || status >= 300) {
          throw new DownloadError(`非預期 HTTP 狀態碼：${status}`, 'http-error', false);
        }

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        if (contentType.includes('text/html')) {
          throw new DownloadError('官方回傳 HTML 頁面而非 PDF（可能為錯誤頁）', 'html-disguised', false);
        }

        const contentLengthHeader = response.headers.get('content-length');
        const contentEncoding = response.headers.get('content-encoding');
        const expectedLen =
          contentLengthHeader && !contentEncoding && /^\d+$/.test(contentLengthHeader.trim())
            ? Number.parseInt(contentLengthHeader.trim(), 10)
            : null;
        if (expectedLen !== null && expectedLen > this.maxFileBytes) {
          throw new DownloadError(
            `附件大小（${Math.round(expectedLen / 1024 / 1024)} MiB）超過安全上限`,
            'size-limit',
            false,
          );
        }

        // 串流讀取並即時監控大小上限
        let bytes: Uint8Array;
        if (response.body && typeof response.body.getReader === 'function') {
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                total += value.byteLength;
                if (total > this.maxFileBytes) {
                  await reader.cancel().catch(() => undefined);
                  throw new DownloadError('下載串流超過 100 MiB 上限，已中止', 'size-limit', false);
                }
                chunks.push(value);
              }
            }
          } finally {
            reader.releaseLock();
          }
          bytes = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
          }
        } else {
          const buf = await response.arrayBuffer();
          if (buf.byteLength > this.maxFileBytes) {
            throw new DownloadError('附件大小超過 100 MiB 上限', 'size-limit', false);
          }
          bytes = new Uint8Array(buf);
        }

        if (expectedLen !== null && bytes.byteLength !== expectedLen) {
          throw new DownloadError(
            `檔案傳輸不完整（預期 ${expectedLen} bytes，實收 ${bytes.byteLength} bytes）`,
            'truncated',
            true,
          );
        }

        this.limiter.recordSuccess();
        return {
          bytes,
          etag: response.headers.get('etag'),
          lastModified: response.headers.get('last-modified'),
        };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      }
    }, signal);
  }

  async download(
    target: DownloadTarget,
    options: { signal?: AbortSignal; force?: boolean } = {},
  ): Promise<DownloadResult> {
    const { signal, force = false } = options;
    const { asset, record } = target;

    if (asset.role === AssetRole.OTHER || asset.contentHint === 'zip') {
      return {
        assetId: asset.assetId,
        recordId: record.recordId,
        status: AttachmentStatus.FAILED,
        relativePath: null,
        sizeBytes: null,
        sha256: null,
        questionType: QuestionType.UNKNOWN,
        sharedWith: null,
        relocatedFrom: null,
        version: 1,
        errorCode: 'unsupported-format',
        errorMessage: '不支援的附件格式（僅下載試題與測驗答案 PDF）',
      };
    }

    const existing = await this.store.getAttachment(asset.assetId);
    if (
      !force &&
      existing &&
      (existing.status === AttachmentStatus.COMPLETED ||
        existing.status === AttachmentStatus.SKIPPED)
    ) {
      if (await this.isIntact(existing)) {
        return this.relocate(target, existing);
      }
    }

    if (signal?.aborted) {
      return {
        assetId: asset.assetId,
        recordId: record.recordId,
        status: AttachmentStatus.CANCELLED,
        relativePath: null,
        sizeBytes: null,
        sha256: null,
        questionType: QuestionType.UNKNOWN,
        sharedWith: null,
        relocatedFrom: null,
        version: existing?.version ?? 1,
        errorCode: 'cancelled',
        errorMessage: '已取消，未開始下載',
      };
    }

    let attempt = 0;
    while (true) {
      attempt += 1;
      try {
        const { bytes, etag, lastModified } = await this.fetchPdfBytes(asset.url, signal);

        const inspection = await inspectPdfBytes(bytes, {
          isAnswer: asset.role === AssetRole.CHOICE_ANSWER,
          extractor: this.pdfExtractor,
        });

        if (inspection.status === PdfStatus.INVALID) {
          throw new DownloadError(inspection.evidence.reason, inspection.reasonCode, false);
        }

        const qType = inspection.evidence.questionType;

        // 檢查官方更新模式：雜湊未變直接略過
        if (force && existing && existing.sha256 === inspection.sha256 && (await this.isIntact(existing))) {
          return this.relocate(target, existing);
        }

        // 跨群組 SHA-256 內容去重安全網（在驗證與嗅探完成後執行）
        const duplicateOwner = await this.store.findCompletedBySha256(inspection.sha256);
        if (
          duplicateOwner &&
          duplicateOwner.assetId !== asset.assetId &&
          duplicateOwner.relativePath &&
          (await this.isIntact(duplicateOwner))
        ) {
          const sharedRec: AttachmentRecord = {
            assetId: asset.assetId,
            snapshotId: this.snapshotId,
            recordId: record.recordId,
            url: asset.url,
            role: asset.role,
            status: AttachmentStatus.SKIPPED,
            relativePath: duplicateOwner.relativePath,
            sizeBytes: inspection.sizeBytes,
            sha256: inspection.sha256,
            etag,
            lastModified,
            questionType: qType,
            typeSource: inspection.evidence.source,
            typeReason: inspection.evidence.reason,
            version: existing?.version ?? 1,
            dedupeOf: duplicateOwner.assetId,
            errorCode: null,
            errorMessage: null,
            updatedAt: new Date().toISOString(),
          };
          await this.store.upsertAttachment(sharedRec);
          return {
            assetId: asset.assetId,
            recordId: record.recordId,
            status: AttachmentStatus.SKIPPED,
            relativePath: duplicateOwner.relativePath,
            sizeBytes: inspection.sizeBytes,
            sha256: inspection.sha256,
            questionType: qType,
            sharedWith: duplicateOwner.assetId,
            relocatedFrom: null,
            version: sharedRec.version,
            errorCode: null,
            errorMessage: null,
          };
        }

        // 計算最終路徑；若是官方內容更新（force 且雜湊改變），保留舊檔並遞增版本號
        const isContentUpdate =
          Boolean(force && existing && existing.sha256 && existing.sha256 !== inspection.sha256);
        const nextVersion = isContentUpdate ? (existing?.version ?? 1) + 1 : existing?.version ?? 1;
        let finalPath = this.computeDesiredPath(target, qType, nextVersion, inspection.sha256);

        // 避免覆寫不同內容之未追蹤既有檔
        const existingOnDisk = await this.fs.readBytes(finalPath);
        if (existingOnDisk) {
          const diskSha = await sha256Bytes(existingOnDisk);
          if (diskSha !== inspection.sha256) {
            finalPath = withVersionHashSuffix(finalPath, inspection.sha256);
          }
        }

        await this.fs.writeAtomic(finalPath, bytes);

        const savedRec: AttachmentRecord = {
          assetId: asset.assetId,
          snapshotId: this.snapshotId,
          recordId: record.recordId,
          url: asset.url,
          role: asset.role,
          status: AttachmentStatus.COMPLETED,
          relativePath: finalPath,
          sizeBytes: inspection.sizeBytes,
          sha256: inspection.sha256,
          etag,
          lastModified,
          questionType: qType,
          typeSource: inspection.evidence.source,
          typeReason: inspection.evidence.reason,
          version: nextVersion,
          dedupeOf: null,
          errorCode: null,
          errorMessage: null,
          updatedAt: new Date().toISOString(),
        };
        await this.store.upsertAttachment(savedRec);

        return {
          assetId: asset.assetId,
          recordId: record.recordId,
          status: AttachmentStatus.COMPLETED,
          relativePath: finalPath,
          sizeBytes: inspection.sizeBytes,
          sha256: inspection.sha256,
          questionType: qType,
          sharedWith: null,
          relocatedFrom: null,
          version: nextVersion,
          errorCode: null,
          errorMessage: null,
        };
      } catch (err) {
        if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
          return {
            assetId: asset.assetId,
            recordId: record.recordId,
            status: AttachmentStatus.CANCELLED,
            relativePath: null,
            sizeBytes: null,
            sha256: null,
            questionType: QuestionType.UNKNOWN,
            sharedWith: null,
            relocatedFrom: null,
            version: existing?.version ?? 1,
            errorCode: 'cancelled',
            errorMessage: '下載已取消',
          };
        }

        const dlErr =
          err instanceof DownloadError
            ? err
            : new DownloadError(
                `連線或寫入失敗：${err instanceof Error ? err.message : String(err)}`,
                'transport-error',
                true,
              );

        if (dlErr.retryable && attempt < this.maxAttempts) {
          await this.limiter.waitBackoff(attempt, signal);
          continue;
        }

        const failedRec: AttachmentRecord = {
          assetId: asset.assetId,
          snapshotId: this.snapshotId,
          recordId: record.recordId,
          url: asset.url,
          role: asset.role,
          status: AttachmentStatus.FAILED,
          relativePath: existing?.relativePath ?? null,
          sizeBytes: existing?.sizeBytes ?? null,
          sha256: existing?.sha256 ?? null,
          etag: existing?.etag ?? null,
          lastModified: existing?.lastModified ?? null,
          questionType: existing?.questionType ?? QuestionType.UNKNOWN,
          typeSource: existing?.typeSource ?? null,
          typeReason: existing?.typeReason ?? null,
          version: existing?.version ?? 1,
          dedupeOf: existing?.dedupeOf ?? null,
          errorCode: dlErr.code,
          errorMessage: dlErr.message,
          updatedAt: new Date().toISOString(),
        };
        await this.store.upsertAttachment(failedRec);

        return {
          assetId: asset.assetId,
          recordId: record.recordId,
          status: AttachmentStatus.FAILED,
          relativePath: null,
          sizeBytes: null,
          sha256: null,
          questionType: QuestionType.UNKNOWN,
          sharedWith: null,
          relocatedFrom: null,
          version: failedRec.version,
          errorCode: dlErr.code,
          errorMessage: dlErr.message,
        };
      }
    }
  }
}
