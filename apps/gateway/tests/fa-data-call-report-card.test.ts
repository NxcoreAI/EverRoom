/**
 * 立项评估的判断卡：结论、三条理由、风险点、决定日期。
 * 这几样存在评估表本地就有的备注列（other_notes）里，接口上拆成单独的字段；
 * other_notes 不同步，判断卡只留在这台机器上。
 */
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import { sql } from "drizzle-orm";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

/** 备注列里的原文：认出 JSON 才拆，别的算普通备注。 */
function readCard(notes: string | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(notes ?? "");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const CARD = {
  verdict: "invest",
  review_reasons: ["复购已经起来", "团队懂产线", "窗口够"],
  review_risks: "客户集中度偏高",
  review_decided_at: "2026-12-08",
};

function reportOf(dealId: string): FaRow {
  const item = test.service.list("deal_call_reports", { deal_id: dealId }).items[0];
  expect(item).toBeDefined();
  return item!;
}

describe("fa-data：立项评估的判断卡", () => {
  it("新建时一起给判断卡：接口上按单独字段给回来，备注列里是同一份内容", () => {
    const deal = createProject(test, "proj-card-new", "判断卡新建");
    const created = test.service.create("deal_call_reports", { deal_id: deal.id, ...CARD });
    expect(created.verdict).toBe("invest");
    expect(created.review_reasons).toEqual(CARD.review_reasons);
    expect(created.review_risks).toBe("客户集中度偏高");
    expect(created.review_decided_at).toBe("2026-12-08");
    const raw = test.db.get(sql`select other_notes from fa_deal_call_reports where id = ${created.id}`) as { other_notes: string };
    expect(readCard(raw.other_notes)).toMatchObject(CARD);
  });

  it("只改一项：其余几项和备注里的其他内容都还在", () => {
    const deal = createProject(test, "proj-card-patch", "判断卡改一项");
    const created = test.service.create("deal_call_reports", {
      deal_id: deal.id,
      other_notes: JSON.stringify({ ...CARD, ticket: "IC-17" }),
    });
    expect(created.verdict).toBe("invest");
    const saved = test.service.update("deal_call_reports", String(created.id), { review_reasons: ["只剩一条"] });
    expect(saved.verdict).toBe("invest");
    expect(saved.review_reasons).toEqual(["只剩一条"]);
    expect(saved.review_risks).toBe("客户集中度偏高");
    const raw = test.db.get(sql`select other_notes from fa_deal_call_reports where id = ${created.id}`) as { other_notes: string };
    expect(readCard(raw.other_notes).ticket).toBe("IC-17");
    // 读回来还是接口上的形状
    expect(reportOf(String(deal.id)).verdict).toBe("invest");
  });

  it("结论只收三种；理由最多三条", () => {
    const deal = createProject(test, "proj-card-limit", "判断卡上限");
    const created = test.service.create("deal_call_reports", {
      deal_id: deal.id,
      verdict: "pending",
      review_reasons: ["一", "二", "三", "四"],
    });
    expect(created.verdict).toBe("");
    expect(created.review_reasons).toEqual(["一", "二", "三"]);
  });

  it("清空判断卡：备注列也清空，不留下空壳", () => {
    const deal = createProject(test, "proj-card-clear", "判断卡清空");
    const created = test.service.create("deal_call_reports", { deal_id: deal.id, ...CARD });
    test.service.update("deal_call_reports", String(created.id), {
      verdict: "",
      review_reasons: [],
      review_risks: "",
      review_decided_at: "",
    });
    const raw = test.db.get(sql`select other_notes from fa_deal_call_reports where id = ${created.id}`) as { other_notes: string };
    expect(raw.other_notes).toBe("");
  });

  it("别的资源不收判断卡的字段", () => {
    const deal = createProject(test, "proj-card-deal", "只有评估收");
    expect(() => test.service.update("deals", String(deal.id), { verdict: "invest" })).toThrow();
  });
});