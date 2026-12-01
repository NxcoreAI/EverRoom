import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { faDataRoutes } from "../src/modules/fa-data/routes.js";
import { faSyncRoutes } from "../src/modules/fa-sync/routes.js";
import { FaCloudSession } from "../src/modules/fa-sync/session.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";
import { importProjectLogos, logoSupabasePath } from "../src/modules/fa-workbench/import-logos.js";
import { fileEntries } from "../src/infrastructure/database/schema.js";

/**
 * FA 云端同步的网关接口：状态、把登录态推进来、跑一轮。
 * 云端用一个真的 HTTP 假服务，形状照 SaaS 的 /api/v1/fa（列表分页、创建、修改、删除、在职目录）。
 */

interface CloudRow { [key: string]: unknown }

class FakeSaaS {
  readonly tables = new Map<string, Map<string, CloudRow>>();
  readonly directory: CloudRow[] = [];
  readonly seen: string[] = [];
  /** 项目文件的原件：按记录编号存。没放原件时，文件下载接口答 409。 */
  readonly files = new Map<string, { buffer: Buffer; mime: string }>();
  server: Server | null = null;
  baseUrl = "";

  private table(name: string): Map<string, CloudRow> {
    let rows = this.tables.get(name);
    if (!rows) { rows = new Map(); this.tables.set(name, rows) }
    return rows;
  }

  seed(resource: string, row: CloudRow): void {
    this.table(resource).set(String(row.id), row);
  }

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/^\/api\/v1\/fa/, "");
      let body = "";
      request.on("data", (chunk) => { body += chunk });
      request.on("end", () => {
        this.seen.push(`${request.method ?? "GET"} ${path}`);
        const send = (status: number, data: unknown): void => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify({ data }));
        };
        if (request.headers.authorization !== "Bearer test-token") return send(401, undefined);
        if (path === "/team/directory") return send(200, this.directory);
        if (path === "/team") return send(403, undefined);
        /* 项目文件的原件：/deal-documents/<编号>/file */
        const fileMatch = /^\/deal-documents\/([^/]+)\/file$/.exec(path);
        if (fileMatch && request.method === "GET") {
          const file = this.files.get(fileMatch[1]!);
          if (!file) { response.writeHead(409, { "content-type": "application/json" }); return response.end(JSON.stringify({ error: "FILE_NOT_BACKFILLED", message: "这份文件的原件还没补到云端" })); }
          response.writeHead(200, { "content-type": file.mime });
          return response.end(file.buffer);
        }
        /* 成员上传原件：POST /deal-documents/<编号>/file */
        const uploadMatch = /^\/deal-documents\/([^/]+)\/file$/.exec(path);
        if (uploadMatch && request.method === "POST") {
          /* 假服务只认这一种大小：请求在 end 时 body 已经读完了。 */
          this.files.set(uploadMatch[1]!, { buffer: Buffer.from(body), mime: "application/pdf" });
          /* 真实服务会把记录的 cloud_object_key 写上；下一次推送据此判断已有原件。 */
          const doc = this.table("deal_documents").get(uploadMatch[1]!);
          if (doc) this.table("deal_documents").set(uploadMatch[1]!, { ...doc, cloud_object_key: `fa-deal-files/test/${uploadMatch[1]!}` });
          return send(200, { uploadId: `fa-deal-files/test/${uploadMatch[1]!}` });
        }
        /* 单条记录：GET /<资源>/<编号> */
        const oneMatch = /^\/([a-z_]+)\/([^/]+)$/.exec(path);
        if (oneMatch && request.method === "GET") {
          const row = this.table(oneMatch[1]!).get(oneMatch[2]!);
          if (!row) { response.writeHead(404, { "content-type": "application/json" }); return response.end(JSON.stringify({ error: "NOT_FOUND" })); }
          return send(200, row);
        }
        const match = /^\/([a-z_]+)(?:\/([^/]+))?$/.exec(path);
        if (!match) return send(404, undefined);
        const resource = match[1]!;
        const id = match[2];
        const rows = this.table(resource);
        if (request.method === "GET" && !id) {
          const items = [...rows.values()];
          return send(200, { items, total: items.length, page: 1, pageSize: 2000 });
        }
        if (request.method === "POST") {
          const row = JSON.parse(body) as CloudRow;
          rows.set(String(row.id ?? `cloud-${String(rows.size + 1)}`), row);
          return send(201, row);
        }
        if (request.method === "PATCH" && id) {
          if (!rows.has(id)) return send(404, undefined);
          const row = { ...rows.get(id), ...JSON.parse(body) as CloudRow };
          rows.set(id, row);
          return send(200, row);
        }
        if (request.method === "DELETE" && id) {
          if (!rows.delete(id)) return send(404, undefined);
          return send(200, { id });
        }
        return send(405, undefined);
      });
    });
    await new Promise<void>((resolve) => { this.server!.listen(0, "127.0.0.1", resolve) });
    this.baseUrl = `http://127.0.0.1:${String((this.server.address() as AddressInfo).port)}/api/v1`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => { this.server?.close(() => { resolve() }) });
  }
}

let test: FaDataDb;
let importedFiles: Map<string, { name: string; bytes: Buffer; roomId: string | undefined }>;
let cloud: FakeSaaS;
const build = () => Fastify().withTypeProvider<TypeBoxTypeProvider>();
let app: ReturnType<typeof build>;

beforeAll(async () => {
  test = createFaDataDb();
  cloud = new FakeSaaS();
  await cloud.start();
  const service = new FaDataService(test.db, () => new Date("2026-11-27T03:00:00Z"));
  const session = new FaCloudSession();
  session.set({ baseUrl: cloud.baseUrl, accessToken: "test-token", userId: "remote-me" });
  app = build();
  /* 文件库用一个小的替身：记下导入的字节，按文件编号能查到，不用起真的文件服务。 */
  importedFiles = new Map();
  await app.register(faSyncRoutes(test.db, {
    service,
    session,
    files: () => ({
      catalogContentOf: async (fileId: string) => {
        const entry = importedFiles.get(fileId);
        return entry ? { buffer: entry.bytes, mime: "application/pdf", filename: entry.name } : null;
      },
      upload: async (input: { filename: string; buffer: Buffer }) => {
        /* 文件库按内容去重：同一份字节给同一个编号。 */
        const contentHash = createHash("sha256").update(input.buffer).digest("hex").slice(0, 12);
        const fileId = `file-${contentHash}`;
        if (!importedFiles.has(fileId)) importedFiles.set(fileId, { name: input.filename, bytes: input.buffer, roomId: undefined });
        return { fileId, contentHash, deduped: importedFiles.size > 0, versionUpdated: false, bytes: input.buffer.byteLength, originalName: input.filename };
      },
      importFile: async (input: { originalName: string; buffer: Buffer; roomId?: string; sourceKind: string; sourceKey: string }) => {
        /* 本地文件库的编号形状：file- 加 uuid（和真实的导入结果一样）。 */
        const fileEntryId = `file-00000000-0000-4000-8000-${String(importedFiles.size + 1).padStart(12, "0")}`;
        importedFiles.set(fileEntryId, { name: input.originalName, bytes: input.buffer, roomId: input.roomId });
        test.db.insert(fileEntries).values({
          id: fileEntryId, sourceKind: "migration", sourceKey: input.sourceKey, originalName: input.originalName,
          extension: ".pdf", state: "ready",
        }).run();
        return { fileEntryId, fileVersionId: `version-${fileEntryId}`, jobId: `job-${fileEntryId}`, contentHash: "hash", blobDeduped: false, versionDeduped: false };
      },
    }) as never,
  }));
  await app.register(faDataRoutes(test.db, { service }));
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await cloud.stop();
  test.cleanup();
});

describe("FA 云端同步接口", () => {
  it("登录态推进来以后状态显示已连上；跑一轮：先推后拉，离职的人不在", async () => {
    const before = await app.inject({ method: "GET", url: "/v1/fa-sync/status" });
    expect((before.json() as { connected: boolean }).connected).toBe(true);

    // 本地有一条试用期建的项目；云端有另一个项目和一个离职同事。
    createProject(test, "room-route", "试用的项目");
    cloud.seed("deals", { id: "cloud-deal", short_name: "云端的项目", status: "Leads" });
    cloud.seed("profiles", { id: "remote-me", user_id: "remote-me", chinese_name: "我" });
    cloud.seed("profiles", { id: "remote-gone", user_id: "remote-gone", chinese_name: "离职的同事" });
    cloud.directory.push({ userId: "remote-me", chineseName: "我", englishName: null, title: null, joinedAt: null });

    const run = await app.inject({ method: "POST", url: "/v1/fa-sync/run", payload: {} });
    expect(run.statusCode).toBe(200);
    const result = (run.json() as { data: { pushed: number; failed: number; pulled: number } }).data;
    expect(result.failed).toBe(0);
    // 本地那条先推上去了。
    expect(cloud.seen.some((call) => call === "POST /deals")).toBe(true);
    expect([...cloud.tables.get("deals")!.keys()]).toContain("cloud-deal");

    // 云端那条拉下来了；离职同事的档案行留着（标记不在职），名字还查得到。
    expect(test.connection.prepare("select 1 from fa_projects where id = 'cloud-deal'").get()).toBeDefined();
    expect(test.connection.prepare("select in_directory from fa_profiles where id = 'remote-gone'").get()).toEqual({ in_directory: 0 });
    expect(test.connection.prepare("select chinese_name from fa_profiles where id = 'remote-gone'").get()).toEqual({ chinese_name: "离职的同事" });
    expect(test.connection.prepare("select in_directory from fa_profiles where id = 'remote-me'").get()).toEqual({ in_directory: 1 });
    // 当前用户指到了云端那一行。
    const self = (test.connection.prepare("select value from gateway_metadata where key = 'fa_local_actor'").get() as { value: string }).value;
    expect(self).toBe("remote-me");

    const after = await app.inject({ method: "GET", url: "/v1/fa-sync/status" });
    const status = after.json() as { pending: number; lastFullSyncAt: string | null };
    expect(status.pending).toBe(0);
    expect(status.lastFullSyncAt).not.toBeNull();
  });

  it("把本地原件推到云端：云端存一份，已有原件的直接跳过", async () => {
    const deal = createProject(test, "room-publish", "要推到云端的项目");
    const dealId = String(deal.id);
    const documentId = "33333333-3333-4333-8333-333333333333";
    test.service.create("deal_documents", { id: documentId, deal_id: dealId, file_name: "推送BP.pdf", file_url: "deal-y/bp/9.pdf" } as never, { source: "rule" });
    cloud.seed("deal_documents", { id: documentId, file_name: "推送BP.pdf", file_url: "deal-y/bp/9.pdf", cloud_object_key: null });

    /* 先在本地导一份原件（复用旧系统导入接口）。 */
    const imported = await app.inject({
      method: "POST",
      url: `/v1/fa-sync/documents/${documentId}/legacy-import`,
      payload: Buffer.from("%PDF-1.7 publish me"),
      headers: { "content-type": "application/pdf", "x-fa-deal-id": dealId, "x-fa-file-name": encodeURIComponent("推送BP.pdf") },
    });
    const fileId = (imported.json() as { data: { fileId: string } }).data.fileId;

    const published = await app.inject({ method: "POST", url: `/v1/fa-sync/documents/${documentId}/publish`, payload: {} });
    expect(published.statusCode).toBe(200);
    expect((published.json() as { data: { published: boolean } }).data.published).toBe(true);
    expect(cloud.files.get(documentId)?.buffer.toString()).toBe("%PDF-1.7 publish me");
    /* 本地那条没动：它还指向本地副本，云端那份是本机推上去的同一个编号。 */
    expect(test.service.get("deal_documents", documentId).local_file_id).toBe(fileId);

    /* 再推一次：云端已有原件，跳过。 */
    const again = await app.inject({ method: "POST", url: `/v1/fa-sync/documents/${documentId}/publish`, payload: {} });
    expect((again.json() as { data: { published: boolean } }).data.published).toBe(false);
  });

  it("旧系统原件按记录导进本地文件库：只写本地列，不进云端推送队列", async () => {
    const deal = createProject(test, "room-legacy", "旧系统迁来的项目");
    const documentId = "22222222-2222-4222-8222-222222222222";
    const dealId = String(deal.id);
    test.service.create("deal_documents", { id: documentId, deal_id: dealId, file_name: "旧BP.pdf", file_url: `deal-x/bp/123.pdf` } as never, { source: "rule" });
    const before = (test.connection.prepare("select count(*) as n from fa_sync_outbox").get() as { n: number }).n;

    const response = await app.inject({
      method: "POST",
      url: `/v1/fa-sync/documents/${documentId}/legacy-import`,
      payload: Buffer.from("%PDF-1.7 legacy"),
      headers: { "content-type": "application/pdf", "x-fa-deal-id": dealId, "x-fa-file-name": encodeURIComponent("旧BP.pdf") },
    });
    expect(response.statusCode).toBe(200);
    const body = (response.json() as { data: { fileId: string; existing: boolean } }).data;
    expect(body.existing).toBe(false);
    expect(importedFiles.get(body.fileId)).toMatchObject({ name: "旧BP.pdf", roomId: "room-legacy" });

    const row = test.service.get("deal_documents", documentId);
    expect(row.local_file_id).toBe(body.fileId);
    /* 云端记着的路径不动。 */
    expect(row.file_url).toBe("deal-x/bp/123.pdf");
    /* 不进推送队列：这条导入不是一次要推到云端的修改。 */
    expect((test.connection.prepare("select count(*) as n from fa_sync_outbox").get() as { n: number }).n).toBe(before);

    /* 再导一次：直接返回已有结果。 */
    const again = await app.inject({
      method: "POST",
      url: `/v1/fa-sync/documents/${documentId}/legacy-import`,
      payload: Buffer.from("%PDF-1.7 legacy"),
      headers: { "content-type": "application/pdf", "x-fa-deal-id": dealId, "x-fa-file-name": encodeURIComponent("旧BP.pdf") },
    });
    expect((again.json() as { data: { existing: boolean } }).data.existing).toBe(true);
  });

  it("项目文件的原件从云端取回本地：没补原件的如实报，补了的存进本地文件库并改记录地址", async () => {
    const deal = createProject(test, "room-file", "带文件的项目");
    const documentId = "11111111-1111-4111-8111-111111111111";
    test.service.create("deal_documents", { id: documentId, deal_id: deal.id, file_name: "BP.pdf", file_url: "deal-file/bp/1.pdf" } as never, { source: "rule" });
    /* 云端也有这条记录，但原件没补。 */
    cloud.seed("deal_documents", { id: documentId, file_name: "BP.pdf", file_url: "deal-file/bp/1.pdf" });

    const missing = await app.inject({ method: "POST", url: `/v1/fa-sync/documents/${documentId}/materialize`, payload: { roomId: "room-file" } });
    expect(missing.statusCode).toBe(409);
    expect((missing.json() as { message: string }).message).toContain("还没补到云端");

    cloud.files.set(documentId, { buffer: Buffer.from("%PDF-1.7"), mime: "application/pdf" });

    const done = await app.inject({ method: "POST", url: `/v1/fa-sync/documents/${documentId}/materialize`, payload: { roomId: "room-file" } });
    expect(done.statusCode).toBe(200);
    const body = (done.json() as { data: { fileId: string; cached: boolean } }).data;
    expect(body.cached).toBe(false);
    expect(importedFiles.get(body.fileId)).toMatchObject({ name: "BP.pdf", roomId: "room-file" });
    const row = test.service.get("deal_documents", documentId);
    expect(row.local_file_id).toBe(body.fileId);
    /* 原始记录里的 file_url 不动：那是云端的数据，改了会被下一轮拉取冲掉。 */
    expect(row.file_url).toBe("deal-file/bp/1.pdf");

    /* 再取一次：地址已经是本地文件库的条目，直接返回，不再读记录、不再下载。 */
    cloud.seen.length = 0;
    const again = await app.inject({ method: "POST", url: `/v1/fa-sync/documents/${documentId}/materialize`, payload: { roomId: "room-file" } });
    expect((again.json() as { data: { cached: boolean } }).data.cached).toBe(true);
    expect(cloud.seen.some((call) => call.startsWith("GET /deal-documents"))).toBe(false);
  });
});

describe("旧系统的项目头像补到本地", () => {
  it("完整地址和相对路径归成桶里的同一个路径；别的站点和本地条目原样保留", () => {
    expect(logoSupabasePath("https://x.supabase.co/storage/v1/object/public/deal-files/logos/a/1.png")).toBe("logos/a/1.png");
    expect(logoSupabasePath("https://x.supabase.co/storage/v1/object/sign/deal-files/logos/a/1.png?token=1")).toBe("logos/a/1.png");
    expect(logoSupabasePath("logos/b/2.jpg")).toBe("logos/b/2.jpg");
    expect(logoSupabasePath("https://cdn.example.com/a.png")).toBeNull();
    expect(logoSupabasePath("")).toBeNull();
    expect(logoSupabasePath(null)).toBeNull();
  });

  it("没有下载程序时只报出要补多少；有下载程序时按路径去重下载、存进文件库、改项目行", async () => {
    /* 三个项目：两个指向桶里同一份头像，一个用别的站点的完整地址。再各放一个旧路径的项目。 */
    const shared = createProject(test, "room-logo-a", "星识科技", {
      logo_url: "https://x.supabase.co/storage/v1/object/public/deal-files/logos/shared/1.png",
    });
    const second = createProject(test, "room-logo-b", "星识科技二", {
      logo_url: "https://x.supabase.co/storage/v1/object/public/deal-files/logos/shared/1.png",
    });
    createProject(test, "room-logo-c", "思博威视", { logo_url: "logos/sibo/2.png" });
    createProject(test, "room-logo-d", "别的站点", { logo_url: "https://cdn.example.com/logo.png" });

    const files = {
      upload: async (input: { filename: string; buffer: Buffer }) => {
        /* 文件库按内容去重：同一份字节给同一个编号。 */
        const fileId = `file-${createHash("sha256").update(input.buffer).digest("hex").slice(0, 12)}`;
        if (!importedFiles.has(fileId)) importedFiles.set(fileId, { name: input.filename, bytes: input.buffer, roomId: undefined });
        return { fileId };
      },
    };

    /* 只整理路径：知道有几个要补，不改任何行。 */
    const preview = await importProjectLogos(test.db, files, null);
    expect(preview.items.find((item) => item.roomId === "room-logo-a")?.source).toBe("logos/shared/1.png");
    expect(preview.items.find((item) => item.roomId === "room-logo-d")?.done).toBe("skipped");
    expect(test.service.get("deals", String(shared.id)).logo_url).toContain("logos/shared/1.png");

    /* 下载程序按路径给字节：shared 有，sibo 没有。 */
    const requested: string[] = [];
    const downloader = {
      fetch: async (path: string) => {
        requested.push(path);
        return path === "logos/shared/1.png" ? Buffer.from("png-bytes") : null;
      },
    };
    {
      const done = await importProjectLogos(test.db, files, downloader);
      const byRoom = new Map(done.items.map((item) => [item.roomId, item]));
      expect(byRoom.get("room-logo-a")?.done).toBe("imported");
      expect(byRoom.get("room-logo-b")?.done).toBe("imported");
      expect(byRoom.get("room-logo-c")?.done).toBe("missing");
      expect(byRoom.get("room-logo-d")?.done).toBe("skipped");
      /* 同一份头像只下一份、只存一份：两个项目用的是同一个本地文件编号。 */
      const a = String(test.service.get("deals", String(shared.id)).logo_url);
      const b = String(test.service.get("deals", String(second.id)).logo_url);
      expect(a).toMatch(/^file-/);
      expect(b).toBe(a);
      /* 同一份头像只下一次。 */
      expect(requested.filter((path) => path === "logos/shared/1.png")).toHaveLength(1);
    }
  });
});
