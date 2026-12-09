import { CLOUD_DRIVE_ERROR_CODES, CLOUD_DRIVE_READ_TEXT_LIMIT } from "../cloud-drive/contract.js";
import { CloudDriveError } from "../cloud-drive/service.js";
import { detectStatementTitleMismatch } from "../cloud-drive/tools.js";
import type { AgentAccessTool } from "./tools-read.js";
import type { AgentAccessState, AgentAccessStateStatus, ResolvedAgentConnection } from "./types.js";
import { roomInScope } from "./types.js";

/** 云盘服务在外部 Agent 访问层所需的窄接口，测试可直接替换假件。 */
export interface AgentAccessCloudDriveDeps {
  status(): Promise<{
    configured: boolean;
    baseUrl: string | null;
    reachable: boolean;
    username: string | null;
    error: string | null;
  }>;
  dealIdOfRoom(roomId: string): string | null;
  getMount(dealId: string): { dealId: string; drivePath: string; mountedAt: Date } | null;
  list(dirPath: string): Promise<Array<{ name: string; isDir: boolean; size: number; modified: string | null }>>;
  readText(dealId: string, fileName: string): Promise<{ relativePath: string; text: string }>;
  writeFile(dealId: string, fileName: string, buffer: Buffer): Promise<string>;
  listImages(
    dealId: string,
    options?: { maxDepth?: number },
  ): Promise<{
    root: string;
    scannedDirs: number;
    truncated: boolean;
    images: ReadonlyArray<{ relativePath: string; size: number }>;
  }>;
  registerImageAsMaterial(
    dealId: string,
    fileName: string,
  ): Promise<{
    ref: string;
    relativePath: string;
    bytes: number;
    sourceBytes: number;
    resized: boolean;
    width: number | null;
    height: number | null;
  }>;
}

function state<T>(status: AgentAccessStateStatus, data?: T, message?: string): AgentAccessState<T> {
  const result: AgentAccessState<T> = { status };
  if (data !== undefined) result.data = data;
  if (message !== undefined) result.message = message;
  return result;
}

function encodePathSegments(relativePath: string): string {
  return relativePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

/** 校验云盘相对路径：禁止空路径、`.`、`..` 或空字节。 */
export function normalizeRelativeCloudPath(raw: string): string | null {
  const normalized = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normalized || normalized.includes("\0")) return null;
  const segments = normalized.split("/");
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) return null;
  return segments.join("/");
}

function normalizeOptionalSubdir(raw: string | undefined): string | null | "invalid" {
  if (!raw || !raw.trim() || raw.trim() === "/") return null;
  const normalized = normalizeRelativeCloudPath(raw);
  return normalized === null ? "invalid" : normalized;
}

function mapCloudDriveError(error: unknown): AgentAccessState {
  const coded = error instanceof CloudDriveError
    ? { code: error.code, message: error.message }
    : (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string"
      ? {
          code: (error as { code: string }).code,
          message: error instanceof Error ? error.message : String(error),
        }
      : null);

  if (coded) {
    if (coded.code === CLOUD_DRIVE_ERROR_CODES.invalidPath || coded.code === CLOUD_DRIVE_ERROR_CODES.payloadTooLarge) {
      return state("invalid_input", { code: coded.code }, coded.message);
    }
    if (coded.code === CLOUD_DRIVE_ERROR_CODES.notFound) {
      return state("source_lost", { code: coded.code }, coded.message);
    }
    if (coded.code === CLOUD_DRIVE_ERROR_CODES.notMounted || coded.code === CLOUD_DRIVE_ERROR_CODES.notConfigured) {
      return state("empty", { code: coded.code }, coded.message);
    }
    if (coded.code === CLOUD_DRIVE_ERROR_CODES.rateLimited) {
      return state(
        "parse_failed",
        { code: coded.code, retryable: false },
        `${coded.message}（云端限流：请等 1–2 分钟或缩小目录深度后再试，勿连续重试）`,
      );
    }
    return state("parse_failed", { code: coded.code }, coded.message);
  }
  const message = error instanceof Error ? error.message : String(error);
  return state("parse_failed", undefined, message);
}

function resolveMountedRoom(
  cloudDrive: AgentAccessCloudDriveDeps,
  connection: ResolvedAgentConnection,
  roomId: string,
): { ok: true; dealId: string; mount: { dealId: string; drivePath: string; mountedAt: Date } } | { ok: false; error: AgentAccessState } {
  if (!roomInScope(connection.scopes, roomId)) {
    return { ok: false, error: state("no_permission", undefined, "Room 不在本连接授权范围内") };
  }
  const dealId = cloudDrive.dealIdOfRoom(roomId);
  if (!dealId) {
    return { ok: false, error: state("empty", { roomId }, "该 Room 未绑定项目，暂未挂载云盘目录") };
  }
  const mount = cloudDrive.getMount(dealId);
  if (!mount) {
    return { ok: false, error: state("empty", { roomId, dealId }, "该 Room 尚未挂载云盘目录，请先在应用内配置挂载") };
  }
  return { ok: true, dealId, mount };
}

export async function listCloudDir(
  cloudDrive: AgentAccessCloudDriveDeps | null | undefined,
  connection: ResolvedAgentConnection,
  args: { roomId?: string | undefined; path?: string | undefined },
): Promise<AgentAccessState> {
  if (!cloudDrive) {
    return state("parse_failed", undefined, "云盘服务不可用");
  }
  if (args.roomId) {
    const resolved = resolveMountedRoom(cloudDrive, connection, args.roomId);
    if (!resolved.ok) return resolved.error;
    const sub = normalizeOptionalSubdir(args.path);
    if (sub === "invalid") {
      return state("invalid_input", undefined, "相对路径不合法，不能包含 . 或 .. 段");
    }
    const base = resolved.mount.drivePath.replace(/\/+$/, "") || "/";
    const targetDir = sub ? `${base === "/" ? "" : base}/${sub}` : base;
    try {
      const entries = await cloudDrive.list(targetDir);
      const prefix = sub ? `${sub}/` : "";
      return entries.length === 0
        ? state("empty", { roomId: args.roomId, drivePath: targetDir, entries: [] }, "云盘目录为空")
        : state("ok", {
            roomId: args.roomId,
            mountPath: resolved.mount.drivePath,
            currentPath: targetDir,
            entries: entries.map((entry) => {
              const relPath = `${prefix}${entry.name}`;
              return {
                name: entry.name,
                isDir: entry.isDir,
                size: entry.size,
                modified: entry.modified,
                relativePath: relPath,
                ...(entry.isDir ? {} : { uri: `everroom://cloud-drive/${args.roomId}/${encodePathSegments(relPath)}` }),
              };
            }),
          });
    } catch (error) {
      return mapCloudDriveError(error);
    }
  }

  if (connection.scopes.roomIds !== "all") {
    return state("no_permission", undefined, "列全局云盘目录需要 roomIds=all；限定 Room 范围时请传 roomId");
  }
  const rawPath = (args.path ?? "/").trim() || "/";
  if (!rawPath.startsWith("/") || rawPath.includes("\0") || rawPath.split("/").some((segment) => segment === "..")) {
    return state("invalid_input", undefined, "全局云盘路径必须以 / 开头且不能包含 .. 段");
  }
  try {
    const entries = await cloudDrive.list(rawPath);
    return entries.length === 0
      ? state("empty", { currentPath: rawPath, entries: [] }, "云盘目录为空")
      : state("ok", { currentPath: rawPath, entries });
  } catch (error) {
    return mapCloudDriveError(error);
  }
}

export async function listCloudImages(
  cloudDrive: AgentAccessCloudDriveDeps | null | undefined,
  connection: ResolvedAgentConnection,
  args: { roomId?: string | undefined; maxDepth?: number | undefined },
): Promise<AgentAccessState> {
  if (!cloudDrive) {
    return state("parse_failed", undefined, "云盘服务不可用");
  }
  if (!args.roomId) {
    return state("invalid_input", undefined, "列出云盘图片（cloud_images）必须提供 roomId");
  }
  const resolved = resolveMountedRoom(cloudDrive, connection, args.roomId);
  if (!resolved.ok) return resolved.error;
  const maxDepth = typeof args.maxDepth === "number" && Number.isFinite(args.maxDepth)
    ? Math.min(Math.max(Math.trunc(args.maxDepth), 1), 5)
    : undefined;
  try {
    const scan = await cloudDrive.listImages(resolved.dealId, maxDepth === undefined ? {} : { maxDepth });
    if (scan.images.length === 0) {
      return state("empty", { roomId: args.roomId, root: scan.root, images: [], scannedDirs: scan.scannedDirs }, "未在挂载目录下发现图片");
    }
    const groups: Record<string, Array<{ relativePath: string; size: number; uri: string }>> = {};
    for (const image of scan.images) {
      const slash = image.relativePath.lastIndexOf("/");
      const dir = slash === -1 ? "（挂载目录根）" : image.relativePath.slice(0, slash);
      if (!groups[dir]) groups[dir] = [];
      groups[dir]!.push({
        relativePath: image.relativePath,
        size: image.size,
        uri: `everroom://cloud-drive/${args.roomId}/${encodePathSegments(image.relativePath)}`,
      });
    }
    return state("ok", {
      roomId: args.roomId,
      root: scan.root,
      scannedDirs: scan.scannedDirs,
      truncated: scan.truncated,
      total: scan.images.length,
      groups,
      note: "按目录名判断图片用途（如产品图、市场测算、竞品），选中后可用 everroom_cloud_to_material 转成 everroom-material:// 引用。",
    });
  } catch (error) {
    return mapCloudDriveError(error);
  }
}

export async function readCloudDriveFile(
  cloudDrive: AgentAccessCloudDriveDeps | null | undefined,
  connection: ResolvedAgentConnection,
  roomId: string,
  rawRelPath: string,
): Promise<AgentAccessState> {
  if (!cloudDrive) {
    return state("parse_failed", undefined, "云盘服务不可用");
  }
  const resolved = resolveMountedRoom(cloudDrive, connection, roomId);
  if (!resolved.ok) return resolved.error;
  const relativePath = normalizeRelativeCloudPath(rawRelPath);
  if (!relativePath) {
    return state("invalid_input", undefined, "云盘相对路径不合法，不能空或包含 . / ..");
  }
  try {
    const reading = await cloudDrive.readText(resolved.dealId, relativePath);
    const mismatchBanner = detectStatementTitleMismatch(reading.relativePath || relativePath, reading.text);
    const truncated = reading.text.length > CLOUD_DRIVE_READ_TEXT_LIMIT;
    const textBody = truncated ? reading.text.slice(0, CLOUD_DRIVE_READ_TEXT_LIMIT) : reading.text;
    return state("ok", {
      kind: "cloud_drive_file",
      roomId,
      relativePath: reading.relativePath,
      mountPath: resolved.mount.drivePath,
      warning: mismatchBanner ? mismatchBanner.trim() : null,
      text: `${mismatchBanner}${textBody}`,
      truncated,
      totalChars: reading.text.length,
      uri: `everroom://cloud-drive/${roomId}/${encodePathSegments(reading.relativePath)}`,
    });
  } catch (error) {
    return mapCloudDriveError(error);
  }
}

/** 云盘写入与配图工具（仅授予 write_cloud_drive 时暴露）。 */
export function createCloudDriveAccessTools(
  cloudDrive: AgentAccessCloudDriveDeps | null | undefined,
  connection: ResolvedAgentConnection,
): AgentAccessTool[] {
  const cloudWriteTool: AgentAccessTool = {
    name: "everroom_cloud_write",
    title: "写入云盘文件",
    description:
      "把文本内容写入指定 Room 挂载的云盘目录。fileName 为相对挂载目录路径（如「工作底稿/总结.md」）；同名文件会被覆盖，写前请先用 everroom_list(kind='cloud_dir') 检查现有文件。",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string", minLength: 1, maxLength: 128 },
        fileName: { type: "string", minLength: 1, maxLength: 500 },
        text: { type: "string", maxLength: 2_000_000 },
      },
      required: ["roomId", "fileName", "text"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    capabilities: ["write_cloud_drive"],
    execute: async (args) => {
      if (!cloudDrive) return state("parse_failed", undefined, "云盘服务不可用");
      const roomId = String(args.roomId ?? "").trim();
      const fileName = normalizeRelativeCloudPath(String(args.fileName ?? ""));
      const text = typeof args.text === "string" ? args.text : null;
      if (!roomId || !fileName || text === null) {
        return state("invalid_input", undefined, "需要有效的 roomId、相对路径 fileName 与文本 text");
      }
      const resolved = resolveMountedRoom(cloudDrive, connection, roomId);
      if (!resolved.ok) return resolved.error;
      try {
        const remotePath = await cloudDrive.writeFile(resolved.dealId, fileName, Buffer.from(text, "utf8"));
        return state("ok", {
          roomId,
          relativePath: fileName,
          remotePath,
          byteSize: Buffer.byteLength(text, "utf8"),
          uri: `everroom://cloud-drive/${roomId}/${encodePathSegments(fileName)}`,
        });
      } catch (error) {
        return mapCloudDriveError(error);
      }
    },
  };

  const cloudToMaterialTool: AgentAccessTool = {
    name: "everroom_cloud_to_material",
    title: "云盘图片转配图素材",
    description:
      "将 Room 挂载云盘目录内的一张图片登记到本地素材库，返回 everroom-material:// 引用（可直接用于 PPT 配图或资料检索）。fileName 传 everroom_list(kind='cloud_images') 给出的相对路径。",
    inputSchema: {
      type: "object",
      properties: {
        roomId: { type: "string", minLength: 1, maxLength: 128 },
        fileName: { type: "string", minLength: 1, maxLength: 500 },
      },
      required: ["roomId", "fileName"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    capabilities: ["write_cloud_drive"],
    execute: async (args) => {
      if (!cloudDrive) return state("parse_failed", undefined, "云盘服务不可用");
      const roomId = String(args.roomId ?? "").trim();
      const fileName = normalizeRelativeCloudPath(String(args.fileName ?? ""));
      if (!roomId || !fileName) {
        return state("invalid_input", undefined, "需要有效的 roomId 与图片相对路径 fileName");
      }
      const resolved = resolveMountedRoom(cloudDrive, connection, roomId);
      if (!resolved.ok) return resolved.error;
      try {
        const material = await cloudDrive.registerImageAsMaterial(resolved.dealId, fileName);
        return state("ok", {
          roomId,
          ref: material.ref,
          relativePath: material.relativePath,
          bytes: material.bytes,
          sourceBytes: material.sourceBytes,
          resized: material.resized,
          width: material.width,
          height: material.height,
        });
      } catch (error) {
        return mapCloudDriveError(error);
      }
    },
  };

  return [cloudWriteTool, cloudToMaterialTool];
}
