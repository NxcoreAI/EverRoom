import { describe, expect, it } from "vitest";
import type { GatewayDatabase } from "../src/infrastructure/database/client.js";
import type { FaDataService } from "../src/modules/fa-data/service.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { matchProject, MATCH_TIERS } from "../src/modules/fa-data/project-match.js";

/**
 * 批量匹配的算法口径。不建库：用一个只认资源名的假服务喂固定的表。
 * 真服务上的读写链路由 fa-data-mcp 的测试覆盖。
 */

interface Tables {
  investment_firms: FaRow[];
  investor_contacts: FaRow[];
  deal_tracklog: FaRow[];
  investment_events: FaRow[];
  investment_event_rounds: FaRow[];
}

function fakeDeps(tables: Partial<Tables>): { db: GatewayDatabase; service: FaDataService } {
  const all: Tables = {
    investment_firms: [], investor_contacts: [], deal_tracklog: [], investment_events: [], investment_event_rounds: [],
    ...tables,
  };
  const service = {
    list(name: string, raw: Record<string, unknown>) {
      const rows = (all as unknown as Record<string, FaRow[]>)[name] ?? [];
      const filters = Object.entries(raw).filter(([key]) => !["page", "pageSize", "q", "sort", "order"].includes(key));
      const items = rows.filter((row) => filters.every(([key, value]) => row[key] === value));
      return { items, total: items.length, page: 1, pageSize: 2000 };
    },
  } as unknown as FaDataService;
  return { db: {} as GatewayDatabase, service };
}

const deal = (extra: FaRow = {}): FaRow => ({
  id: "deal-1",
  room_id: "room-1",
  short_name: "测试项目",
  funding_round: "A轮",
  track: ["人工智能"],
  ...extra,
});

const firm = (id: string, name: string, extra: FaRow = {}): FaRow => ({
  id, org_name: name, preferred_tracks: [], investment_stages: [], ...extra,
});

describe("项目对投资人的批量匹配：算法", () => {
  it("投过可比公司的机构拿满赛道分，排在前面", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "认知资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }), firm("f2", "陌生资本")],
      investor_contacts: [{ id: "c1", firm_id: "f1", name: "张三", preferred_tracks: [], investment_stages: [] }],
      investment_events: [{ id: "e1", short_name: "可比公司甲", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal(), { comparables: ["可比公司甲"] });
    const top = result.candidates[0]!;
    expect(top.firmName).toBe("认知资本");
    expect(top.breakdown.some((b) => b.factor === "赛道认知" && b.points === 15)).toBe(true);
    expect(top.tier).toBe("recommend");
    expect(top.score).toBeGreaterThanOrEqual(MATCH_TIERS.recommend);
    // 什么资料都没有的机构进待核，并写明缺什么。
    const blind = result.candidates.find((c) => c.firmName === "陌生资本")!;
    expect(blind.tier).toBe("review");
    expect(blind.gaps).toContain("没有联系人");
  });

  it("没给可比公司时，按项目赛道从投资记录里自动找同赛道公司", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "同赛道资本")],
      investment_events: [{ id: "e1", short_name: "另一家 AI 公司", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal());
    expect(result.comparableSource).toBe("portfolio");
    expect(result.candidates[0]!.breakdown.some((b) => b.factor === "赛道认知")).toBe(true);
  });

  it("有对接记录的一律进已对接档，即使分数低", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "接触过的资本")],
      deal_tracklog: [{ id: "t1", deal_id: "deal-1", firm_id: "f1", follow_status: "已推荐", investor_feedback: "" }],
    });
    const result = matchProject(deps, deal());
    expect(result.candidates[0]!.tier).toBe("engaged");
    expect(result.counts.engaged).toBe(1);
  });

  it("Pass 且反馈没有重启信号的机构出局；反馈里写了「可以再看」的留在名单里", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "明确拒过的资本"), firm("f2", "留了口的资本")],
      deal_tracklog: [
        { id: "t1", deal_id: "deal-1", firm_id: "f1", follow_status: "Pass", investor_feedback: "赛道不看" },
        { id: "t2", deal_id: "deal-1", firm_id: "f2", follow_status: "Hold", investor_feedback: "等数据出来可以再看" },
      ],
    });
    const result = matchProject(deps, deal());
    const passed = result.candidates.find((c) => c.firmName === "明确拒过的资本")!;
    expect(passed.tier).toBe("excluded");
    expect(passed.reasons[0]).toContain("已 Pass");
    expect(result.candidates.find((c) => c.firmName === "留了口的资本")!.tier).toBe("engaged");
  });

  it("库里记着投过本项目这场融资的机构，判为已是股东", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "老股东资本")],
      investment_events: [{ id: "e1", short_name: "测试项目", deal_id: "deal-1", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal());
    expect(result.candidates[0]!.tier).toBe("excluded");
    expect(result.candidates[0]!.reasons[0]).toContain("股东");
  });

  it("改权重和推荐线会影响分档，依据文字跟着变", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "有人认识的资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] })],
      investor_contacts: [{ id: "c1", firm_id: "f1", name: "李四", preferred_tracks: [], investment_stages: [] }],
    });
    const weights = {
      track: { comparableEach: 15, comparableMax: 30, trackEach: 20, trackMax: 30 },
      stage: { fit: 25, partial: 12 },
      access: { each: 10, max: 20 },
      status: { active: 15, following: 10, untouched: 5 },
      completeness: { max: 10 },
    };
    const strict = matchProject(deps, deal(), { settings: { weights, recommendLine: 95 } });
    expect(strict.candidates[0]!.tier).toBe("review");
    const loose = matchProject(deps, deal(), { settings: { weights, recommendLine: 40 } });
    expect(loose.candidates[0]!.tier).toBe("recommend");
  });

  it("项目没写轮次时不加阶段分，并在备注里说明", () => {
    const deps = fakeDeps({ investment_firms: [firm("f1", "某资本", { preferred_tracks: ["人工智能"] })] });
    const result = matchProject(deps, deal({ funding_round: null }));
    expect(result.candidates[0]!.breakdown.some((b) => b.factor === "阶段吻合")).toBe(false);
    expect(result.notes.some((note) => note.includes("轮次"))).toBe(true);
  });
});