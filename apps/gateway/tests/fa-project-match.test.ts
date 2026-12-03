import { describe, expect, it } from "vitest";
import type { GatewayDatabase } from "../src/infrastructure/database/client.js";
import type { FaDataService } from "../src/modules/fa-data/service.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { DEFAULT_MATCH_SETTINGS, matchProject } from "../src/modules/fa-data/project-match.js";

/**
 * 批量匹配的算法口径（2026-12-03 用户定稿）。不建库：用一个只认资源名的假服务喂固定的表。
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
  id, org_name: name, preferred_tracks: [], investment_stages: [], org_description: "", latest_meeting_notes: "", ic_mechanism: "", ...extra,
});

describe("项目对投资人的批量匹配：定稿口径", () => {
  it("投过同赛道公司的机构拿满赛道分；只命中偏好赛道的按稀有度打折", () => {
    // 10 家机构里 6 家勾了「人工智能」（60%），稀有度系数 0.2。
    const many = Array.from({ length: 5 }, (_, i) => firm(`n${String(i)}`, `填充资本${String(i)}`, { preferred_tracks: ["人工智能"] }));
    const deps = fakeDeps({
      investment_firms: [
        firm("f1", "认知资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }),
        firm("f2", "同赛道资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }),
        ...many,
      ],
      investment_events: [{ id: "e1", short_name: "可比公司甲", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal(), { comparables: ["可比公司甲"] });
    const cognition = result.candidates.find((c) => c.firmName === "认知资本")!;
    expect(cognition.breakdown.find((b) => b.factor === "赛道")?.points).toBe(40);
    const sameTrack = result.candidates.find((c) => c.firmName === "同赛道资本")!;
    expect(sameTrack.breakdown.find((b) => b.factor === "赛道")?.points).toBe(Math.round(40 * 0.2));
  });

  it("历史对接按推进深度给分，不按“已推荐就高分”", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "深推进资本"), firm("f2", "只进名单资本"), firm("f3", "没接触资本")],
      deal_tracklog: [
        { id: "t1", deal_id: "deal-1", firm_id: "f1", follow_status: "持续跟进中", investor_feedback: "" },
        { id: "t2", deal_id: "deal-1", firm_id: "f2", follow_status: "待推荐", investor_feedback: "" },
      ],
    });
    const result = matchProject(deps, deal());
    const points = (name: string) => result.candidates.find((c) => c.firmName === name)!.breakdown.find((b) => b.factor === "历史对接")!.points;
    expect(points("深推进资本")).toBe(20);
    expect(points("只进名单资本")).toBe(8);
    expect(points("没接触资本")).toBe(5);
  });

  it("阶段按错配方向：向下兼容跨两档给部分分，跨三档 0 分，都不出局", () => {
    const deps = fakeDeps({
      investment_firms: [
        firm("f1", "偏并购一级资本", { preferred_tracks: ["人工智能"], investment_stages: ["并购"] }),
        firm("f2", "偏中后期资本", { preferred_tracks: ["人工智能"], investment_stages: ["中后期"] }),
      ],
    });
    const result = matchProject(deps, deal()); // 项目 A 轮 → 成长期
    // 项目 A 轮在成长期；中后期比它晚一档，属相邻半轮，给部分分 15。
    const twoAway = result.candidates.find((c) => c.firmName === "偏中后期资本")!;
    expect(twoAway.tier).not.toBe("excluded");
    expect(twoAway.breakdown.find((b) => b.factor === "阶段")?.points).toBe(15);
    // 并购在成长期之后两档：向下兼容跨两档，部分分 10。
    const threeAway = result.candidates.find((c) => c.firmName === "偏并购一级资本")!;
    expect(threeAway.tier).not.toBe("excluded");
    expect(threeAway.breakdown.find((b) => b.factor === "阶段")?.points).toBe(10);
    expect(result.counts.excluded).toBe(0);
  });

  it("阶段覆盖这一档给满分；向上跨级（偏好比项目早）0 分", () => {
    const deps = fakeDeps({
      investment_firms: [
        firm("f1", "同档资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }),
        firm("f2", "偏早期资本", { preferred_tracks: ["人工智能"], investment_stages: ["早期"] }),
      ],
    });
    const result = matchProject(deps, deal()); // 项目 A 轮，成长期
    expect(result.candidates.find((c) => c.firmName === "同档资本")!.breakdown.find((b) => b.factor === "阶段")?.points).toBe(25);
    expect(result.candidates.find((c) => c.firmName === "偏早期资本")!.breakdown.find((b) => b.factor === "阶段")?.points).toBe(0);
  });

  it("向上跨级（机构偏好比项目早）阶段分 0，不出局", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "只投早期资本", { preferred_tracks: ["人工智能"], investment_stages: ["早期"] })],
    });
    const result = matchProject(deps, deal({ funding_round: "C轮" }));
    const candidate = result.candidates[0]!;
    expect(candidate.tier).not.toBe("excluded");
    expect(candidate.breakdown.find((b) => b.factor === "阶段")?.points).toBe(0);
  });

  it("没有投资记录、也没有对接记录，分数再高也最高到待核；有对接记录的可以进推荐", () => {
    const deps = fakeDeps({
      investment_firms: [
        firm("f1", "没案例资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"], org_description: "关注人工智能。" }),
        firm("f2", "对接过资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }),
      ],
      // 投资记录只记在对接过的资本名下，没案例资本确实没有任何案例。
      investment_events: [{ id: "e1", short_name: "可比公司丙", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f2"] }],
      deal_tracklog: [{ id: "t1", deal_id: "deal-1", firm_id: "f2", follow_status: "待推荐", investor_feedback: "" }],
    });
    // 推荐线调到 40：没案例的也过线了，但被上限压回待核。
    const result = matchProject(deps, deal(), { comparables: ["可比公司丙"], settings: { ...DEFAULT_MATCH_SETTINGS, recommendLine: 40 } });
    const noCase = result.candidates.find((c) => c.firmName === "没案例资本")!;
    expect(noCase.score).toBeGreaterThanOrEqual(40);
    expect(noCase.tier).toBe("review");
    expect(noCase.capped).toBe(true);
    // 对接过的资本有投资记录也有对接，可以进推荐；但前 5% 的基数不含被压住的机构，
    // 所以只有它一家有资格时它自己就进推荐。
    expect(result.candidates.find((c) => c.firmName === "对接过资本")!.tier).toBe("recommend");
  });

  it("阶段没填的机构分数再高也最高到待核", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "没填阶段资本", { preferred_tracks: ["人工智能"], org_description: "关注人工智能。" })],
      investment_events: [{ id: "e1", short_name: "可比公司丁", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
      deal_tracklog: [{ id: "t1", deal_id: "deal-1", firm_id: "f1", follow_status: "持续跟进中", investor_feedback: "" }],
    });
    const result = matchProject(deps, deal(), { comparables: ["可比公司丁"] });
    const candidate = result.candidates[0]!;
    expect(candidate.score).toBeGreaterThanOrEqual(55);
    expect(candidate.tier).toBe("review");
    expect(candidate.breakdown.some((b) => b.factor === "缺阶段")).toBe(true);
  });

  it("资料完整度不再加分：资料全但不合适的机构，分不因资料全变高", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "资料齐全但无交集", { preferred_tracks: ["医疗大健康"], investment_stages: ["成长期"] })],
      investor_contacts: [{ id: "c1", firm_id: "f1", name: "某人", preferred_tracks: [], investment_stages: ["成长期"] }],
    });
    const result = matchProject(deps, deal());
    const candidate = result.candidates[0]!;
    expect(candidate.breakdown.some((b) => b.factor.includes("完整"))).toBe(false);
    // 只拿到阶段 25、历史 5，无赛道、无偏好、无文字证据。
    expect(candidate.score).toBe(30);
  });

  it("跨三档（并购看 A 轮）阶段 0 分，分数靠赛道和对接", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "偏并购资本", { preferred_tracks: ["人工智能"], investment_stages: ["并购"] })],
      investment_events: [{ id: "e1", short_name: "可比公司戊", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
      deal_tracklog: [{ id: "t1", deal_id: "deal-1", firm_id: "f1", follow_status: "已推荐", investor_feedback: "" }],
    });
    const result = matchProject(deps, deal({ funding_round: "天使轮" }), { comparables: ["可比公司戊"] });
    const candidate = result.candidates[0]!;
    // 40 赛道 + 0 阶段（早期与并购差三档）+ 20 历史 = 60
    expect(candidate.score).toBe(60);
    expect(candidate.tier).toBe("recommend");
  });

  it("推荐档取有资格的机构前 5%，最少 5 家；同分不截断", () => {
    // 每家都投过同一家可比公司：有案例，不被「缺案例」压住。
    const firms = Array.from({ length: 200 }, (_, i) => firm(`f${String(i)}`, `资本${String(i).padStart(3, "0")}`, { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] }));
    const deps = fakeDeps({
      investment_firms: firms,
      investment_events: [{ id: "e1", short_name: "可比公司己", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: firms.map((row) => String(row.id)) }],
    });
    const result = matchProject(deps, deal(), { comparables: ["可比公司己"] });
    // 200 家全部同分（70 分），都过推荐线 55；前 5% 是 10 家，同分不截断，所以全部进推荐。
    expect(result.counts.recommend).toBe(200);
    const strict = matchProject(deps, deal(), { comparables: ["可比公司己"], settings: { ...DEFAULT_MATCH_SETTINGS, recommendLine: 80 } });
    expect(strict.counts.recommend).toBe(0);
  });

  it("最少 5 家的下限：通过者不足 5 家时全部进推荐（过线的话）", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "唯一资本", { preferred_tracks: ["人工智能"], investment_stages: ["成长期"] })],
      investment_events: [{ id: "e1", short_name: "可比公司乙", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "r1", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal(), { comparables: ["可比公司乙"] });
    expect(result.counts.recommend).toBe(1);
  });

  it("被投公司按赛道自动识别；赛道别名归一", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "AI 资本", { preferred_tracks: ["AI"], investment_stages: ["成长期"] })],
      investment_events: [{ id: "e1", short_name: "另一家 AI 公司", primary_track: "人工智能", secondary_track: "" }],
      investment_event_rounds: [{ id: "e1r", event_id: "e1", firm_ids: ["f1"] }],
    });
    const result = matchProject(deps, deal());
    // 「AI」归一到「人工智能」，和项目赛道一致。
    expect(result.candidates[0]!.breakdown.some((b) => b.factor === "赛道" && b.points === 40)).toBe(true);
    expect(result.comparableSource).toBe("portfolio");
  });

  it("附最匹配的联系人，写明为什么", () => {
    const deps = fakeDeps({
      investment_firms: [firm("f1", "有人脉资本", { preferred_tracks: ["人工智能"] })],
      investor_contacts: [
        { id: "c1", firm_id: "f1", name: "对的人", title: "合伙人", preferred_tracks: ["人工智能"], investment_stages: ["成长期"] },
        { id: "c2", firm_id: "f1", name: "无关的人", title: "投资总监", preferred_tracks: ["医疗大健康"], investment_stages: [] },
        { id: "c3", firm_id: "f1", name: "第三位", title: "经理", preferred_tracks: [], investment_stages: [] },
      ],
    });
    const result = matchProject(deps, deal());
    const contacts = result.candidates[0]!.contacts;
    expect(contacts).toHaveLength(2);
    expect(contacts[0]!.name).toBe("对的人");
    expect(contacts[0]!.why).toContain("人工智能");
  });

  it("文字证据只看机构级三个字段，出现项目赛道名才算分", () => {
    const deps = fakeDeps({
      investment_firms: [
        firm("f1", "写过的资本", { org_description: "我们长期关注人工智能与机器人方向。" }),
        firm("f2", "没写过的资本", { org_description: "我们关注消费升级。" }),
      ],
    });
    const result = matchProject(deps, deal());
    expect(result.candidates.find((c) => c.firmName === "写过的资本")!.breakdown.some((b) => b.factor === "文字证据")).toBe(true);
    expect(result.candidates.find((c) => c.firmName === "没写过的资本")!.breakdown.some((b) => b.factor === "文字证据")).toBe(false);
  });
});