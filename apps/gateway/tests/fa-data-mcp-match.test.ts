import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createProject } from "./fa-data-testkit.js";
import { createMcpDb, GENERAL, projectCaller, type McpDb } from "./fa-data-mcp-testkit.js";

/**
 * 项目对投资人的批量匹配工具：一次调用出名单，三档分好，带缓存和权重覆盖。
 * 机构、投资人、投资记录都从镜像表读，不依赖机构房间。
 */

let test: McpDb;

beforeAll(() => {
  test = createMcpDb();
});

afterAll(() => {
  test.cleanup();
});

const ROUND = "A轮";
const TRACK = "人工智能";

function seedInvestorLibrary(): void {
  test.service.create("investment_firms", { org_name: "认知资本", preferred_tracks: [TRACK], investment_stages: ["成长期"] });
  test.service.create("investment_firms", { org_name: "陌生资本" });
  test.service.create("investment_firms", { org_name: "已拒过的资本", preferred_tracks: [TRACK] });
  const cognition = test.service.list("investment_firms", { q: "认知资本" }).items[0]!;
  test.service.create("investor_contacts", { firm_id: cognition.id, name: "张三", title: "合伙人", preferred_tracks: [TRACK] });
  const event = test.service.create("investment_events", { short_name: "可比公司甲", primary_track: TRACK });
  test.service.create("investment_event_rounds", { event_id: event.id, firm_ids: [cognition.id] });
}

describe("FA 数据 MCP：投资人批量匹配", () => {
  it("项目对话里一次调用出完整名单，按档给依据，附联系人", async () => {
    const project = createProject(test, "room-match-1", "测试匹配项目", { funding_round: ROUND, track: [TRACK] });
    seedInvestorLibrary();
    test.service.create("deal_tracklog", { deal_id: project.id, firm_id: test.service.list("investment_firms", { q: "已拒过的资本" }).items[0]!.id, follow_status: "Pass", investor_feedback: "赛道不看" });

    const result = await test.call("fa_investor_match", { comparables: ["可比公司甲"] }, projectCaller("room-match-1"));
    expect(result.status).toBe("ok");
    const text = result.text ?? "";
    expect(text).toContain("测试匹配项目");
    expect(text).toContain("认知资本");
    expect(text).toContain("出局");

    const data = result.data as {
      counts: { recommend: number; excluded: number; total: number };
      candidates: Array<{ firmName: string; tier: string; breakdown: Array<{ factor: string }>; contacts: Array<{ name: string; why: string }> }>;
      comparable_source: string;
    };
    expect(data.comparable_source).toBe("input");
    expect(data.counts.total).toBeGreaterThanOrEqual(3);
    expect(data.counts.excluded).toBeGreaterThanOrEqual(1);
    const cognition = data.candidates.find((c) => c.firmName === "认知资本")!;
    expect(cognition.breakdown.some((b) => b.factor === "赛道")).toBe(true);
    expect(cognition.contacts[0]).toMatchObject({ name: "张三" });
    expect(cognition.contacts[0]!.why).toContain(TRACK);
    // 不给档位时不逐个列出局者，但出局汇总里要说清原因。
    expect(data.candidates.some((c) => c.firmName === "已拒过的资本")).toBe(false);
    expect(text).toContain("已 Pass 且无重启信号");

    const passed = await test.call("fa_investor_match", { comparables: ["可比公司甲"], tier: "excluded" }, projectCaller("room-match-1"));
    const passedData = passed.data as { candidates: Array<{ firmName: string; tier: string }>; excluded_summary: Array<{ reason: string; count: number }> };
    expect(passedData.candidates.find((c) => c.firmName === "已拒过的资本")!.tier).toBe("excluded");
    expect(passedData.excluded_summary.length).toBeGreaterThan(0);
  });

  it("资料没变时给缓存；refresh=true 后重算", async () => {
    const first = await test.call("fa_investor_match", { comparables: ["可比公司甲"] }, projectCaller("room-match-1"));
    const second = await test.call("fa_investor_match", { comparables: ["可比公司甲"] }, projectCaller("room-match-1"));
    const at = (value: unknown): string => (value as { generated_at: string }).generated_at;
    expect(at(second.data)).toBe(at(first.data));
    const refreshed = await test.call("fa_investor_match", { comparables: ["可比公司甲"], refresh: true }, projectCaller("room-match-1"));
    expect(refreshed.status).toBe("ok");
  });

  it("可以只看某一档，超出条数时给提示", async () => {
    const result = await test.call("fa_investor_match", { comparables: ["可比公司甲"], tier: "excluded", limit: 1 }, projectCaller("room-match-1"));
    const data = result.data as { candidates: Array<{ tier: string }> };
    expect(data.candidates.every((c) => c.tier === "excluded")).toBe(true);
    expect(data.candidates.length).toBe(1);
  });

  it("改推荐线会改变分档，并把权重写进回复", async () => {
    const strict = await test.call("fa_investor_match", { comparables: ["可比公司甲"], weights: { recommend_line: 99 } }, projectCaller("room-match-1"));
    expect(strict.text).toContain("推荐线 99 分");
    const data = strict.data as { candidates: Array<{ firmName: string; tier: string }> };
    expect(data.candidates.find((c) => c.firmName === "认知资本")!.tier).toBe("review");
  });

  it("首页里调用必须给 deal_id；给了也要和项目对话里一样的名字", async () => {
    const project = test.service.list("deals", { q: "测试匹配项目" }).items[0]!;
    const missing = await test.call("fa_investor_match", {}, GENERAL);
    expect(missing.status).toBe("invalid_input");
    const given = await test.call("fa_investor_match", { deal_id: project.id }, GENERAL);
    expect(given.status).toBe("ok");
    expect(given.text).toContain("测试匹配项目");
  });
});