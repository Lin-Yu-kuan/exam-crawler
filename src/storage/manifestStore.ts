/**
 * IndexedDB 持久化層：取代原本 SQLite ManifestStore。
 *
 * 儲存：
 * - snapshots：24 小時查詢快照快取
 * - attachments：已下載／略過／共用／失敗之附件狀態、SHA-256、相對路徑、題型與版本
 * - handles：使用者授權之 FileSystemDirectoryHandle（持久化記憶）
 * - meta：使用者偏好設定（歸檔模式、自訂模板、併發數、歷史查詢條件）
 */

import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import {
  AttachmentStatus,
  type QuerySnapshot,
  type QuerySpec,
  QuestionType,
} from '../core/models';
import { PathMode } from '../core/pathBuilder';
import type { SnapshotStorePort } from '../core/queryService';

export const DB_NAME = 'moex-exam-bank-db';
export const DB_VERSION = 1;

export interface AttachmentRecord {
  assetId: string;
  snapshotId: string;
  recordId: string;
  url: string;
  role: string;
  status: AttachmentStatus;
  relativePath: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  etag: string | null;
  lastModified: string | null;
  questionType: QuestionType;
  typeSource: string | null;
  typeReason: string | null;
  version: number;
  dedupeOf: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  updatedAt: string;
}

export interface UserSettings {
  pathMode: PathMode;
  customTemplate: string;
  concurrency: number;
  storageMode: 'directory' | 'zip';
  recentSpecs: QuerySpec[];
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  pathMode: PathMode.A,
  customTemplate: '{科目}/{年度}_{考試名稱}_{類科}_{題型}.pdf',
  concurrency: 2,
  storageMode: 'directory',
  recentSpecs: [],
};

interface ExamBankDB extends DBSchema {
  snapshots: {
    key: string;
    value: QuerySnapshot;
    indexes: { 'by-cache-key': string; 'by-acquired-at': string };
  };
  attachments: {
    key: string;
    value: AttachmentRecord;
    indexes: {
      'by-sha256': string;
      'by-relative-path': string;
      'by-dedupe-of': string;
    };
  };
  handles: {
    key: string;
    value: { id: string; handle: FileSystemDirectoryHandle; savedAt: string };
  };
  meta: {
    key: string;
    value: { key: string; value: unknown };
  };
}

export class ManifestStore implements SnapshotStorePort {
  private readonly dbName: string;
  private dbPromise: Promise<IDBPDatabase<ExamBankDB>> | null = null;

  constructor(dbName = DB_NAME) {
    this.dbName = dbName;
  }

  private getDb(): Promise<IDBPDatabase<ExamBankDB>> {
    if (!this.dbPromise) {
      this.dbPromise = openDB<ExamBankDB>(this.dbName, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains('snapshots')) {
            const snapStore = db.createObjectStore('snapshots', { keyPath: 'snapshotId' });
            snapStore.createIndex('by-cache-key', 'cacheKey');
            snapStore.createIndex('by-acquired-at', 'acquiredAt');
          }
          if (!db.objectStoreNames.contains('attachments')) {
            const attStore = db.createObjectStore('attachments', { keyPath: 'assetId' });
            attStore.createIndex('by-sha256', 'sha256');
            attStore.createIndex('by-relative-path', 'relativePath');
            attStore.createIndex('by-dedupe-of', 'dedupeOf');
          }
          if (!db.objectStoreNames.contains('handles')) {
            db.createObjectStore('handles', { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta', { keyPath: 'key' });
          }
        },
      });
    }
    return this.dbPromise;
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      const db = await this.dbPromise;
      db.close();
      this.dbPromise = null;
    }
  }

  // --- 快照快取 ---------------------------------------------------------
  async saveSnapshot(snapshot: QuerySnapshot): Promise<void> {
    const db = await this.getDb();
    await db.put('snapshots', snapshot);
  }

  async findFreshSnapshot(
    cacheKey: string,
    ttlMs: number,
    now = Date.now(),
  ): Promise<QuerySnapshot | null> {
    const db = await this.getDb();
    const all = await db.getAllFromIndex('snapshots', 'by-cache-key', cacheKey);
    if (all.length === 0) return null;
    all.sort((a, b) => Date.parse(b.acquiredAt) - Date.parse(a.acquiredAt));
    for (const snap of all) {
      const ts = Date.parse(snap.acquiredAt);
      if (!Number.isNaN(ts) && now - ts <= ttlMs) {
        return snap;
      }
    }
    return null;
  }

  async clearSnapshots(): Promise<void> {
    const db = await this.getDb();
    await db.clear('snapshots');
  }

  // --- 附件狀態 ---------------------------------------------------------
  async getAttachment(assetId: string): Promise<AttachmentRecord | null> {
    const db = await this.getDb();
    return (await db.get('attachments', assetId)) ?? null;
  }

  async listAttachments(): Promise<AttachmentRecord[]> {
    const db = await this.getDb();
    return db.getAll('attachments');
  }

  async findCompletedBySha256(sha256: string): Promise<AttachmentRecord | null> {
    const db = await this.getDb();
    const matches = await db.getAllFromIndex('attachments', 'by-sha256', sha256);
    for (const item of matches) {
      if (
        (item.status === AttachmentStatus.COMPLETED || item.status === AttachmentStatus.SKIPPED) &&
        item.relativePath &&
        !item.dedupeOf
      ) {
        return item;
      }
    }
    return null;
  }

  async upsertAttachment(record: AttachmentRecord): Promise<void> {
    const db = await this.getDb();
    await db.put('attachments', record);
  }

  async updateSharedPaths(oldPath: string, newPath: string): Promise<number> {
    const db = await this.getDb();
    const tx = db.transaction('attachments', 'readwrite');
    const matches = await tx.store.index('by-relative-path').getAll(oldPath);
    let updated = 0;
    const now = new Date().toISOString();
    for (const item of matches) {
      item.relativePath = newPath;
      item.updatedAt = now;
      await tx.store.put(item);
      updated += 1;
    }
    await tx.done;
    return updated;
  }

  async clearAttachments(): Promise<void> {
    const db = await this.getDb();
    await db.clear('attachments');
  }

  // --- 資料夾 Handle 持久化 ---------------------------------------------
  async saveDirectoryHandle(handle: FileSystemDirectoryHandle): Promise<void> {
    const db = await this.getDb();
    await db.put('handles', {
      id: 'primary-root',
      handle,
      savedAt: new Date().toISOString(),
    });
  }

  async loadDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
    const db = await this.getDb();
    const row = await db.get('handles', 'primary-root');
    return row?.handle ?? null;
  }

  async clearDirectoryHandle(): Promise<void> {
    const db = await this.getDb();
    await db.delete('handles', 'primary-root');
  }

  // --- 使用者設定與歷史查詢 ---------------------------------------------
  async loadSettings(): Promise<UserSettings> {
    const db = await this.getDb();
    const row = await db.get('meta', 'user_settings');
    if (!row || typeof row.value !== 'object' || row.value === null) {
      return { ...DEFAULT_USER_SETTINGS };
    }
    return {
      ...DEFAULT_USER_SETTINGS,
      ...(row.value as Partial<UserSettings>),
    };
  }

  async saveSettings(settings: UserSettings): Promise<void> {
    const db = await this.getDb();
    await db.put('meta', { key: 'user_settings', value: settings });
  }

  async recordRecentSpec(spec: QuerySpec, limit = 8): Promise<QuerySpec[]> {
    const settings = await this.loadSettings();
    const sig = (s: QuerySpec) =>
      `${s.startYear}-${s.endYear}|${s.examCode}|${s.examNameKeyword}|${s.categoryKeyword}|${s.subjectKeyword}`;
    const targetSig = sig(spec);
    const next = [spec, ...settings.recentSpecs.filter((s) => sig(s) !== targetSig)].slice(0, limit);
    await this.saveSettings({ ...settings, recentSpecs: next });
    return next;
  }
}
