import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { faWorkbenchRoutes } from "../src/modules/fa-workbench/routes.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";

/**
 * 项目对投资人匹配的界面接口：一个项目一次返回三档名单。
 * 计算口径在 fa-data/project-match 的单测里覆盖，这里只看接口的形状和边界。
 */

let test: FaDataDb;
let app: { inject: ReturnType<typeof Fastify>["inject"]; close: () => Promise<void> };

beforeAll(async () => {
  test = createFaDataDb();
  createProject(test, "room-match", "匹配测试项目", { funding_round: "A轮", track: ["人工智能"] });
  const cognition = test.service.create("investment_firms", { org_name: "认知资本", preferred_tracks: ["人工智能"], investment_stages: ["成长期"] });
  test.service.create("investment_firms", { org_name: "普通资本" });
  const event = test.service.create("investment_events", { short_name: "可比公司甲", primary_track: "人工智能" });
  test.service.create("investment_event_rounds", { event_id: event.id, firm_ids: [cognition.id] });
  test.service.create("investor_contacts", { firm_id: cognition.id, name: "张三", title: "合伙人", preferred_tracks: ["人工智能"] });

  const instance = Fastify().withTypeProvider<TypeBoxTypeProvider>();
  await instance.register(faWorkbenchRoutes(test.db, { match: { service: test.service } }));
  await instance.ready();
  app = { inject: instance.inject.bind(instance), close: () => instance.close() };
});

afterAll(async () => {
  await app.close();
  test.cleanup();
});

describe("FA 工作台：项目对投资人匹配接口", () => {
  it("按项目的房间编号返回三档名单和分数依据", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/fa-workbench/projects/room-match/match" });
    expect(response.statusCode).toBe(200);
    const { match } = response.json() as {
      match: {
        project: { title: string; round: string };
        counts: { recommend: number; review: number; excluded: number; total: number };
        candidates: Array<{
          firmName: string; score: number; tier: string;
          breakdown: Array<{ factor: string; basis: string }>;
          contacts: Array<{ name: string }>;
        }>;
      } | null;
    };
    expect(match).not.toBeNull();
    expect(match!.project).toMatchObject({ title: "匹配测试项目", round: "A轮" });
    expect(match!.counts.total).toBeGreaterThanOrEqual(2);
    const cognition = match!.candidates.find((candidate) => candidate.firmName === "认知资本")!;
    expect(cognition.score).toBeGreaterThan(0);
    expect(cognition.breakdown.some((item) => item.factor === "赛道")).toBe(true);
    expect(cognition.contacts[0]).toMatchObject({ name: "张三" });
    // 名单按分数降序排，推荐档在前。
    expect(match!.candidates[0]!.tier).toBe("recommend");
  });

  it("名单一次最多带 150 家：推荐档全给，待核补足，出局档只给汇总", async () => {
    createProject(test, "room-big", "大名单项目", { funding_round: "A轮", track: ["人工智能"] });
    // 再补 200 家：每家都有投资记录，分数过线；分数各不相同，保证推荐档和待核档都有。
    for (let i = 0; i < 200; i += 1) {
      const added = test.service.create("investment_firms", { org_name: `批量资本${String(i).padStart(3, "0")}`, preferred_tracks: ["人工智能"], investment_stages: ["成长期"] });
      const event = test.service.create("investment_events", { short_name: `批量公司${String(i)}`, primary_track: "人工智能" });
      test.service.create("investment_event_rounds", { event_id: event.id, firm_ids: [added.id] });
    }
    const response = await app.inject({ method: "GET", url: "/v1/fa-workbench/projects/room-big/match" });
    expect(response.statusCode).toBe(200);
    const { match } = response.json() as {
      match: {
        counts: { recommend: number; review: number; excluded: number };
        excludedSummary: Array<{ reason: string; count: number }>;
        candidates: Array<{ tier: string }>;
      } | null;
    };
    expect(match).not.toBeNull();
    expect(match!.candidates.length).toBe(150);
    // 推荐在前、待核在后，取前 150。
    expect(match!.candidates.filter((candidate) => candidate.tier === "recommend").length).toBe(Math.min(150, match!.counts.recommend));
    expect(match!.candidates.filter((candidate) => candidate.tier === "review").length).toBe(150 - Math.min(150, match!.counts.recommend));
    // 出局档不在名单里逐家列出，只给汇总。
    expect(match!.candidates.some((candidate) => candidate.tier === "excluded")).toBe(false);
  });

  it("项目没有新表那一行时给 null，不报错", async () => {
    const response = await app.inject({ method: "GET", url: "/v1/fa-workbench/projects/room-missing/match" });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { match: unknown }).match).toBeNull();
  });
});