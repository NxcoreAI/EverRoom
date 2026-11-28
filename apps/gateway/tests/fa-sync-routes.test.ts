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

/**
 * FA 云端同步的网关接口：状态、把登录态推进来、跑一轮。
 * 云端用一个真的 HTTP 假服务，形状照 SaaS 的 /api/v1/fa（列表分页、创建、修改、删除、在职目录）。
 */

interface CloudRow { [key: string]: unknown }

class FakeSaaS {
  readonly tables = new Map<string, Map<string, CloudRow>>();
  readonly directory: CloudRow[] = [];
  readonly seen: string[] = [];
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
  await app.register(faSyncRoutes(test.db, { service, session }));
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
});