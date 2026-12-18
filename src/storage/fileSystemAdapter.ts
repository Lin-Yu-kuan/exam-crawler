/**
 * 本機檔案系統抽象層：
 * - BrowserFileSystemAdapter：驅動 File System Access API (FileSystemDirectoryHandle)
 *   直接寫入使用者授權之任意磁碟資料夾、原子覆寫、原地搬移與自動清理空目錄。
 * - MemoryFileSystemAdapter：供單元測試與「免選資料夾：僅打包 ZIP 模式」使用。
 */

import { normalizeRelativePath } from '../core/pathBuilder';

export interface FileStat {
  readonly exists: boolean;
  readonly sizeBytes: number;
}

export interface FileSystemPort {
  readonly rootName: string;
  writeAtomic(relativePath: string, bytes: Uint8Array): Promise<void>;
  readBytes(relativePath: string): Promise<Uint8Array | null>;
  stat(relativePath: string): Promise<FileStat>;
  deleteFile(relativePath: string): Promise<boolean>;
  moveFile(fromRelativePath: string, toRelativePath: string): Promise<void>;
  listPdfFiles(): Promise<string[]>;
}

export class BrowserFileSystemAdapter implements FileSystemPort {
  readonly rootName: string;
  private readonly rootHandle: FileSystemDirectoryHandle;

  constructor(rootHandle: FileSystemDirectoryHandle) {
    this.rootHandle = rootHandle;
    this.rootName = rootHandle.name;
  }

  private async getParentDirectory(
    segments: string[],
    create: boolean,
  ): Promise<FileSystemDirectoryHandle | null> {
    let dir = this.rootHandle;
    for (let i = 0; i < segments.length - 1; i++) {
      try {
        dir = await dir.getDirectoryHandle(segments[i], { create });
      } catch {
        return null;
      }
    }
    return dir;
  }

  async writeAtomic(relativePath: string, bytes: Uint8Array): Promise<void> {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split('/');
    const fileName = segments[segments.length - 1];
    const parent = await this.getParentDirectory(segments, true);
    if (!parent) {
      throw new Error(`無法建立目標資料夾：${normalized}`);
    }
    const fileHandle = await parent.getFileHandle(fileName, { create: true });
    const writable = await fileHandle.createWritable();
    try {
      const payload =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes.buffer as ArrayBuffer)
          : (bytes.slice().buffer as ArrayBuffer);
      await writable.write(payload);
      await writable.close();
    } catch (err) {
      await writable.abort().catch(() => undefined);
      throw err;
    }
  }

  async readBytes(relativePath: string): Promise<Uint8Array | null> {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split('/');
    const fileName = segments[segments.length - 1];
    const parent = await this.getParentDirectory(segments, false);
    if (!parent) return null;
    try {
      const handle = await parent.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  async stat(relativePath: string): Promise<FileStat> {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split('/');
    const fileName = segments[segments.length - 1];
    const parent = await this.getParentDirectory(segments, false);
    if (!parent) return { exists: false, sizeBytes: 0 };
    try {
      const handle = await parent.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return { exists: true, sizeBytes: file.size };
    } catch {
      return { exists: false, sizeBytes: 0 };
    }
  }

  private async pruneEmptyAncestors(dirSegments: string[]): Promise<void> {
    for (let depth = dirSegments.length; depth >= 1; depth--) {
      const currentPath = dirSegments.slice(0, depth);
      const targetName = currentPath[currentPath.length - 1];
      const parentPath = currentPath.slice(0, -1);

      let parentDir = this.rootHandle;
      let ok = true;
      for (const seg of parentPath) {
        try {
          parentDir = await parentDir.getDirectoryHandle(seg, { create: false });
        } catch {
          ok = false;
          break;
        }
      }
      if (!ok) break;

      try {
        const targetDir = await parentDir.getDirectoryHandle(targetName, { create: false });
        let hasEntries = false;
        // FileSystemDirectoryHandle 在現代 Chromium 支援 async iterable values()
        const iter = (targetDir as unknown as { values(): AsyncIterableIterator<FileSystemHandle> }).values();
        for await (const _entry of iter) {
          hasEntries = true;
          break;
        }
        if (hasEntries) {
          break;
        }
        await parentDir.removeEntry(targetName, { recursive: false });
      } catch {
        break;
      }
    }
  }

  async deleteFile(relativePath: string): Promise<boolean> {
    const normalized = normalizeRelativePath(relativePath);
    const segments = normalized.split('/');
    const fileName = segments[segments.length - 1];
    const parent = await this.getParentDirectory(segments, false);
    if (!parent) return false;
    try {
      await parent.removeEntry(fileName);
      await this.pruneEmptyAncestors(segments.slice(0, -1));
      return true;
    } catch {
      return false;
    }
  }

  async moveFile(fromRelativePath: string, toRelativePath: string): Promise<void> {
    const fromNorm = normalizeRelativePath(fromRelativePath);
    const toNorm = normalizeRelativePath(toRelativePath);
    if (fromNorm === toNorm) return;

    const bytes = await this.readBytes(fromNorm);
    if (!bytes) {
      throw new Error(`找不到要搬移的來源檔案：${fromNorm}`);
    }
    await this.writeAtomic(toNorm, bytes);
    const verify = await this.stat(toNorm);
    if (!verify.exists || verify.sizeBytes !== bytes.byteLength) {
      throw new Error(`搬移後目標檔案驗證失敗：${toNorm}`);
    }
    await this.deleteFile(fromNorm);
  }

  async listPdfFiles(): Promise<string[]> {
    const results: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      const iter = (dir as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> }).entries();
      for await (const [name, handle] of iter) {
        const rel = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
          await walk(handle as FileSystemDirectoryHandle, rel);
        } else if (handle.kind === 'file' && name.toLowerCase().endsWith('.pdf')) {
          results.push(rel);
        }
      }
    };
    await walk(this.rootHandle, '');
    return results.sort();
  }
}

export class MemoryFileSystemAdapter implements FileSystemPort {
  readonly rootName: string;
  private readonly files = new Map<string, Uint8Array>();

  constructor(rootName = '國考題庫') {
    this.rootName = rootName;
  }

  async writeAtomic(relativePath: string, bytes: Uint8Array): Promise<void> {
    const normalized = normalizeRelativePath(relativePath);
    this.files.set(normalized, new Uint8Array(bytes));
  }

  async readBytes(relativePath: string): Promise<Uint8Array | null> {
    const normalized = normalizeRelativePath(relativePath);
    const found = this.files.get(normalized);
    return found ? new Uint8Array(found) : null;
  }

  async stat(relativePath: string): Promise<FileStat> {
    const normalized = normalizeRelativePath(relativePath);
    const found = this.files.get(normalized);
    return found ? { exists: true, sizeBytes: found.byteLength } : { exists: false, sizeBytes: 0 };
  }

  async deleteFile(relativePath: string): Promise<boolean> {
    const normalized = normalizeRelativePath(relativePath);
    return this.files.delete(normalized);
  }

  async moveFile(fromRelativePath: string, toRelativePath: string): Promise<void> {
    const fromNorm = normalizeRelativePath(fromRelativePath);
    const toNorm = normalizeRelativePath(toRelativePath);
    if (fromNorm === toNorm) return;
    const data = this.files.get(fromNorm);
    if (!data) {
      throw new Error(`找不到要搬移的來源檔案：${fromNorm}`);
    }
    this.files.set(toNorm, data);
    this.files.delete(fromNorm);
  }

  async listPdfFiles(): Promise<string[]> {
    return Array.from(this.files.keys())
      .filter((p) => p.toLowerCase().endsWith('.pdf'))
      .sort();
  }

  allPaths(): string[] {
    return Array.from(this.files.keys()).sort();
  }
}
