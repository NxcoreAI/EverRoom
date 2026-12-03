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
import { SaasCloudClient, type CloudDriveSessionLike } from "./saas-client.js";

const CONFIG_KEY = "cloud_drive_config";

/** 两条路共用的客户端面。 */
export type CloudDriveClient = Pick<AListClient, "me" | "list" | "mkdir" | "get" | "put" | "download">;

export interface CloudDriveConfig {
  readonly baseUrl: string;
  readonly token: string;
}

export interface CloudDriveStatus {
  readonly configured: boolean;
  readonly baseUrl: string | null;
  readonly reachable: boolean;
  readonly username: string | null;
  readonly error: string | null;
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
}

export class CloudDriveService {
  private readonly clientFor: (config: CloudDriveConfig) => CloudDriveClient;
  private readonly session: () => CloudDriveSessionLike | null;
  private readonly extract: CloudDriveServiceOptions["extract"] | undefined;

  constructor(private readonly db: GatewayDatabase, options: CloudDriveServiceOptions = {}) {
    this.clientFor = options.clientFor ?? clientOf;
    this.session = options.session ?? (() => null);
    this.extract = options.extract;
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

  private activeClient(): { client: CloudDriveClient; baseUrl: string } | null {
    const config = this.readConfig();
    if (config) return { client: this.clientFor(config), baseUrl: config.baseUrl };
    const session = this.session();
    if (session) return { client: new SaasCloudClient(session), baseUrl: session.baseUrl };
    return null;
  }

  private requireClient(): CloudDriveClient {
    const active = this.activeClient();
    if (!active) throw new Error("云盘还没有连接：登录云端账号后自动连接。");
    return active.client;
  }

  async status(): Promise<CloudDriveStatus> {
    const active = this.activeClient();
    if (!active) {
      return { configured: false, baseUrl: null, reachable: false, username: null, error: null };
    }
    try {
      const username = await active.client.me();
      return { configured: true, baseUrl: active.baseUrl, reachable: true, username: username || null, error: null };
    } catch (cause) {
      return {
        configured: true,
        baseUrl: active.baseUrl,
        reachable: false,
        username: null,
        error: cause instanceof Error ? cause.message : String(cause),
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
    for (let depth = 0; depth < SUGGEST_MAX_DEPTH && level.length > 0; depth += 1) {
      const next: string[] = [];
      let scanned = 0;
      for (const dir of level) {
        let entries: AListEntry[];
        try {
          entries = await client.list(dir);
        } catch {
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
    const client = this.requireClient();
    const remotePath = `${mount.drivePath.replace(/\/+$/, "")}/${clean}`;
    const dirPart = remotePath.slice(0, remotePath.lastIndexOf("/")) || "/";
    // AList 的 put 不建父目录，先补齐缺失的层级。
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
    await client.put(remotePath, buffer);
    return remotePath;
  }

  /** 读挂载目录里的一个文件。fileName 相对挂载目录。 */
  async readFile(dealId: string, fileName: string): Promise<Buffer> {
    const mount = this.requireMount(dealId);
    const clean = fileName.trim().replace(/^\/+/, "");
    if (!clean || clean.includes("..")) throw new Error("文件名不合法。");
    const client = this.requireClient();
    const info = await client.get(`${mount.drivePath.replace(/\/+$/, "")}/${clean}`);
    return client.download(info.rawUrl);
  }

  /**
   * 读文件并解出文字：PDF、Word、Excel、PPT 走网关的文档读取器（本机解析），
   * 纯文本直接读。原来把字节当 UTF-8 吐出来，二进制文件全是乱码，助手读不到内容。
   * 返回 markdown 文本和格式；不支持的格式如实报。
   */
  async readText(dealId: string, fileName: string): Promise<{ text: string; format: string }> {
    const buffer = await this.readFile(dealId, fileName);
    const base = fileName.trim().replace(/^\/+/, "").slice(fileName.trim().lastIndexOf("/") + 1);
    const extractor = this.extract;
    if (!extractor) {
      // 没接解析器（测试或最小部署）：纯文本按 UTF-8；二进制如实拒绝，不再吐乱码。
      const guessed = /\.(txt|md|markdown|csv|tsv|json|xml|html?|log)$/i.test(base);
      if (guessed) return { text: buffer.toString("utf8"), format: "text" };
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
      return { text: reading.markdown, format: reading.format };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message === "document_format_not_supported") {
        throw new Error(`${base} 这种格式读不了文字，支持 PDF、Word、Excel、PPT、纯文本。`, { cause });
      }
      throw cause;
    }
  }
}
