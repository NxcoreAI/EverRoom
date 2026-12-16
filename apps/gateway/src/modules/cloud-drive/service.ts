/**
 * 云盘服务：目录浏览、项目挂载和挂载目录内的文件读写。
 * 挂载关系存 project_cloud_mounts，project_id 是 FA 项目编号（fa_projects.id）。
 *
 * 云盘凭证有两条路，按优先级：
 * 1. 桌面端登录云端的会话（fa-sync 的 FaCloudSession）：生产路径，客户端零配置，
 *    SaaS 把坚果云都配好，网关拿登录态调 SaaS 的云盘接口。
 * 2. gateway_metadata 里的直连配置（cloud_drive_config）：开发与测试用的覆盖项。
 */
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faProjects, gatewayMetadata, projectCloudMounts } from "../../infrastructure/database/schema.js";
import { AListClient, type AListEntry } from "./alist-client.js";
import {
  CLOUD_DRIVE_ERROR_CODES,
  CLOUD_DRIVE_IMAGE_SCAN_MAX_DEPTH,
  CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS,
  CLOUD_DRIVE_MATERIAL_MAX_BYTES,
} from "./contract.js";
import { SaasCloudClient, type CloudDriveSessionLike } from "./saas-client.js";
import { prepareMaterialImage } from "./image-material.js";
import { sniffImageMime } from "../../infrastructure/image-mime.js";
import { LocalNutstoreClient } from "./local-nutstore-client.js";

const CONFIG_KEY = "cloud_drive_config";
const LOCAL_ROOT_KEY = "cloud_drive_local_root";

/** 「列图片」认的扩展名。与 file_search 找图用的那组一致。 */
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif)$/i;

/**
 * 「列图片」扫目录的顺序依据：目录名带这些词的多半是素材或关键页面，优先扫；
 * 带渲染、交付、页图这类词的是报告分期产物（成百上千张逐页渲染），扫它们只会耗光目录预算。
 */
/** 素材路径：路径上带着这类目录名，说明是素材组，先扫、也只沿它往深里钻。 */
const MATERIAL_PATH_PATTERN = /产品图|产品图片|产品照|宣传图|市场|测算|竞品|对标|亮点|单页|团队|图片|照片|截图|素材/i;
const IMAGE_SCAN_SKIP_PATTERN = /render|渲染|deliver|交付|页图|diff|contact_|page[-_]?\d/i;

function formatMegabytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1)} MB`;
}

/** 列图片时的一行：`relativePath` 相对挂载目录，原样交给「登记进素材库」。 */
export interface CloudImageEntry {
  readonly relativePath: string;
  readonly name: string;
  readonly size: number;
  readonly modified: string | null;
}

/** 列图片的结果：按目录归组，便于助手看「哪一类素材在哪」。 */
export interface CloudImageScan {
  readonly root: string;
  readonly images: readonly CloudImageEntry[];
  /** 扫过的目录数；到上限时 `truncated` 为真，剩下的目录没扫。 */
  readonly scannedDirs: number;
  readonly truncated: boolean;
}

/** 两条路共用的客户端面。 */
export type CloudDriveClient = Pick<AListClient, "me" | "list" | "mkdir" | "get" | "put" | "download">;

export interface CloudDriveConfig {
  readonly baseUrl: string;
  readonly token: string;
}

export type CloudDriveMode = "local_nutstore" | "saas_webdav" | "alist" | "unconfigured";

export interface CloudDriveStatus {
  readonly configured: boolean;
  readonly baseUrl: string | null;
  readonly reachable: boolean;
  readonly username: string | null;
  readonly error: string | null;
  /** 当前运行模式：本地坚果云（0 限流）优先，未配置时回退 SaaS WebDAV。 */
  readonly mode?: CloudDriveMode;
  /** 本地坚果云模式下对应的本机同步根目录。 */
  readonly localRoot?: string | null;
}

/** 云盘操作的错误：带契约里的错误码，工具层照原样转给助手。 */
export class CloudDriveError extends Error {
  constructor(readonly code: string, readonly retryable: boolean, message: string) {
    super(message);
    this.name = "CloudDriveError";
  }
}

export interface CloudDriveMount {
  readonly dealId: string;
  readonly drivePath: string;
  readonly mountedAt: Date;
}

export interface MountSuggestion {
  readonly drivePath: string;
  readonly dirName: string;
  readonly matchedOn: string;
}

/** 扫描建议候选时最多下探的层数和每层最多看的目录数。
 *  实际的目录树是 /谦恒资本/1. Live Deal/项目名，项目目录在第三层，所以至少要探三层。 */
const SUGGEST_MAX_DEPTH = 3;
const SUGGEST_MAX_DIRS_PER_LEVEL = 200;

function normalizeForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s\u3000·・\-_()（）【】[\]]/g, "")
    .replace(/(股份)?有限(责任)?公司$/, "");
}

/**
 * 目录名里跟轮次断开的「名」段：闪电兔—C轮 → 闪电兔，Cyplore_天使轮 → cyplore。
 * 只按轮次类的分隔符切（_ — – - · 、 , /），空格算名字的一部分（Elo Robotics_种子轮
 * 的名段是 elo robotics，切成 elo 会把带 elo 的名字都误配上）。纯数字段不认。
 */
function dirBaseOf(name: string): string {
  const base = (name.split(/[_—–\-·、,，/]/)[0] ?? "").trim();
  if (base.length < 2 || /^\d+\.?$/.test(base)) return "";
  return normalizeForMatch(base);
}

/** 拉丁字连续段；≥7 位才够格做模糊比较，短的（pre-a、preipo 这类轮次词）太容易撞。 */
function latinRunsOf(value: string): string[] {
  return value.match(/[a-z0-9]{7,}/g) ?? [];
}

/** 拼写差一拍的别名：相等、互含或编辑距离 ≤1（pureblueai 对 purblueai）。 */
function closeEnough(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let diff = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    diff += 1;
    if (diff > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else {
      i += 1;
      j += 1;
    }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

/**
 * 一个目录名和项目名有多像：3 = 全名互相包含；2 = 名字段（简称）被项目名包含；
 * 1 = 兜底的拉丁名段近似（拼写差一拍的别名混排，如 PurblueAI清蓝 对 清蓝智汇（Pureblue AI））。
 * 拉丁段不够长或差一拍以上不算，科技、天使轮这类词也不会误配。
 */
function matchScoreOf(needleNorm: string, dirName: string): number {
  const dirNorm = normalizeForMatch(dirName);
  if (dirNorm.includes(needleNorm) || needleNorm.includes(dirNorm)) return 3;
  const base = dirBaseOf(dirName);
  if (base !== "" && needleNorm.includes(base)) return 2;
  const needleRuns = latinRunsOf(needleNorm);
  if (needleRuns.length === 0) return 0;
  const targetRuns = latinRunsOf(base || dirNorm);
  if (targetRuns.length === 0) return 0;
  return needleRuns.some((run) => targetRuns.some((other) => closeEnough(run, other))) ? 1 : 0;
}

function clientOf(config: CloudDriveConfig): CloudDriveClient {
  return new AListClient(config.baseUrl, config.token);
}

/** 云盘图片登记进素材库后的结果：`ref` 可直接作为 PPT 配图地址。 */
export interface CloudImageMaterial {
  readonly ref: string;
  readonly relativePath: string;
  /** 入库（压缩后）的字节数。 */
  readonly bytes: number;
  /** 云盘原片的字节数。 */
  readonly sourceBytes: number;
  /** 是否缩过图（原片太大时按 PPT 需要的尺寸重编码）。 */
  readonly resized: boolean;
  readonly width: number | null;
  readonly height: number | null;
}

/** 云盘服务新增/改动的依赖注入：素材库（PPT 配图用的 CAS）和文件库（登记成资料）。 */
export interface CloudDriveServiceOptions {
  /** 测试注入假客户端的缝；生产默认真客户端。 */
  readonly clientFor?: (config: CloudDriveConfig) => CloudDriveClient;
  /** 桌面端登录云端的会话；没有时退回元数据直连配置。 */
  readonly session?: () => CloudDriveSessionLike | null;
  /** 文档解析：dataDir 是资产目录，ocr 是本机文字识别（扫描页用）。 */
  readonly extract?: {
    readonly dataDir: string;
    readonly ocr: () => import("../../infrastructure/local-ocr.js").LocalOcr | null;
  };
  /** 素材库：云盘图片按内容哈希存进同一个对象库，返回 everroom-material:// 引用。 */
  readonly materials?: () => CloudDriveMaterialSink | null;
  /** 文件库：把云盘图片登记成「资料」条目，让 file_search 能按文件名找到。 */
  readonly files?: () => CloudDriveFileRegistrar | null;
}

/** 素材库的最小面：SDK 里只用到这一个方法。 */
export interface CloudDriveMaterialSink {
  saveImageBlob(buffer: Buffer, mime: string): Promise<{ contentHash: string }>;
}

/** 文件库的最小面：登记一个图片文件，返回它在库里的条目编号。 */
export interface CloudDriveFileRegistrar {
  upload(input: {
    filename: string;
    buffer: Buffer;
    mime: string;
    assetKind: "photo";
    originChannel: string;
  }): Promise<{ fileId: string; deduped: boolean }>;
}

export class CloudDriveService {
  private readonly clientFor: (config: CloudDriveConfig) => CloudDriveClient;
  private readonly session: () => CloudDriveSessionLike | null;
  private readonly extract: CloudDriveServiceOptions["extract"] | undefined;
  private readonly materials: () => CloudDriveMaterialSink | null;
  private readonly files: () => CloudDriveFileRegistrar | null;

  constructor(private readonly db: GatewayDatabase, options: CloudDriveServiceOptions = {}) {
    this.clientFor = options.clientFor ?? clientOf;
    this.session = options.session ?? (() => null);
    this.extract = options.extract;
    this.materials = options.materials ?? (() => null);
    this.files = options.files ?? (() => null);
  }

  private readConfig(): CloudDriveConfig | null {
    const row = this.db
      .select({ value: gatewayMetadata.value })
      .from(gatewayMetadata)
      .where(eq(gatewayMetadata.key, CONFIG_KEY))
      .get();
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as { baseUrl?: unknown; token?: unknown };
      if (typeof parsed.baseUrl !== "string" || !parsed.baseUrl.trim()) return null;
      if (typeof parsed.token !== "string" || !parsed.token.trim()) return null;
      return { baseUrl: parsed.baseUrl.trim(), token: parsed.token.trim() };
    } catch {
      return null;
    }
  }

  getLocalNutstoreRoot(): string | null {
    const row = this.db
      .select({ value: gatewayMetadata.value })
      .from(gatewayMetadata)
      .where(eq(gatewayMetadata.key, LOCAL_ROOT_KEY))
      .get();
    if (!row) return null;
    try {
      const parsed = JSON.parse(row.value) as { rootPath?: unknown };
      if (typeof parsed.rootPath !== "string" || !parsed.rootPath.trim()) return null;
      return parsed.rootPath.trim();
    } catch {
      return null;
    }
  }

  /** 配置或清除本机坚果云同步根目录。传入 null/空串切回云端 WebDAV 模式。 */
  async setLocalNutstoreRoot(rootPath: string | null): Promise<CloudDriveStatus> {
    const cleaned = rootPath?.trim() ?? "";
    if (!cleaned) {
      this.db.delete(gatewayMetadata).where(eq(gatewayMetadata.key, LOCAL_ROOT_KEY)).run();
      return this.status();
    }
    if (!LocalNutstoreClient.isValidDirectory(cleaned)) {
      throw new Error(`找不到本地坚果云目录：${cleaned}`);
    }
    this.db
      .insert(gatewayMetadata)
      .values({ key: LOCAL_ROOT_KEY, value: JSON.stringify({ rootPath: cleaned }), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: gatewayMetadata.key,
        set: { value: JSON.stringify({ rootPath: cleaned }), updatedAt: new Date() },
      })
      .run();
    return this.status();
  }

  private localNutstoreClient(): LocalNutstoreClient | null {
    const rootPath = this.getLocalNutstoreRoot();
    if (!rootPath || !LocalNutstoreClient.isValidDirectory(rootPath)) return null;
    return new LocalNutstoreClient(rootPath);
  }

  private fallbackSaasClient(): SaasCloudClient | null {
    const session = this.session();
    return session ? new SaasCloudClient(session) : null;
  }

  private activeClient(): { client: CloudDriveClient; baseUrl: string; mode: Exclude<CloudDriveMode, "unconfigured">; localRoot: string | null } | null {
    const config = this.readConfig();
    if (config) return { client: this.clientFor(config), baseUrl: config.baseUrl, mode: "alist", localRoot: null };
    const local = this.localNutstoreClient();
    if (local) return { client: local, baseUrl: `local://${local.rootPath}`, mode: "local_nutstore", localRoot: local.rootPath };
    const session = this.session();
    if (session) return { client: new SaasCloudClient(session), baseUrl: session.baseUrl, mode: "saas_webdav", localRoot: null };
    return null;
  }

  private requireClient(): CloudDriveClient {
    const active = this.activeClient();
    if (!active) throw new Error("云盘还没有连接：登录云端账号或绑定本地坚果云目录后自动连接。");
    return active.client;
  }

  async status(): Promise<CloudDriveStatus> {
    const active = this.activeClient();
    if (!active) {
      return {
        configured: false,
        baseUrl: null,
        reachable: false,
        username: null,
        error: null,
        mode: "unconfigured",
        localRoot: null,
      };
    }
    try {
      const username = await active.client.me();
      return {
        configured: true,
        baseUrl: active.baseUrl,
        reachable: true,
        username: username || null,
        error: null,
        mode: active.mode,
        localRoot: active.localRoot,
      };
    } catch (cause) {
      return {
        configured: true,
        baseUrl: active.baseUrl,
        reachable: false,
        username: null,
        error: cause instanceof Error ? cause.message : String(cause),
        mode: active.mode,
        localRoot: active.localRoot,
      };
    }
  }

  /** 保存连接配置并当场验证。验证不过不保存。 */
  async saveConfig(input: CloudDriveConfig): Promise<CloudDriveStatus> {
    const baseUrl = input.baseUrl.trim();
    const token = input.token.trim();
    if (!/^https?:\/\//.test(baseUrl)) throw new Error("AList 地址要以 http:// 或 https:// 开头。");
    if (!token) throw new Error("AList 令牌不能为空。");
    const probe = await this.clientFor({ baseUrl, token }).me();
    this.db
      .insert(gatewayMetadata)
      .values({ key: CONFIG_KEY, value: JSON.stringify({ baseUrl, token }), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: gatewayMetadata.key,
        set: { value: JSON.stringify({ baseUrl, token }), updatedAt: new Date() },
      })
      .run();
    return { configured: true, baseUrl, reachable: true, username: probe || null, error: null };
  }

  async list(dirPath: string): Promise<AListEntry[]> {
    const path = dirPath.trim() || "/";
    const active = this.activeClient();
    // 本地坚果云模式：直读本机磁盘（0 网络、永不 429）；若用户做了选择性同步导致该子目录本地不存在，自动回退云端。
    if (active?.mode === "local_nutstore") {
      try {
        return await active.client.list(path);
      } catch (error) {
        const fallback = this.fallbackSaasClient();
        if (fallback && error instanceof CloudDriveError && error.code === CLOUD_DRIVE_ERROR_CODES.notFound) {
          return fallback.list(path);
        }
        throw error;
      }
    }
    // 远端列表由客户端做 60s/90s TTL 缓存与 Singleflight 合并（SaaS 与 AList 各自实现）。
    return this.requireClient().list(path);
  }

  /** 项目挂在哪个目录。没挂返回 null。 */
  getMount(dealId: string): CloudDriveMount | null {
    const row = this.db
      .select()
      .from(projectCloudMounts)
      .where(eq(projectCloudMounts.projectId, dealId))
      .get();
    if (!row) return null;
    return { dealId: row.projectId, drivePath: row.drivePath, mountedAt: row.mountedAt };
  }

  /** 项目对话的房间编号换 FA 项目编号。没这个房间返回 null。 */
  dealIdOfRoom(roomId: string): string | null {
    const row = this.db
      .select({ id: faProjects.id })
      .from(faProjects)
      .where(eq(faProjects.roomId, roomId))
      .get();
    return row?.id ?? null;
  }

  private requireMount(dealId: string): CloudDriveMount {
    const mount = this.getMount(dealId);
    if (!mount) throw new Error("这个项目还没有挂云盘目录。先在项目的云盘页选一个目录。");
    return mount;
  }

  /** 挂载（或改挂）一个目录。目录要真实存在。 */
  async setMount(dealId: string, drivePath: string): Promise<CloudDriveMount> {
    const path = drivePath.trim();
    if (!path.startsWith("/")) throw new Error("云盘目录要用以 / 开头的完整路径。");
    const client = this.requireClient();
    const parent = path.slice(0, path.lastIndexOf("/")) || "/";
    const entries = await client.list(parent);
    const parentPrefix = parent === "/" ? "" : parent;
    if (!entries.some((entry) => entry.isDir && `${parentPrefix}/${entry.name}` === path)) {
      throw new Error(`云盘上找不到目录 ${path}。`);
    }
    const now = new Date();
    this.db
      .insert(projectCloudMounts)
      .values({ projectId: dealId, drivePath: path, mountedAt: now })
      .onConflictDoUpdate({
        // 一个项目一行：改挂即覆盖。
        target: projectCloudMounts.projectId,
        set: { drivePath: path, mountedAt: now },
      })
      .run();
    return { dealId, drivePath: path, mountedAt: now };
  }

  removeMount(dealId: string): boolean {
    const changes = this.db.delete(projectCloudMounts).where(eq(projectCloudMounts.projectId, dealId)).run().changes;
    return changes > 0;
  }

  /** 项目在本地坚果云里的真实目录（本地坚果云模式才有）；没有就返回 null。 */
  getLocalMountDir(dealId: string): string | null {
    const mount = this.getMount(dealId);
    if (!mount) return null;
    const local = this.activeClient()?.mode === "local_nutstore" ? this.localNutstoreClient() : null;
    return local?.resolveExistingFsPath(mount.drivePath) ?? null;
  }

  /**
   * 按项目名找备选目录：扫云盘头两层目录，目录名和项目简称或公司全名对得上就列为候选。
   * 对得上的判据是去空白和公司后缀后互相包含。
   */
  async suggestMounts(dealId: string): Promise<MountSuggestion[]> {
    const project = this.db
      .select({ shortName: faProjects.shortName, companyFullName: faProjects.companyFullName })
      .from(faProjects)
      .where(eq(faProjects.id, dealId))
      .get();
    if (!project) return [];
    const needles = [project.shortName, project.companyFullName]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 1)
      .map((value) => ({ raw: value.trim(), norm: normalizeForMatch(value) }))
      .filter((value) => value.norm.length >= 2);
    if (needles.length === 0) return [];

    const client = this.requireClient();
    const seen = new Set<string>(["/"]);
    let level: string[] = ["/"];
    const found: Array<MountSuggestion & { score: number }> = [];
    let rateLimited = false;
    for (let depth = 0; depth < SUGGEST_MAX_DEPTH && level.length > 0 && !rateLimited; depth += 1) {
      const next: string[] = [];
      let scanned = 0;
      for (const dir of level) {
        let entries: AListEntry[];
        try {
          entries = await client.list(dir);
        } catch (cause) {
          const coded = cause as { code?: unknown; status?: unknown } | null;
          if (coded?.code === CLOUD_DRIVE_ERROR_CODES.rateLimited || coded?.status === 429) {
            rateLimited = true;
            break;
          }
          continue;
        }
        for (const entry of entries) {
          if (!entry.isDir) continue;
          if (entry.name.startsWith(".")) continue;
          const child = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
          if (seen.has(child)) continue;
          seen.add(child);
          // 取打分最高的那种匹配；同级下探照旧。
          let bestHit: { raw: string; score: number } | null = null;
          for (const needle of needles) {
            const score = matchScoreOf(needle.norm, entry.name);
            if (score > 0 && (!bestHit || score > bestHit.score)) bestHit = { raw: needle.raw, score };
          }
          if (bestHit) {
            found.push({ drivePath: child, dirName: entry.name, matchedOn: bestHit.raw, score: bestHit.score });
          } else if (scanned < SUGGEST_MAX_DIRS_PER_LEVEL) {
            next.push(child);
            scanned += 1;
          }
        }
      }
      level = next;
    }
    // 匹配质量高的排前面；同分按路径稳定排。
    found.sort((a, b) => b.score - a.score || a.drivePath.localeCompare(b.drivePath));
    return found.slice(0, 10).map(({ drivePath, dirName, matchedOn }) => ({ drivePath, dirName, matchedOn }));
  }

  /** 往项目挂载目录里写文件。fileName 可以带子目录，目录不存在会建。 */
  async writeFile(dealId: string, fileName: string, buffer: Buffer): Promise<string> {
    const mount = this.requireMount(dealId);
    const clean = fileName.trim().replace(/^\/+/, "");
    if (!clean || clean.includes("..")) throw new Error("文件名不合法。");
    const active = this.activeClient();
    if (!active) throw new Error("云盘还没有连接：登录云端账号或绑定本地坚果云目录后自动连接。");
    const client = active.client;
    const remotePath = `${mount.drivePath.replace(/\/+$/, "")}/${clean}`;
    const dirPart = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
    // AList 的 put 不建父目录，需逐层补齐；SaaS 与本地坚果云的 put 内部已自动建父目录，省去多余 list/mkdir。
    if (active.mode === "alist") {
      const segments = dirPart.split("/").filter(Boolean);
      let current = "";
      for (const segment of segments) {
        current += `/${segment}`;
        try {
          await client.list(current);
        } catch {
          await client.mkdir(current);
        }
      }
    }
    await client.put(remotePath, buffer);
    return remotePath;
  }

  /**
   * 把助手给的 fileName 解析成挂载目录里的真实相对路径。
   * 助手可能给裸文件名、少了一层的子路径，或者连挂载目录一起给的全路径；这里按顺序试：
   * 1. 挂载目录 + fileName 能读到（列它的父目录核一遍），就用它；
   * 2. 否则按文件名在挂载目录里递归查找，恰好一处命中就用它；
   * 3. 都没有就报「找不到」，并列出挂载目录，让助手照真实路径重新给——不把错路径送到云端。
   */
  private async resolveFileInMount(
    client: CloudDriveClient,
    mount: CloudDriveMount,
    fileName: string,
  ): Promise<string> {
    const root = mount.drivePath.replace(/\/+$/, "") || "/";
    const normalized = fileName.trim().replace(/\/+/g, "/").replace(/^\/+/, "");
    if (!normalized || normalized.split("/").some((segment) => segment === ".." || segment === ".")) {
      throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, "文件名不合法：不能为空，也不能带 . 或 .. 段。");
    }
    const candidates: string[] = [];
    const full = `${root}/${normalized}`;
    candidates.push(full);
    // 给了全路径（前面带了挂载目录的一部分）也认。
    if (root !== "/" && full.toLowerCase().startsWith(`${root.toLowerCase()}/`)) {
      const stripped = full.slice(root.length + 1);
      if (stripped !== normalized) candidates.push(`${root}/${stripped}`);
    }
    for (const candidate of candidates) {
      const hit = await this.fileExists(client, candidate);
      if (hit) return candidate.slice(root.length + 1).replace(/^\/+/, "");
    }
    // fileName 看起来像全路径（前面带着挂载目录的一部分，如 "1. Live Deal/CYPLORE_天使轮/…"）：
    // 从挂载目录的各层名字往后剥，直到剩下的部分能在挂载目录里找到。
    const segments = normalized.split("/");
    const rootSegments = root.split("/").filter(Boolean);
    for (let skip = 0; skip < segments.length - 1; skip += 1) {
      const tail = segments.slice(skip).join("/");
      if (!rootSegments.some((segment) => segment === segments[skip])) continue;
      const stripped = await this.tryExisting(client, root, tail);
      if (stripped) return stripped;
    }
    const wantBase = normalized.slice(normalized.lastIndexOf("/") + 1);
    const matches = await this.findByBaseName(client, root, wantBase);
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) {
      throw new CloudDriveError(
        CLOUD_DRIVE_ERROR_CODES.notFound,
        false,
        `挂载目录里有 ${String(matches.length)} 个同名文件，请给完整相对路径：${matches.slice(0, 6).join("；")}`,
      );
    }
    const entries = await client.list(root);
    const listing = entries.slice(0, 40).map((entry) => `${entry.isDir ? "目录" : "文件"}  ${entry.name}${entry.isDir ? "/" : ""}`).join("\n");
    throw new CloudDriveError(
      CLOUD_DRIVE_ERROR_CODES.notFound,
      false,
      `在项目挂载目录 ${root} 里找不到「${wantBase}」。挂载目录下现有：\n${listing || "（空目录）"}\n换别的写法重试没有意义，先按上面的目录名核对文件在哪一层。`,
    );
  }

  /** 列图片时的一行：`relativePath` 相对挂载目录，原样交给「登记进素材库」。 */
  /** 绝对路径处的文件存在吗：列父目录按名字核，不靠 stat 抛错来猜。 */
  private async fileExists(client: CloudDriveClient, absolutePath: string): Promise<boolean> {
    const parent = absolutePath.slice(0, absolutePath.lastIndexOf("/")) || "/";
    const base = absolutePath.slice(absolutePath.lastIndexOf("/") + 1);
    try {
      const entries = await client.list(parent);
      return entries.some((entry) => !entry.isDir && entry.name === base);
    } catch {
      return false;
    }
  }

  /** 相对挂载目录的路径能读到就返回它本身，读不到返回 null。 */
  private async tryExisting(client: CloudDriveClient, root: string, relative: string): Promise<string | null> {
    const absolute = `${root === "/" ? "" : root}/${relative}`;
    return (await this.fileExists(client, absolute)) ? relative : null;
  }

  /** 在挂载目录里按文件名递归查找，返回相对挂载目录的路径。最多下探 4 层、每层看 200 项。 */
  private async findByBaseName(client: CloudDriveClient, root: string, baseName: string): Promise<string[]> {
    const found: string[] = [];
    const walk = async (dirPath: string, prefix: string, depth: number): Promise<void> => {
      if (depth > 4 || found.length > 8) return;
      const entries = await client.list(dirPath);
      for (const entry of entries.slice(0, 200)) {
        const childPath = `${dirPath === "/" ? "" : dirPath}/${entry.name}`;
        const childRelative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDir) {
          await walk(childPath, childRelative, depth + 1);
        } else if (entry.name === baseName) {
          found.push(childRelative);
        }
      }
    };
    await walk(root, "", 1);
    return found;
  }

  /** 读云盘里的一个文件。优先在项目挂载目录里解析；若传入 / 开头的云盘绝对路径且该文件存在，即使未挂载或跨目录也直接读取。 */
  async readFile(dealId: string, fileName: string): Promise<{ buffer: Buffer; relativePath: string; size: number | null }> {
    const client = this.requireClient();
    const trimmed = fileName.trim();
    const mount = this.getMount(dealId);

    const tryAbsolute = async (): Promise<{ buffer: Buffer; relativePath: string; size: number | null } | null> => {
      if (!trimmed.startsWith("/")) return null;
      const normalizedAbs = `/${trimmed.replace(/\/+/g, "/").replace(/^\/+/, "")}`;
      if (normalizedAbs === "/" || normalizedAbs.split("/").some((segment) => segment === ".." || segment === ".")) {
        throw new CloudDriveError(CLOUD_DRIVE_ERROR_CODES.invalidPath, false, "文件名不合法：不能为空，也不能带 . 或 .. 段。");
      }
      if (!(await this.fileExists(client, normalizedAbs))) return null;
      const info = await client.get(normalizedAbs);
      const buffer = await client.download(info.rawUrl);
      return { buffer, relativePath: normalizedAbs, size: buffer.byteLength };
    };

    if (!mount) {
      const direct = await tryAbsolute();
      if (direct) return direct;
      throw new Error("这个项目还没有挂云盘目录。先在项目的云盘页选一个目录，或传入以 / 开头的完整云盘文件路径。");
    }

    const active = this.activeClient();
    try {
      const relative = await this.resolveFileInMount(client, mount, fileName);
      const root = mount.drivePath.replace(/\/+$/, "");
      const info = await client.get(`${root}/${relative}`);
      const buffer = await client.download(info.rawUrl);
      return { buffer, relativePath: relative, size: buffer.byteLength };
    } catch (error) {
      if (error instanceof CloudDriveError && error.code === CLOUD_DRIVE_ERROR_CODES.notFound) {
        // 本地坚果云模式做选择性同步时，未同步到本地的项目/文件自动回退云端 WebDAV。
        if (active?.mode === "local_nutstore") {
          const fallback = this.fallbackSaasClient();
          if (fallback) {
            const relative = await this.resolveFileInMount(fallback, mount, fileName);
            const root = mount.drivePath.replace(/\/+$/, "");
            const info = await fallback.get(`${root}/${relative}`);
            const buffer = await fallback.download(info.rawUrl);
            return { buffer, relativePath: relative, size: buffer.byteLength };
          }
        }
        const direct = await tryAbsolute();
        if (direct) return direct;
      }
      throw error;
    }
  }

  /**
   * 在项目挂载目录里按扩展名找图片，按目录分组给出。
   * 跳过以 . 开头的目录（工具痕迹、缓存），限制层数与目录数：一次扫完整棵树会触发云端限流。
   */
  async listImages(dealId: string, options: { readonly maxDepth?: number } = {}): Promise<CloudImageScan> {
    const mount = this.requireMount(dealId);
    const maxDepth = Math.min(Math.max(Math.trunc(options.maxDepth ?? CLOUD_DRIVE_IMAGE_SCAN_MAX_DEPTH), 1), CLOUD_DRIVE_IMAGE_SCAN_MAX_DEPTH);
    const client = this.requireClient();
    const root = mount.drivePath.replace(/\/+$/, "") || "/";
    const images: CloudImageEntry[] = [];
    const seen = new Set<string>([root]);
    // 只沿素材路径钻浅层，另外再跑一遍「按目录名找素材目录」的深搜：
    // 一层层扫的话，工作底稿这种平铺目录会在到达「4. 融资材料收集」之前就把预算吃光。
    let level: string[] = [root];
    let scannedDirs = 0;
    let truncated = false;
    // 路径里有没有素材类目录名（产品图、市场测算、竞品…）：带这类词的目录先扫、优先深入。
    const onMaterialPath = (dirPath: string): boolean => MATERIAL_PATH_PATTERN.test(dirPath);

    // 深搜：只有名字带素材词（或因父目录是素材目录而算在素材路径上）的目录才列进结果；
    // 为找它而列的普通父目录（如「4. 融资材料收集」）不计预算——它们子目录少，开销小。
    const deepScan = async (dir: string, depth: number): Promise<void> => {
      let entries: AListEntry[];
      try {
        entries = await client.list(dir);
      } catch {
        return;
      }
      const materialDir = onMaterialPath(dir);
      if (materialDir && scannedDirs >= CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS) { truncated = true; return; }
      if (materialDir) scannedDirs += 1;
      for (const entry of entries) {
        if (!entry.isDir) continue;
        if (entry.name.startsWith(".")) continue;
        if (IMAGE_SCAN_SKIP_PATTERN.test(entry.name)) continue;
        const child = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
        if (seen.has(child)) continue;
        if (!onMaterialPath(child)) {
          // 普通目录：只往下找素材目录，不列文件、不计预算。
          if (depth + 2 < maxDepth) await deepScan(child, depth + 1);
          continue;
        }
        if (scannedDirs >= CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS) { truncated = true; return; }
        seen.add(child);
        scannedDirs += 1;
        for (const file of await client.list(child).catch(() => [] as AListEntry[])) {
          if (file.isDir || !IMAGE_FILE_PATTERN.test(file.name)) continue;
          const absolute = `${child}/${file.name}`;
          images.push({
            relativePath: root === "/" ? absolute.slice(1) : absolute.slice(root.length + 1),
            name: file.name,
            size: file.size,
            modified: file.modified,
          });
        }
        if (depth + 1 < maxDepth) await deepScan(child, depth + 1);
      }
    };
    await deepScan(root, 0);
    for (let depth = 0; depth < maxDepth && level.length > 0; depth += 1) {
      // 素材路径排在前面扫：预算有限时先保证素材，不先喂给报告产物。
      level = [
        ...level.filter(onMaterialPath),
        ...level.filter((dir) => !onMaterialPath(dir)),
      ];
      const next: string[] = [];
      for (const dir of level) {
        if (scannedDirs >= CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS) {
          truncated = true;
          break;
        }
        scannedDirs += 1;
        let entries: AListEntry[];
        try {
          entries = await client.list(dir);
        } catch {
          continue;
        }
        for (const entry of entries) {
          if (entry.isDir) {
            if (entry.name.startsWith(".")) continue;
            // 报告渲染产物（render/交付/逐页图）整目录跳过：它们不是配图素材，还会吃光目录预算。
            if (IMAGE_SCAN_SKIP_PATTERN.test(entry.name)) continue;
            const child = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
            if (seen.has(child)) continue;
            seen.add(child);
            next.push(child);
            continue;
          }
          if (!IMAGE_FILE_PATTERN.test(entry.name)) continue;
          const absolute = dir === "/" ? `/${entry.name}` : `${dir}/${entry.name}`;
          images.push({
            relativePath: root === "/" ? absolute.slice(1) : absolute.slice(root.length + 1),
            name: entry.name,
            size: entry.size,
            modified: entry.modified,
          });
        }
      }
      if (truncated) break;
      // 下一层排序：素材路径上的目录先扫，其余保持发现顺序。一层只有几十个目录时影响不大；
      // 平铺目录（工作底稿）一次冒出上百个子目录时，这一步决定预算花在素材上还是报告产物上。
      const prioritized = next.filter(onMaterialPath);
      if (prioritized.length > 0) level = [...prioritized, ...next.filter((dir) => !onMaterialPath(dir))];
      else level = next;
    }
    // 算完再统一看预算有没有真的用完（最后一层扫完不算截断）。
    return { root, images, scannedDirs, truncated: truncated || scannedDirs >= CLOUD_DRIVE_IMAGE_SCAN_MAX_DIRS };
  }

  /**
   * 把云盘图片登记进本地素材库：字节按内容哈希存进 PPT 配图同一个对象库，
   * 同时登记进文件库（资料），让 file_search 按文件名也能找到。
   * 返回的 ref 可直接作为 PPT 配图地址。
   */
  async registerImageAsMaterial(dealId: string, fileName: string): Promise<CloudImageMaterial> {
    const reading = await this.readFile(dealId, fileName);
    if (reading.size !== null && reading.size > CLOUD_DRIVE_MATERIAL_MAX_BYTES) {
      throw new CloudDriveError(
        CLOUD_DRIVE_ERROR_CODES.payloadTooLarge,
        false,
        `「${reading.relativePath}」有 ${formatMegabytes(reading.size)}，超过单张上限 ${formatMegabytes(CLOUD_DRIVE_MATERIAL_MAX_BYTES)}，不适合直接进 PPT。换一张更小的图。`,
      );
    }
    const mime = sniffImageMime(reading.buffer);
    if (!mime) {
      throw new CloudDriveError(
        CLOUD_DRIVE_ERROR_CODES.invalidPath,
        false,
        `「${reading.relativePath}」不是可识别的图片（支持 PNG、JPEG、WebP、GIF）。`,
      );
    }
    const sink = this.materials();
    if (!sink) throw new Error("素材库不可用：这个部署没有接素材对象库。");
    // 原片常到 20~40 MB、四五千像素宽：先进 PPT 用的尺寸再入库，PPT 文件才不会臃肿。
    const prepared = await prepareMaterialImage(reading.buffer, mime);
    const { contentHash } = await sink.saveImageBlob(prepared.buffer, prepared.mime);
    // 登记失败不挡配图：file_search 找不到时，PPT 仍然能用这个引用。
    const registrar = this.files();
    if (registrar) {
      const baseName = reading.relativePath.slice(reading.relativePath.lastIndexOf("/") + 1);
      await registrar.upload({
        filename: baseName,
        buffer: prepared.buffer,
        mime: prepared.mime,
        assetKind: "photo",
        originChannel: "cloud-drive",
      }).catch(() => undefined);
    }
    return {
      ref: `everroom-material://${contentHash}`,
      relativePath: reading.relativePath,
      bytes: prepared.buffer.byteLength,
      sourceBytes: reading.buffer.byteLength,
      resized: prepared.resized,
      width: prepared.width,
      height: prepared.height,
    };
  }

  /**
   * 读文件并解出文字：PDF、Word、Excel、PPT 走网关的文档读取器（本机解析），
   * 纯文本直接读。原来把字节当 UTF-8 吐出来，二进制文件全是乱码，助手读不到内容。
   * 返回 markdown 文本和格式；不支持的格式如实报。
   */
  async readText(dealId: string, fileName: string): Promise<{ text: string; format: string; relativePath: string }> {
    const { buffer, relativePath } = await this.readFile(dealId, fileName);
    // 文件名以实际读到的那份为准：助手给的路径可能少了目录，展示和解析都要用真实路径。
    const base = relativePath.slice(relativePath.lastIndexOf("/") + 1);
    const extractor = this.extract;
    if (!extractor) {
      // 没接解析器（测试或最小部署）：纯文本按 UTF-8；二进制如实拒绝，不再吐乱码。
      const guessed = /\.(txt|md|markdown|csv|tsv|json|xml|html?|log)$/i.test(base);
      if (guessed) return { text: buffer.toString("utf8"), format: "text", relativePath };
      throw new Error(`不能直接读 ${base} 的内容：这个部署没有接文档解析。`);
    }
    const { readDocument } = await import("../document-understanding/readers/index.js");
    try {
      const reading = await readDocument({
        filename: base,
        buffer,
        dataDir: extractor.dataDir,
        ocr: extractor.ocr(),
      });
      return { text: reading.markdown, format: reading.format, relativePath };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message === "document_format_not_supported") {
        throw new Error(`${base} 这种格式读不了文字，支持 PDF、Word、Excel、PPT、纯文本。`, { cause });
      }
      throw cause;
    }
  }
}
