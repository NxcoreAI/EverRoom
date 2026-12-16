/**
 * 云盘工具：一份定义，两个入口。应用里的助手走 pi-tools 进程内直调；
 * 本机 MCP 客户端走 POST /v1/mcp/cloud-drive 的 JSON-RPC。
 *
 * 读写以项目挂载目录为界：读和写都只落在当前项目挂的目录里，
 * 换目录、取消挂载这些动作留给界面，助手不做。
 */
import { CloudDriveError, type CloudDriveService, type CloudImageScan } from "./service.js";
import { CLOUD_DRIVE_ERROR_CODES, CLOUD_DRIVE_READ_TEXT_LIMIT } from "./contract.js";

export interface CloudDriveToolDefinition {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly projectScoped: boolean;
}

export interface CloudDriveCaller {
  /** run = 应用里助手的一次运行；http = 本机 MCP 客户端。 */
  readonly kind: "run" | "http";
  /** run 调用方绑定的房间编号（项目对话才有）。 */
  readonly roomId?: string | null;
  /** 本次运行 ID，用于按 run 隔离连续失败计数，避免跨轮/跨对话污染。 */
  readonly runId?: string | null;
}

export interface CloudDriveToolResult {
  readonly ok: boolean;
  readonly text: string;
  /** 失败时按契约给的错误码；成功时不填。 */
  readonly code?: string;
  /** 失败能不能靠换个写法重试解决：false 时助手不要原样重试。 */
  readonly retryable?: boolean;
}

export const CLOUD_DRIVE_INSTRUCTIONS = [
  "这是谦恒资本（HKirin）的云盘服务：项目文件放在坚果云（经 AList 统一转接）。",
  "读和写都以当前项目挂载的云盘目录为准；项目还没挂目录时，先让用户在项目的云盘页选目录。",
  "写文件前先列一遍目录看现状，不要覆盖已有文件；要覆盖要和用户说清楚。",
  "云盘没连接或没挂载时，把返回的说明告诉用户，不要自己猜路径。",
  "cloud_drive_read / cloud_drive_write 的 fileName 一律是相对项目挂载目录的路径，用 / 分层，例如「4. 融资材料收集/六、财务数据/财务三表.xlsx」；不要只写文件名，也不要以 / 开头。",
  "读文件报「找不到」时，结果里会列出挂载目录和相近的候选路径。照着它给的路径改一次；还失败就把结果原样告诉用户，不要再换写法反复调同一个工具。",
  "做 BP、PPT、配图或找产品资料时：资料库没有相关图片，先用 cloud_drive_images 列出项目云盘里的图片，按目录名判断哪些能用；选中后调 cloud_drive_material 换回 everroom-material:// 引用，再把引用作为 PPT 配图地址。不要因为资料库为空就说没有素材。",
  "云盘图片的文件名常常没有意义（1.jpg、131.jpg 这类），用途看它所在的目录名：上级目录写着「产品图」就是产品图，写着「市场测算」「竞品」就按对应用途用。判断素材能不能用，以目录路径为准，不要因为文件名看不懂就放弃。",
  "云端返回限流（CLOUD_DRIVE_RATE_LIMITED）时，把说明原样告诉用户并等一会儿再试；不要连续重试。",
].join("\n");

export const CLOUD_DRIVE_TOOLS: readonly CloudDriveToolDefinition[] = [
  {
    name: "cloud_drive_status",
    title: "云盘连接状态",
    description: "看云盘（AList/坚果云）有没有连接、连的哪个地址。排查云盘问题先用这个。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    projectScoped: false,
  },
  {
    name: "cloud_drive_list",
    title: "列云盘目录",
    description:
      "列一个云盘目录下的文件和子目录。项目对话里不带 path 时默认列当前项目挂载的目录；别的时候要给以 / 开头的完整路径。",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "目录路径；项目对话里可省略" } },
      additionalProperties: false,
    },
    projectScoped: false,
  },
  {
    name: "cloud_drive_mount_info",
    title: "项目云盘挂载",
    description: "看当前项目挂了哪个云盘目录、什么时候挂的。",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    projectScoped: true,
  },
  {
    name: "cloud_drive_read",
    title: "读云盘文件",
    description: "读当前项目挂载目录里的一个文件，返回文本。支持 PDF、Word、Excel、PPT 与纯文本（自动提取正文与表格 Markdown）。fileName 用挂载目录下的相对路径；只写文件名或写错目录层时，网关会按文件名在挂载目录里找，找不到会把目录列出来。",
    inputSchema: {
      type: "object",
      properties: { fileName: { type: "string", description: "相对挂载目录的路径，可带子目录（如「4. 融资材料收集/六、财务数据/财务三表.xlsx」）" } },
      required: ["fileName"],
      additionalProperties: false,
    },
    projectScoped: true,
  },
  {
    name: "cloud_drive_write",
    title: "写云盘文件",
    description:
      "把一段文本写成当前项目挂载目录里的文件。同名文件会被覆盖，写以前先列目录确认。项目里生成的文档都用这个放进云盘。",
    inputSchema: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "相对挂载目录的文件名，可带子目录" },
        text: { type: "string", description: "文件正文（文本）" },
      },
      required: ["fileName", "text"],
      additionalProperties: false,
    },
    projectScoped: true,
  },
  {
    name: "cloud_drive_images",
    title: "列云盘图片",
    description:
      "列出当前项目挂载目录里的图片（PNG、JPEG、WebP、GIF），按目录分组，含相对路径和大小。"
      + "做 BP、PPT、配图、找产品图或市场测算图时先调这个，按目录名判断哪组素材能用："
      + "文件名常常没有意义，用途看它所在的目录（上级目录写着产品图、市场测算、竞品等）。"
      + "默认即 maxDepth=5，不要先传 3 再传 5 扫两遍以免触发云端限流。"
      + "只列文件名，不读图片内容；选中的图再交给 cloud_drive_material 换成可配图的引用。",
    inputSchema: {
      type: "object",
      properties: {
        maxDepth: { type: "integer", description: "最多向下扫几层目录，默认 5，最大 5", minimum: 1, maximum: 5 },
      },
      additionalProperties: false,
    },
    projectScoped: true,
  },
  {
    name: "cloud_drive_material",
    title: "云盘图片存为配图素材",
    description:
      "把云盘里的一张图片登记成本地素材库的图片，返回 everroom-material:// 引用；"
      + "这个引用可以直接作为 PPT 的配图地址（addImage 的 path），也能被 file_search 按文件名找到。"
      + "fileName 用 cloud_drive_images 给出的相对路径，原样传，不要改写。",
    inputSchema: {
      type: "object",
      properties: {
        fileName: { type: "string", description: "相对挂载目录的图片路径（cloud_drive_images 结果里的路径，原样传）" },
      },
      required: ["fileName"],
      additionalProperties: false,
    },
    projectScoped: true,
  },
];

export function cloudDriveToolByName(name: string): CloudDriveToolDefinition | null {
  return CLOUD_DRIVE_TOOLS.find((tool) => tool.name === name) ?? null;
}

function ok(text: string): CloudDriveToolResult {
  return { ok: true, text };
}

function fail(code: string, message: string, retryable = false): CloudDriveToolResult {
  return { ok: false, text: `[${code}] ${message}`, code, retryable };
}

/** 同一个工具连续失败几次就停止重试：换写法也不会变的那类错误，第一次就停。 */
const CLOUD_DRIVE_RETRY_STREAK_LIMIT = 2;

/** 同一个工具连续调了几次（有 runId 时按 runId+工具名隔离计数；成功一次清零）。 */
const recentCalls = new Map<string, number>();
const MAX_RECENT_CALL_KEYS = 500;

/** 测试用：清掉连续调用计数。 */
export function resetCloudDriveRetryStateForTests(): void {
  recentCalls.clear();
}

function noteCall(key: string, ok2: boolean, retryable: boolean): { streak: number; stop: boolean } {
  if (ok2) {
    recentCalls.set(key, 0);
    return { streak: 0, stop: false };
  }
  const streak = (recentCalls.get(key) ?? 0) + 1;
  if (!recentCalls.has(key) && recentCalls.size >= MAX_RECENT_CALL_KEYS) {
    const oldest = recentCalls.keys().next().value;
    if (oldest !== undefined) recentCalls.delete(oldest);
  }
  recentCalls.set(key, streak);
  // 不可重试的错误（找不到、路径不合法）再试同一个工具没有意义：第一次就停。
  return { streak, stop: !retryable || streak >= CLOUD_DRIVE_RETRY_STREAK_LIMIT };
}


function argsOf(params: Record<string, unknown>): Record<string, unknown> {
  return params && typeof params === "object" ? params : {};
}

function stringArg(args: Record<string, unknown>, key: string): string | null {
  const value = args[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function formatEntries(entries: ReadonlyArray<{ name: string; isDir: boolean; size: number; modified: string | null }>): string {
  if (entries.length === 0) return "目录是空的。";
  return entries
    .map((entry) => `${entry.isDir ? "目录" : "文件"}  ${entry.name}${entry.isDir ? "/" : ""}`)
    .join("\n");
}

function isRateLimitedError(cause: unknown): boolean {
  if (cause instanceof CloudDriveError) return cause.code === CLOUD_DRIVE_ERROR_CODES.rateLimited;
  const coded = cause as { code?: unknown } | null;
  return Boolean(coded && coded.code === CLOUD_DRIVE_ERROR_CODES.rateLimited);
}

/** 遇到云盘短窗口 429 时短暂退避一次，避免刚扫完目录紧接着换图时全量失败。 */
async function registerImageWithRateLimitRetry(
  service: CloudDriveService,
  dealId: string,
  fileName: string,
  retryDelayMs = 2_500,
) {
  try {
    return await service.registerImageAsMaterial(dealId, fileName);
  } catch (cause) {
    if (!isRateLimitedError(cause)) throw cause;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    return await service.registerImageAsMaterial(dealId, fileName);
  }
}

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${String(bytes)} B`;
}

const STATEMENT_TYPES = [
  { label: "现金流量表", re: /现金流量表/ },
  { label: "资产负债表", re: /资产负债表/ },
  { label: "利润表", re: /(?:利润表|损益表)/ },
  { label: "科目余额表", re: /科目余额表/ },
] as const;

/**
 * 检测项目方上传财务报表常见的「文件名与表内实际标题张冠李戴」（如 `现金流量表.xlsx` 内实际装的是 `资产负债表`），
 * 首轮即显式提示模型，避免模型误以为未读到而反复用同参重调触发只读去重锁。
 */
export function detectStatementTitleMismatch(filePath: string, content: string): string {
  const baseName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const expected = STATEMENT_TYPES.find((item) => item.re.test(baseName));
  if (!expected || !content.trim()) return "";
  // 正文内本来就包含目标报表标题时（如多 Sheet 合订本「财务三表」），不算错表
  if (expected.re.test(content)) return "";
  const head = content.slice(0, 360);
  const actual = STATEMENT_TYPES.find((item) => item.label !== expected.label && item.re.test(head));
  if (!actual) return "";
  return `【数据源异常提示】文件「${baseName}」内部实际表头为「${actual.label}」（全文未见「${expected.label}」），疑为源文件导出或命名错表。请勿重复调用 cloud_drive_read 重读同一文件；请结合已有报表推导并在数据缺口清单注明该原表缺失/错表。\n\n`;
}

/** 列图片的结果按目录分组：助手看「哪一组素材在哪」，比一长串平铺路径好判断。 */
function formatImageScan(scan: CloudImageScan): string {
  if (scan.images.length === 0) {
    return `挂载目录 ${scan.root} 下（扫了 ${String(scan.scannedDirs)} 个目录）没有找到图片。`;
  }
  const groups = new Map<string, string[]>();
  for (const image of scan.images) {
    const slash = image.relativePath.lastIndexOf("/");
    const dir = slash === -1 ? "（挂载目录根）" : image.relativePath.slice(0, slash);
    const line = `${image.relativePath}（${formatBytes(image.size)}）`;
    const list = groups.get(dir);
    if (list) list.push(line);
    else groups.set(dir, [line]);
  }
  const lines = [`挂载目录 ${scan.root} 下共 ${String(scan.images.length)} 张图片，按目录分组（路径都相对挂载目录，原样传给 cloud_drive_material）：`];
  for (const [dir, items] of groups) {
    lines.push(`\n【${dir}】`);
    for (const item of items) lines.push(`  ${item}`);
  }
  if (scan.truncated) lines.push(`\n（目录数到了上限，只扫了 ${String(scan.scannedDirs)} 个目录。要看更深的目录，用 cloud_drive_list 指定目录。）`);
  return lines.join("\n");
}

/** 助手调用云盘工具的统一入口。两个入口（pi / HTTP JSON-RPC）都走这里。 */
export async function executeCloudDriveTool(
  service: CloudDriveService,
  name: string,
  params: Record<string, unknown>,
  caller: CloudDriveCaller,
): Promise<CloudDriveToolResult> {
  const tool = cloudDriveToolByName(name);
  if (!tool) return fail("unknown_tool", `没有这个云盘工具：${name}`);
  const args = argsOf(params);

  // 项目作用域：run 带房间 → 换项目编号；作用域工具没有项目就是不能用。
  // 非作用域工具（如列目录）也顺手换出来，给「不带 path 默认挂载目录」用。
  let dealId: string | null = null;
  if (caller.kind === "run" && caller.roomId) {
    dealId = service.dealIdOfRoom(caller.roomId);
  }
  if (tool.projectScoped && !dealId) {
    if (caller.kind !== "run" || !caller.roomId) {
      return fail("scope_blocked", "这个工具只在绑定了项目的对话里可用。");
    }
    return fail("scope_blocked", "这个对话绑定的房间不是 FA 项目。");
  }

  const result = await runCloudDriveTool(service, name, args, dealId);
  const counterKey = caller.runId ? `${caller.runId}:${name}` : name;
  return withRetryGuard(counterKey, result);
}

/** 连续失败熔断：不可重试的错误第一次就停；可重试的连续两次也停。鼓励模型降级使用本地与 Room 材料推进，不中断等用户命令。 */
function withRetryGuard(counterKey: string, result: CloudDriveToolResult): CloudDriveToolResult {
  const { streak, stop } = noteCall(counterKey, result.ok, result.retryable !== false);
  if (result.ok || !stop) return result;
  // 失败说明本身已经带着错误码，这里只追加“停用该工具、改用兜底材料继续推进”的指令，不再叠一层码。
  const body = result.text.startsWith("[") ? result.text.slice(result.text.indexOf("]") + 1).trim() : result.text;
  return fail(
    result.code ?? CLOUD_DRIVE_ERROR_CODES.upstream,
    `${body}\n\n（这个工具已经连续失败 ${String(streak)} 次，不要再重复调用本工具。请直接改用项目档案、Room 文档或本地文件库中的已有材料继续完成任务，在最终回复里简要说明云盘该项未读到即可，不要停下等待用户确认。）`,
    false,
  );
}

async function runCloudDriveTool(
  service: CloudDriveService,
  name: string,
  args: Record<string, unknown>,
  dealId: string | null,
): Promise<CloudDriveToolResult> {
  try {
    switch (name) {
      case "cloud_drive_status": {
        const status = await service.status();
        if (!status.configured) return fail("not_configured", "云盘还没有连接。先在项目的云盘页填 AList 地址和令牌。");
        if (!status.reachable) return fail("unreachable", `云盘连不上：${status.error ?? "未知错误"}`);
        return ok(`云盘已连接：${status.baseUrl}（AList 用户 ${status.username ?? "未知"}）。`);
      }
      case "cloud_drive_list": {
        let path = stringArg(args, "path");
        if (!path && dealId) {
          const mount = service.getMount(dealId);
          if (!mount) return fail("not_mounted", "这个项目还没有挂云盘目录。先让用户在项目的云盘页选目录。");
          path = mount.drivePath;
        }
        const entries = await service.list(path ?? "/");
        return ok(`${path ?? "/"}\n${formatEntries(entries)}`);
      }
      case "cloud_drive_mount_info": {
        const mount = service.getMount(dealId!);
        if (!mount) return fail("not_mounted", "这个项目还没有挂云盘目录。");
        return ok(`挂载目录：${mount.drivePath}（${mount.mountedAt.toISOString()} 挂载）。`);
      }
      case "cloud_drive_read": {
        const fileName = stringArg(args, "fileName");
        if (!fileName) return fail(CLOUD_DRIVE_ERROR_CODES.invalidPath, "fileName 不能为空。");
        const reading = await service.readText(dealId!, fileName);
        // 长文档截断并说明：一次把上百万字塞进上下文没有意义，助手也知道后文没给。
        const LIMIT = CLOUD_DRIVE_READ_TEXT_LIMIT;
        // 助手给的路径可能跟实际读到的不一样（少了目录层）；开头带一行实际读到的路径，下次照抄。
        // 助手写的就是这份时不用重复。
        const asked = fileName.trim().replace(/\/+/g, "/").replace(/^\/+/, "");
        const resolved = asked === reading.relativePath ? "" : `（实际读取：${reading.relativePath}）\n`;
        // 路径提示放末尾：正文在前，不打断模型对文件内容的阅读。
        const suffix = resolved ? `\n\n${resolved.trim()}` : "";
        if (reading.text.length === 0) return ok(`（文件里没有读到文字，可能是扫描件或空文件。）${suffix}`);
        const mismatchBanner = detectStatementTitleMismatch(reading.relativePath || asked, reading.text);
        if (reading.text.length > LIMIT) {
          return ok(`${mismatchBanner}${reading.text.slice(0, LIMIT)}\n\n（内容太长，已截断；全文共 ${reading.text.length} 字。）${suffix}`);
        }
        return ok(`${mismatchBanner}${reading.text}${suffix}`);
      }
      case "cloud_drive_write": {
        const fileName = stringArg(args, "fileName");
        const text = typeof args.text === "string" ? args.text : null;
        if (!fileName) return fail(CLOUD_DRIVE_ERROR_CODES.invalidPath, "fileName 不能为空。");
        if (text === null) return fail(CLOUD_DRIVE_ERROR_CODES.invalidPath, "text 要是文本。");
        const remotePath = await service.writeFile(dealId!, fileName, Buffer.from(text, "utf8"));
        return ok(`已写入云盘：${remotePath}`);
      }
      case "cloud_drive_images": {
        const maxDepth = typeof args.maxDepth === "number" && Number.isFinite(args.maxDepth)
          ? Math.trunc(args.maxDepth)
          : undefined;
        const scan = await service.listImages(dealId!, maxDepth === undefined ? {} : { maxDepth });
        return ok(formatImageScan(scan));
      }
      case "cloud_drive_material": {
        const fileName = stringArg(args, "fileName");
        if (!fileName) return fail(CLOUD_DRIVE_ERROR_CODES.invalidPath, "fileName 不能为空。");
        const material = await registerImageWithRateLimitRetry(service, dealId!, fileName);
        const sizeNote = material.width && material.height ? `，${String(material.width)}×${String(material.height)} 像素` : "";
        const compressNote = material.resized
          ? `原片 ${formatBytes(material.sourceBytes)}，已缩到适用 PPT 的尺寸（${formatBytes(material.bytes)}）`
          : `原图 ${formatBytes(material.bytes)}`;
        return ok(
          `已登记为配图素材：${material.relativePath}（${compressNote}${sizeNote}）\n`
          + `配图引用：${material.ref}\n`
          + "把这个引用原样作为 PPT 脚本里 addImage 的 path；它也能被 file_search 按文件名找到。",
        );
      }
      default:
        return fail("unknown_tool", `没有这个云盘工具：${name}`);
    }
  } catch (cause) {
    if (cause instanceof CloudDriveError) {
      if (cause.code === CLOUD_DRIVE_ERROR_CODES.rateLimited) {
        return fail(cause.code, `${cause.message}\n\n云端限流：等一两分钟再试，或者先缩小范围（指定目录、减少层数）。不要连续重试。`, false);
      }
      return fail(cause.code, cause.message, cause.retryable);
    }
    // SaaS 客户端抛出的错误带着契约里的码（云端保留了上游状态分类），原样转给助手。
    const coded = cause as { code?: unknown; retryable?: unknown } | null;
    if (coded && typeof coded.code === "string" && typeof coded.retryable === "boolean") {
      if (coded.code === CLOUD_DRIVE_ERROR_CODES.rateLimited) {
        return fail(coded.code, `${cause instanceof Error ? cause.message : String(cause)}\n\n云端限流：等一两分钟再试，或者先缩小范围（指定目录、减少层数）。不要连续重试。`, false);
      }
      return fail(coded.code, cause instanceof Error ? cause.message : String(cause), coded.retryable);
    }
    return fail(CLOUD_DRIVE_ERROR_CODES.upstream, cause instanceof Error ? cause.message : String(cause), true);
  }
}
