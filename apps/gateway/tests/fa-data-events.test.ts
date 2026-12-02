import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { codeOf, fieldOf, createFaDataDb, type FaDataDb } from "./fa-data-testkit.js";

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

/** 跑一步，把抛出的错误交回来；没抛出返回 undefined。 */
function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

const activities = (resource: string, recordId: string) =>
  (test.db.all(sql`select action from fa_ext_activity_log where resource = ${resource} and record_id = ${recordId}`) as Array<{ action: string }>).map((row) => row.action);

describe("FA 数据接口：投资事件库", () => {
  it("新增一家公司，再给它加一条融资记录：返回的行用接口上的形式，数组和对象已经解析", () => {
    const event = test.service.create("investment_events", {
      short_name: "砚山数据",
      company_full_name: "砚山数据科技（杭州）有限公司",
      primary_track: "企业服务",
      secondary_track: "SaaS",
      description: "面向零售连锁的门店经营分析平台。",
    });
    expect(event.id).toMatch(/^[0-9a-f-]{36}$/u);
    expect(event.deal_id).toBeNull();
    expect(event.created_by).toBe((test.db.get(sql`select id from fa_profiles`) as { id: string }).id);
    expect(event.created_at).toBe("2026-11-27T03:00:00.000Z");

    const round = test.service.create("investment_event_rounds", {
      event_id: event.id,
      funding_date: "2026-09",
      funding_round: "B轮",
      investor_firms: [{ id: null, name: "澜峰资本" }],
      investor_contacts: [{ id: null, name: "王珉" }],
      firm_ids: [],
      contact_ids: [],
      funding_amount: "1.2 亿人民币",
      valuation: "10 亿人民币",
      fa_info: ["本机构"],
    });
    expect(round.event_id).toBe(event.id);
    expect(round.investor_firms).toEqual([{ id: null, name: "澜峰资本" }]);
    expect(round.investor_contacts).toEqual([{ id: null, name: "王珉" }]);
    expect(round.fa_info).toEqual(["本机构"]);
    expect(round.firm_ids).toEqual([]);
  });

  it("公司简称必填；记录必须挂在一家公司上，改到不存在的公司也不行", () => {
    const noName = attempt(() => test.service.create("investment_events", { company_full_name: "没有简称" }));
    expect(codeOf(noName)).toBe("invalid_value");
    expect(fieldOf(noName)).toBe("short_name");

    const missing = attempt(() => test.service.create("investment_event_rounds", { event_id: "11111111-1111-4111-8111-111111111111", funding_round: "A轮" }));
    expect(codeOf(missing)).toBe("invalid_value");
    expect(fieldOf(missing)).toBe("event_id");

    const event = test.service.create("investment_events", { short_name: "木野食研" });
    const round = test.service.create("investment_event_rounds", { event_id: event.id, funding_round: "Pre-A" });
    const moved = attempt(() => test.service.update("investment_event_rounds", String(round.id), { event_id: "11111111-1111-4111-8111-111111111111" }));
    expect(codeOf(moved)).toBe("invalid_value");
    expect(test.service.get("investment_event_rounds", String(round.id)).event_id).toBe(event.id);
  });

  it("按公司筛记录；按全称和简介搜公司、按轮次搜记录；公司新的在前", () => {
    const first = test.service.create("investment_events", { short_name: "精衡传感" });
    const second = test.service.create("investment_events", { short_name: "岚湾咖啡", company_full_name: "岚湾咖啡（深圳）有限公司" });
    test.service.create("investment_event_rounds", { event_id: first.id, funding_round: "A轮", funding_date: "2025-10" });
    test.service.create("investment_event_rounds", { event_id: second.id, funding_round: "天使轮", funding_date: "2025-01" });
    test.service.create("investment_event_rounds", { event_id: second.id, funding_round: "A轮", funding_date: "2026-04" });

    const ofSecond = test.service.list("investment_event_rounds", { event_id: String(second.id) });
    expect(ofSecond.total).toBe(2);
    expect(ofSecond.items.map((row) => row.funding_round)).toEqual(["天使轮", "A轮"]);

    const byFullName = test.service.list("investment_events", { q: "深圳" });
    expect(byFullName.items.map((row) => row.short_name)).toEqual(["岚湾咖啡"]);
    const byDescription = test.service.list("investment_events", { q: "零售连锁" });
    expect(byDescription.items.map((row) => row.short_name)).toEqual(["砚山数据"]);
    const byRound = test.service.list("investment_event_rounds", { q: "A轮" });
    expect(byRound.items.map((row) => row.event_id).sort()).toEqual([first.id, second.id].map(String).sort());

    const all = test.service.list("investment_events", {});
    expect(all.items.map((row) => row.short_name).slice(0, 2)).toEqual(["岚湾咖啡", "精衡传感"]);
  });

  it("删一家公司，它的融资记录跟着删，各记一条活动记录；删一条记录不动公司", () => {
    const event = test.service.create("investment_events", { short_name: "青屿医疗" });
    const kept = test.service.create("investment_event_rounds", { event_id: event.id, funding_round: "Pre-A" });
    const gone = test.service.create("investment_event_rounds", { event_id: event.id, funding_round: "A轮" });

    test.service.remove("investment_event_rounds", String(kept.id));
    expect(test.service.list("investment_event_rounds", { event_id: String(event.id) }).items.map((row) => row.id)).toEqual([gone.id]);
    expect(test.service.get("investment_events", String(event.id)).short_name).toBe("青屿医疗");

    test.service.remove("investment_events", String(event.id));
    expect(test.service.list("investment_event_rounds", { event_id: String(event.id) }).total).toBe(0);
    expect(attempt(() => test.service.get("investment_events", String(event.id)))).toBeDefined();
    expect(activities("investment_event_rounds", String(gone.id))).toEqual(["create", "delete"]);
    expect(activities("investment_events", String(event.id))).toEqual(["create", "delete"]);
  });
});
