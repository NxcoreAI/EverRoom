/**
 * 本机坚果云同步目录适配器：实现与 AListClient / SaasCloudClient 相同的 CloudDriveClient 接口，
 * 直接读写本机坚果云同步文件夹（0 次 WebDAV 请求、毫秒级响应、永不触发 429）。
 *
 * 路径映射兼容两种常见同步根目录形态：
 * 1. 同步根为 `~/Nutstore Files`，内部包含 `谦恒资本/1. Live Deal/...`；
 * 2. 同步根本身就是单文件夹（如 `~/Nutstore Files/谦恒资本`），云端路径带 `/谦恒资本/...` 前缀时自动剥离。
 */
import { existsSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { AListEntry } from "./alist-client.js";
import { CLOUD_DRIVE_ERROR_CODES } from "./contract.js";
import { CloudDriveError, type CloudDriveClient } from "./service.js";

const LOCAL_URL_PREFIX = "local-nutstore://";
/** 系统生成和临时文件不进目录清单：隐藏文件、Office 锁文件、同步工具痕迹、系统缩略图库。 */
function isIgnoredMirrorSegment(name: string): boolean {
  return name.startsWith(".") || name.startsWith("~$") || name === "Thumbs.db" || name === "desktop.ini";
}


export class LocalNutstoreClient implements CloudDriveClient {
  private readonly rootResolved: string;
  private readonly rootName: string;

  constructor(readonly rootPath: string) {
    this.rootResolved = resolve(rootPath);
    this.rootName = basename(this.rootResolved);
  }

  /** 将云盘绝对路径安全映射为本机绝对路径（防路径穿越 + 兼容单文件夹同步根）。 */
  resolveFsPath(drivePath: string, forWrite = false): string {
    const clean = drivePath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
    if (!clean || clean === "/") return this.rootResolved;
    const segments = clean.replace(/^\/+/, "").split("/").filter(Boolean);
    if (segments.some((s) => s === "." || s === "..")) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, `云盘路径不合法：${drivePath}`);
    }

    const direct = this.assertInsideRoot(join(this.rootResolved, ...segments));
    if (existsSync(direct)) return direct;

    // 兼容单文件夹同步根：例如 rootPath = .../谦恒资本，drivePath = /谦恒资本/项目A
    if (segments[0] && segments[0] === this.rootName) {
      const stripped = segments.length === 1
        ? this.rootResolved
        : this.assertInsideRoot(join(this.rootResolved, ...segments.slice(1)));
      if (existsSync(stripped) || forWrite) return stripped;
    }

    return direct;
  }

  /** 仅当目标路径在本地真实存在时返回绝对路径，否则返回 null。 */
  resolveExistingFsPath(drivePath: string): string | null {
    try {
      const candidate = this.resolveFsPath(drivePath, false);
      return existsSync(candidate) ? candidate : null;
    } catch {
      return null;
    }
  }

  private assertInsideRoot(candidate: string): string {
    const resolved = resolve(candidate);
    if (resolved !== this.rootResolved && !resolved.startsWith(`${this.rootResolved}${sep}`)) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, "路径越界：不能访问同步根目录之外的位置。");
    }
    return resolved;
  }

  async me(): Promise<string> {
    let info;
    try {
      info = await stat(this.rootResolved);
    } catch {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.notFound, false, `本地坚果云目录不存在：${this.rootResolved}`);
    }
    if (!info.isDirectory()) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, `配置的本地坚果云路径不是目录：${this.rootResolved}`);
    }
    return `local-nutstore (${this.rootName})`;
  }

  async list(dirPath: string): Promise<AListEntry[]> {
    const fsDir = this.resolveFsPath(dirPath, false);
    let dirents;
    try {
      dirents = await readdir(fsDir, { withFileTypes: true });
    } catch {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.notFound, false, `本地目录不存在：${dirPath}`);
    }

    const entries: AListEntry[] = [];
    for (const dirent of dirents) {
      if (isIgnoredMirrorSegment(dirent.name)) continue;
      const childPath = join(fsDir, dirent.name);
      let info;
      try {
        info = await stat(childPath);
      } catch {
        continue;
      }
      entries.push({
        name: dirent.name,
        isDir: info.isDirectory(),
        size: info.isDirectory() ? 0 : info.size,
        modified: info.mtime.toISOString(),
        etag: `${info.size}-${Math.trunc(info.mtimeMs)}`,
      });
    }
    return entries;
  }

  async mkdir(dirPath: string): Promise<void> {
    const fsDir = this.resolveFsPath(dirPath, true);
    await mkdir(fsDir, { recursive: true });
  }

  async get(filePath: string): Promise<{ name: string; rawUrl: string }> {
    const fsFile = this.resolveFsPath(filePath, false);
    let info;
    try {
      info = await stat(fsFile);
    } catch {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.notFound, false, `本地文件不存在：${filePath}`);
    }
    if (info.isDirectory()) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, `不能将目录作为文件读取：${filePath}`);
    }
    return {
      name: basename(fsFile),
      rawUrl: `${LOCAL_URL_PREFIX}${fsFile}`,
    };
  }

  async put(remotePath: string, buffer: Buffer): Promise<void> {
    const fsFile = this.resolveFsPath(remotePath, true);
    await mkdir(dirname(fsFile), { recursive: true });
    await writeFile(fsFile, buffer);
  }

  async download(rawUrl: string): Promise<Buffer> {
    if (!rawUrl.startsWith(LOCAL_URL_PREFIX)) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, `无效的本地文件地址：${rawUrl}`);
    }
    const fsFile = this.assertInsideRoot(rawUrl.slice(LOCAL_URL_PREFIX.length));
    return readFile(fsFile);
  }

  static isValidDirectory(rootPath: string): boolean {
    try {
      return statSync(resolve(rootPath)).isDirectory();
    } catch {
      return false;
    }
  }
}
