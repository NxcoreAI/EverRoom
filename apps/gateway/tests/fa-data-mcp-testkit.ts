import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rooms } from "../src/infrastructure/database/schema.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { FaDataMcpHost } from "../src/modules/fa-data-mcp/host.js";
import type { FaMcpResult } from "../src/modules/fa-data-mcp/result.js";
import type { FaMcpCaller } from "../src/modules/fa-data-mcp/scope.js";
import type { FaRoomGateway } from "../src/modules/fa-data-mcp/shared.js";
import { createFaDataDb, FA_DATA_NOW, type FaDataDb } from "./fa-data-testkit.js";

/**
 * FA 数据 MCP 测试的公共准备：临时数据库、服务、假的房间网关和文件库。
 * 不是测试文件：文件名不以 .test 结尾。
 */

/** 本机的 MCP 客户端。 */
export const HTTP: FaMcpCaller = { kind: "http", sessionId: "mcp-http" };

/** “FA 项目”对话里的一次运行，绑着一个项目的房间。 */
export const projectCaller = (roomId: string): FaMcpCaller => ({
  kind: "run", sessionId: "session-project", runId: "run-project", roomId, pageLabel: "FA 项目", prompt: "把这个项目的待办标完成",
});

/** “FA 总助手”对话里的一次运行，不绑房间。 */
export const GENERAL: FaMcpCaller = {
  kind: "run", sessionId: "session-general", runId: "run-general", roomId: null, pageLabel: "FA 总助手", prompt: "今天有什么事",
};

/** 别的页面的对话，例如 Room 里的助手。 */
export const OTHER_CHAT: FaMcpCaller = {
  kind: "run", sessionId: "session-other", runId: "run-other", roomId: "room-other", pageLabel: "Agent", prompt: "随便聊聊",
};

export interface FakeFiles {
  readFile(fileId: string): Promise<Buffer>;
  importPdf(input: { path: string; roomId: string | null }): Promise<{ fileId: string }>;
}

export interface McpDb extends FaDataDb {
  readonly host: FaDataMcpHost;
  readonly inbox: FaInboxService;
  readonly exportsDir: string;
  /** 假的房间网关记下的调用。真的网关怎么写房间，在 fa-data-mcp-server 测试里对着真服务验。 */
  readonly roomCalls: {
    readonly upserted: Array<{ id: string; title: string }>;
    readonly saved: Array<{ id: string; title: string }>;
    readonly renamed: Array<{ roomId: string; title: string }>;
  };
  /** 假的文件库收到的登记请求。 */
  readonly imported: Array<{ path: string; roomId: string | null }>;
  readonly backups: { readonly previews: string[]; readonly runs: string[] };
  call: (name: string, args: Record<string, unknown>, caller?: FaMcpCaller) => Promise<FaMcpResult>;
  cleanup: () => void;
}

export interface McpDbOptions {
  /** 文件库。给 null 时登记文件和分发两个工具不登记。 */
  readonly files?: FakeFiles | null;
  /** 给 false 时备份导入的两个工具不登记。 */
  readonly backup?: boolean;
  /** 时钟。不给就是固定的一刻；要试“先后两次写入”时给一个能拨的。 */
  readonly now?: () => Date;
  /** 给 false 时没有待确认项的服务。 */
  readonly inbox?: boolean;
  /** 给 false 时会议服务的两个工具不登记。要试这两个工具时给一个会前简报服务。 */
  readonly meeting?: import("../src/modules/fa-meeting/service.js").FaMeetingService | false;
}

export { seedRoom } from "./fa-workbench-testkit.js";

export function createMcpDb(options: McpDbOptions = {}): McpDb {
  const test = createFaDataDb();
  // 本机数据归属：测试库预置了数据，账号锁要求数据有主人（产品里登录时认领、桌面端把账号交给网关）。
  claimDataFor(test.db, "user-test");
  setActiveAccount(test.db, "user-test");
  const root = mkdtempSync(join(tmpdir(), "fa-data-mcp-test-"));
  const exportsDir = join(root, "fa-exports");
  const roomCalls: McpDb["roomCalls"] = { upserted: [], saved: [], renamed: [] };
  const imported: Array<{ path: string; roomId: string | null }> = [];
  const backups: McpDb["backups"] = { previews: [], runs: [] };
  const inbox = new FaInboxService(test.db);
  const defaultFiles: FakeFiles = {
    readFile: async () => {
      throw new Error("没有原文件");
    },
    importPdf: async (input) => {
      imported.push(input);
      return { fileId: `file-${String(imported.length)}` };
    },
  };
  const files = options.files === null ? null : (options.files ?? defaultFiles);
  const roomGateway: FaRoomGateway = {
    upsertRoom: (input) => {
      roomCalls.upserted.push({ id: input.id, title: input.title });
      // 真的网关把房间写进知识库的 rooms 表。新建项目的规则要看这一行的类别，所以这里也写。
      test.db.insert(rooms).values({
        id: input.id, title: input.title, kind: input.kind ?? "项目", origin: "user", createdAt: new Date(), updatedAt: new Date(),
      }).onConflictDoUpdate({ target: rooms.id, set: { title: input.title, updatedAt: new Date() } }).run();
      return input;
    },
    saveRoom: (room) => {
      roomCalls.saved.push({ id: room.id, title: room.title });
    },
    renameRoom: (roomId, title) => {
      roomCalls.renamed.push({ roomId, title });
    },
  };
  const now = options.now ?? (() => FA_DATA_NOW);
  const host = new FaDataMcpHost({
    db: test.db,
    service: new FaDataService(test.db, now),
    now,
    rooms: roomGateway,
    ...(files ? { files } : {}),
    ...(files ? { exportsDir } : {}),
    ...(options.backup === false ? {} : {
      backup: {
        preview: async (path) => {
          backups.previews.push(path);
          return { path, fileName: "backup.sql", tables: [{ name: "fa_projects", rows: 3, importable: true }] };
        },
        run: async (path) => {
          backups.runs.push(path);
          return { path, counts: { projects: 3 }, skipped: [] };
        },
      },
    }),
    ...(options.inbox === false ? {} : { inbox }),
    ...(options.meeting === false ? {} : {
      meetingBrief: { meeting: () => (options.meeting === false ? null : options.meeting ?? null) },
    }),
  });
  return {
    ...test,
    host,
    inbox,
    exportsDir,
    roomCalls,
    imported,
    backups,
    call: (name, args, caller = HTTP) => host.callTool(name, args, caller),
    cleanup: () => {
      test.cleanup();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
