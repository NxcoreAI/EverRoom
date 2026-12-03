/**
 * 云盘工具：一份定义，两个入口。应用里的助手走 pi-tools 进程内直调；
 * 本机 MCP 客户端走 POST /v1/mcp/cloud-drive 的 JSON-RPC。
 *
 * 读写以项目挂载目录为界：读和写都只落在当前项目挂的目录里，
 * 换目录、取消挂载这些动作留给界面，助手不做。
 */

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
}

export interface CloudDriveToolResult {
  readonly ok: boolean;
  readonly text: string;
}

export const CLOUD_DRIVE_INSTRUCTIONS = [
  "这是谦恒资本（HKirin）的云盘服务：项目文件放在坚果云（经 AList 统一转接）。",
  "读和写都以当前项目挂载的云盘目录为准；项目还没挂目录时，先让用户在项目的云盘页选目录。",
  "写文件前先列一遍目录看现状，不要覆盖已有文件；要覆盖要和用户说清楚。",
  "云盘没连接或没挂载时，把返回的说明告诉用户，不要自己猜路径。",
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
    description: "读当前项目挂载目录里的一个文件，返回文本。只支持文本类文件。",
    inputSchema: {
      type: "object",
      properties: { fileName: { type: "string", description: "相对挂载目录的文件名，可带子目录" } },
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
];

export function cloudDriveToolByName(name: string): CloudDriveToolDefinition | null {
  return CLOUD_DRIVE_TOOLS.find((tool) => tool.name === name) ?? null;
}

function ok(text: string): CloudDriveToolResult {
  return { ok: true, text };
}

function fail(code: string, message: string): CloudDriveToolResult {
  return { ok: false, text: `[${code}] ${message}` };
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

/** 助手调用云盘工具的统一入口。两个入口（pi / HTTP JSON-RPC）都走这里。 */
export async function executeCloudDriveTool(
  service: import("./service.js").CloudDriveService,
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
        if (!fileName) return fail("invalid_args", "fileName 不能为空。");
        const reading = await service.readText(dealId!, fileName);
        // 长文档截断并说明：一次把上百万字塞进上下文没有意义，助手也知道后文没给。
        const LIMIT = 60_000;
        if (reading.text.length === 0) return ok("（文件里没有读到文字，可能是扫描件或空文件。）");
        if (reading.text.length > LIMIT) {
          return ok(`${reading.text.slice(0, LIMIT)}\n\n（内容太长，已截断；全文共 ${reading.text.length} 字。）`);
        }
        return ok(reading.text);
      }
      case "cloud_drive_write": {
        const fileName = stringArg(args, "fileName");
        const text = typeof args.text === "string" ? args.text : null;
        if (!fileName) return fail("invalid_args", "fileName 不能为空。");
        if (text === null) return fail("invalid_args", "text 要是文本。");
        const remotePath = await service.writeFile(dealId!, fileName, Buffer.from(text, "utf8"));
        return ok(`已写入云盘：${remotePath}`);
      }
      default:
        return fail("unknown_tool", `没有这个云盘工具：${name}`);
    }
  } catch (cause) {
    return fail("cloud_drive_error", cause instanceof Error ? cause.message : String(cause));
  }
}
