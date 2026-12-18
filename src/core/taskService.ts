/**
 * 下載任務服務：
 * - 試卷層級分組（paper-v1）：代表單次下載，跟隨者 0 網路請求共用。
 * - 有界併發工作池（1～4 workers），即時回報進度與明細。
 * - 支援取消中斷、只重試失敗項目、檢查官方更新、原地整理搬移與清理未追蹤重複檔。
 */

import { type DownloadResult, type DownloadTarget, Downloader } from './downloader';
import { type FrozenSelection, resolveFrozen } from './filter';
import {
  AssetRole,
  AttachmentStatus,
  type QuerySnapshot,
  QuestionType,
  TaskStatus,
  isSnapshotComplete,
  paperGroupKey,
} from './models';
import { buildPathPlan, validateTemplate } from './pathBuilder';
import type { FirstPageExtractor } from './pdfInspector';
import { RateLimiter } from './rateLimiter';
import { sha256Bytes } from './sha256';
import type { FileSystemPort } from '../storage/fileSystemAdapter';
import type { ManifestStore } from '../storage/manifestStore';

export interface TaskState {
  readonly taskId: string;
  readonly snapshotId: string;
  readonly status: TaskStatus;
  readonly total: number;
  readonly completed: number;
  readonly skipped: number;
  readonly shared: number;
  readonly relocated: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly results: readonly DownloadResult[];
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface ReorganizeReport {
  readonly scanned: number;
  readonly moved: number;
  readonly unchanged: number;
  readonly missing: number;
  readonly failed: number;
  readonly errors: readonly string[];
}

export interface CleanupReport {
  readonly scannedPdfCount: number;
  readonly removedPaths: readonly string[];
}

interface PaperUnit {
  primary: DownloadTarget;
  followers: DownloadTarget[];
}

export type TaskProgressListener = (state: TaskState) => void;

export interface TaskServiceOptions {
  fs: FileSystemPort;
  store: ManifestStore;
  rateLimiter: RateLimiter;
  fetchImpl?: typeof fetch;
  pdfExtractor?: FirstPageExtractor;
}

export class TaskService {
  private readonly fs: FileSystemPort;
  private readonly store: ManifestStore;
  private readonly limiter: RateLimiter;
  private readonly fetchImpl?: typeof fetch;
  private readonly pdfExtractor?: FirstPageExtractor;

  private activeController: AbortController | null = null;
  private currentState: TaskState | null = null;
  private lastTargets: DownloadTarget[] = [];

  constructor(options: TaskServiceOptions) {
    this.fs = options.fs;
    this.store = options.store;
    this.limiter = options.rateLimiter;
    this.fetchImpl = options.fetchImpl;
    this.pdfExtractor = options.pdfExtractor;
  }

  getCurrentState(): TaskState | null {
    return this.currentState;
  }

  cancel(): void {
    this.activeController?.abort();
  }

  private buildUnits(targets: readonly DownloadTarget[]): PaperUnit[] {
    const units: PaperUnit[] = [];
    const groupMap = new Map<string, PaperUnit>();

    for (const target of targets) {
      const gKey = paperGroupKey(target.asset);
      if (gKey) {
        const existing = groupMap.get(gKey);
        if (existing) {
          existing.followers.push(target);
          continue;
        }
        const unit: PaperUnit = { primary: target, followers: [] };
        groupMap.set(gKey, unit);
        units.push(unit);
      } else {
        units.push({ primary: target, followers: [] });
      }
    }
    return units;
  }

  private summarize(
    taskId: string,
    snapshotId: string,
    total: number,
    results: readonly DownloadResult[],
    startedAt: string,
    finished: boolean,
    cancelRequested: boolean,
  ): TaskState {
    let completed = 0;
    let skipped = 0;
    let shared = 0;
    let relocated = 0;
    let failed = 0;
    let cancelled = 0;

    for (const r of results) {
      if (r.status === AttachmentStatus.COMPLETED) completed += 1;
      else if (r.status === AttachmentStatus.SKIPPED) {
        skipped += 1;
        if (r.sharedWith) shared += 1;
        if (r.relocatedFrom) relocated += 1;
      } else if (r.status === AttachmentStatus.FAILED) failed += 1;
      else if (r.status === AttachmentStatus.CANCELLED) cancelled += 1;
    }

    let status: TaskStatus;
    if (!finished) {
      status = cancelRequested ? TaskStatus.CANCELLING : TaskStatus.DOWNLOADING;
    } else if (cancelled > 0 && completed + skipped === 0 && failed === 0) {
      status = TaskStatus.CANCELLED;
    } else if (failed === 0 && cancelled === 0) {
      status = TaskStatus.COMPLETED;
    } else if (completed + skipped > 0) {
      status = TaskStatus.PARTIAL;
    } else if (cancelled > 0) {
      status = TaskStatus.CANCELLED;
    } else {
      status = TaskStatus.FAILED;
    }

    return {
      taskId,
      snapshotId,
      status,
      total,
      completed,
      skipped,
      shared,
      relocated,
      failed,
      cancelled,
      results: [...results],
      startedAt,
      finishedAt: finished ? new Date().toISOString() : null,
    };
  }

  async runDownload(params: {
    snapshot: QuerySnapshot;
    frozen: FrozenSelection;
    template: string;
    concurrency: number;
    force?: boolean;
    onProgress?: TaskProgressListener;
  }): Promise<TaskState> {
    const { snapshot, frozen, template, concurrency, force = false, onProgress } = params;
    if (!isSnapshotComplete(snapshot.status)) {
      throw new Error('查詢快照未完整，禁止啟動批量下載');
    }
    const validTemplate = validateTemplate(template);
    const records = resolveFrozen(snapshot.records, frozen);

    const targets: DownloadTarget[] = [];
    for (const record of records) {
      for (const asset of record.assets) {
        if (asset.role === AssetRole.QUESTION || asset.role === AssetRole.CHOICE_ANSWER) {
          targets.push({ record, asset, template: validTemplate });
        }
      }
    }

    this.lastTargets = targets;
    return this.executeTargets(snapshot.snapshotId, targets, {
      concurrency,
      force,
      previousSuccesses: [],
      onProgress,
    });
  }

  async retryFailed(params: {
    concurrency: number;
    onProgress?: TaskProgressListener;
  }): Promise<TaskState> {
    if (!this.currentState) {
      throw new Error('目前沒有可重試的任務');
    }
    const prevSuccesses = this.currentState.results.filter(
      (r) => r.status === AttachmentStatus.COMPLETED || r.status === AttachmentStatus.SKIPPED,
    );
    const failedIds = new Set(
      this.currentState.results
        .filter((r) => r.status === AttachmentStatus.FAILED || r.status === AttachmentStatus.CANCELLED)
        .map((r) => r.assetId),
    );
    const retryTargets = this.lastTargets.filter((t) => failedIds.has(t.asset.assetId));
    if (retryTargets.length === 0) {
      return this.currentState;
    }
    return this.executeTargets(this.currentState.snapshotId, retryTargets, {
      concurrency: params.concurrency,
      force: false,
      previousSuccesses: prevSuccesses,
      onProgress: params.onProgress,
    });
  }

  private async executeTargets(
    snapshotId: string,
    targets: readonly DownloadTarget[],
    options: {
      concurrency: number;
      force: boolean;
      previousSuccesses: readonly DownloadResult[];
      onProgress?: TaskProgressListener;
    },
  ): Promise<TaskState> {
    const taskId = `task-${Date.now().toString(36)}`;
    const startedAt = new Date().toISOString();
    const total = targets.length + options.previousSuccesses.length;
    const results: DownloadResult[] = [...options.previousSuccesses];

    this.activeController = new AbortController();
    const signal = this.activeController.signal;

    this.limiter.setMaxInFlight(options.concurrency);
    const downloader = new Downloader({
      fs: this.fs,
      store: this.store,
      rateLimiter: this.limiter,
      snapshotId,
      fetchImpl: this.fetchImpl,
      pdfExtractor: this.pdfExtractor,
    });

    const emit = (finished: boolean) => {
      const state = this.summarize(
        taskId,
        snapshotId,
        total,
        results,
        startedAt,
        finished,
        signal.aborted,
      );
      this.currentState = state;
      options.onProgress?.(state);
      return state;
    };

    emit(false);

    const units = this.buildUnits(targets);
    let cursor = 0;

    const workerCount = Math.max(1, Math.min(4, Math.floor(options.concurrency)));
    const runWorker = async () => {
      while (cursor < units.length) {
        const idx = cursor++;
        const unit = units[idx];

        if (signal.aborted) {
          for (const t of [unit.primary, ...unit.followers]) {
            results.push({
              assetId: t.asset.assetId,
              recordId: t.record.recordId,
              status: AttachmentStatus.CANCELLED,
              relativePath: null,
              sizeBytes: null,
              sha256: null,
              questionType: QuestionType.UNKNOWN,
              sharedWith: null,
              relocatedFrom: null,
              version: 1,
              errorCode: 'cancelled',
              errorMessage: '取消後未派發',
            });
          }
          emit(false);
          continue;
        }

        const primaryResult = await downloader.download(unit.primary, {
          signal,
          force: options.force,
        });
        results.push(primaryResult);

        for (const follower of unit.followers) {
          if (signal.aborted || primaryResult.status === AttachmentStatus.CANCELLED) {
            results.push({
              assetId: follower.asset.assetId,
              recordId: follower.record.recordId,
              status: AttachmentStatus.CANCELLED,
              relativePath: null,
              sizeBytes: null,
              sha256: null,
              questionType: QuestionType.UNKNOWN,
              sharedWith: null,
              relocatedFrom: null,
              version: 1,
              errorCode: 'cancelled',
              errorMessage: '取消後未派發',
            });
          } else if (
            primaryResult.status === AttachmentStatus.COMPLETED ||
            primaryResult.status === AttachmentStatus.SKIPPED
          ) {
            const shared = await downloader.shareExisting(
              follower,
              unit.primary.asset.assetId,
              primaryResult,
            );
            results.push(shared);
          } else {
            results.push({
              assetId: follower.asset.assetId,
              recordId: follower.record.recordId,
              status: AttachmentStatus.FAILED,
              relativePath: null,
              sizeBytes: null,
              sha256: null,
              questionType: QuestionType.UNKNOWN,
              sharedWith: null,
              relocatedFrom: null,
              version: 1,
              errorCode: primaryResult.errorCode ?? 'primary-failed',
              errorMessage: `共用代表下載失敗：${primaryResult.errorMessage ?? '未知原因'}`,
            });
          }
        }
        emit(false);
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
    this.activeController = null;
    return emit(true);
  }

  /**
   * 變更歸檔模式／模板後，依 manifest 已記錄題型原地搬移既有檔案並清除空目錄（不重抓、不重嗅探）。
   */
  async reorganize(params: {
    snapshot: QuerySnapshot;
    frozen: FrozenSelection;
    template: string;
  }): Promise<ReorganizeReport> {
    const validTemplate = validateTemplate(params.template);
    const records = resolveFrozen(params.snapshot.records, params.frozen);
    const allAttachments = await this.store.listAttachments();
    const attMap = new Map(allAttachments.map((a) => [a.assetId, a]));

    const knownTypes = new Map<string, QuestionType>();
    for (const att of allAttachments) {
      knownTypes.set(att.assetId, att.questionType);
    }

    const plan = buildPathPlan(records, {
      root: this.fs.rootName,
      template: validTemplate,
      knownTypes,
    });
    const plannedByAsset = new Map(plan.files.map((f) => [f.assetId, f.relativePath]));

    const downloader = new Downloader({
      fs: this.fs,
      store: this.store,
      rateLimiter: this.limiter,
      snapshotId: params.snapshot.snapshotId,
      fetchImpl: this.fetchImpl,
      pdfExtractor: this.pdfExtractor,
    });

    let scanned = 0;
    let moved = 0;
    let unchanged = 0;
    let missing = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const record of records) {
      for (const asset of record.assets) {
        const existing = attMap.get(asset.assetId);
        if (
          !existing ||
          (existing.status !== AttachmentStatus.COMPLETED &&
            existing.status !== AttachmentStatus.SKIPPED)
        ) {
          continue;
        }
        // 共用檔由擁有者統一搬移
        if (existing.dedupeOf) {
          continue;
        }
        scanned += 1;
        if (!existing.relativePath) {
          missing += 1;
          continue;
        }
        const st = await this.fs.stat(existing.relativePath);
        if (!st.exists) {
          missing += 1;
          continue;
        }
        const desired = plannedByAsset.get(asset.assetId);
        try {
          const res = await downloader.relocate(
            { record, asset, template: validTemplate },
            existing,
            desired,
          );
          if (res.status === AttachmentStatus.FAILED) {
            failed += 1;
            if (res.errorMessage) errors.push(res.errorMessage);
          } else if (res.relocatedFrom) {
            moved += 1;
          } else {
            unchanged += 1;
          }
        } catch (err) {
          failed += 1;
          errors.push(err instanceof Error ? err.message : String(err));
        }
      }
    }

    return { scanned, moved, unchanged, missing, failed, errors };
  }

  /**
   * 清理授權資料夾內「未受追蹤但內容 SHA-256 與已追蹤檔案完全相同」的舊冗餘 PDF。
   * 絕不刪除內容不同的使用者自建檔案。
   */
  async cleanupUntrackedDuplicates(): Promise<CleanupReport> {
    const allAttachments = await this.store.listAttachments();
    const trackedPaths = new Set<string>();
    const trackedHashes = new Set<string>();

    for (const att of allAttachments) {
      if (
        (att.status === AttachmentStatus.COMPLETED || att.status === AttachmentStatus.SKIPPED) &&
        att.relativePath &&
        att.sha256
      ) {
        trackedPaths.add(att.relativePath);
        trackedHashes.add(att.sha256);
      }
    }

    const diskPdfs = await this.fs.listPdfFiles();
    const removedPaths: string[] = [];

    for (const relPath of diskPdfs) {
      if (trackedPaths.has(relPath)) continue;
      const bytes = await this.fs.readBytes(relPath);
      if (!bytes) continue;
      const sha = await sha256Bytes(bytes);
      if (trackedHashes.has(sha)) {
        const deleted = await this.fs.deleteFile(relPath);
        if (deleted) {
          removedPaths.push(relPath);
        }
      }
    }

    return {
      scannedPdfCount: diskPdfs.length,
      removedPaths,
    };
  }
}
