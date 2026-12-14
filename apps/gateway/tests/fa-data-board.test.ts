import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import { codeOf, createFaDataDb, createProject, fieldOf, type FaDataDb } from "./fa-data-testkit.js";

/**
 * 看板拖拽：换列改状态、同一列只调排位。规则照旧（要原因的几种由界面把原因带进来），
 * 规则带来的后续写入（状态变更记录、工作项联动）照旧发生。
 * 列的下标：0 Leads、1 Pitch、2 执行中、3 Follow、4 Hold、5 已交割、6 Lose、7 Pass。
 */

let test: FaDataDb;

beforeAll(() => {
  test = createFaDataDb();
});

afterAll(() => {
  test.cleanup();
});

function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

/** 建一个项目，交回项目编号。 */
function project(room: string, title: string, status?: string, extra: FaRow = {}): string {
  return String(createProject(test, room, title, { ...(status ? { status } : {}), ...extra }).id);
}

const dealOf = (id: string): FaRow => test.db.get(sql`select * from fa_projects where id = ${id}`) as FaRow;
const changesOf = (id: string): FaRow[] => test.service.list("deal_state_changes", { deal_id: id }).items;

describe("看板拖拽", () => {
  it("同一列只改排位，状态和状态变更记录都不动", () => {
    const id = project("board-same", "同列拖动", "执行中");
    const before = changesOf(id).length;
    const saved = test.service.moveDealOnBoard(id, { column: 2, rank: 0 });
    expect(saved.status).toBe("执行中");
    expect(saved.board_rank).toBe(0);
    expect(changesOf(id).length).toBe(before);
  });

  it("换列就地改状态，记一条状态变更", () => {
    const id = project("board-cross", "换列拖动", "执行中");
    const saved = test.service.moveDealOnBoard(id, { column: 3, rank: 1 });
    expect(saved.status).toBe("Follow");
    expect(saved.board_rank).toBe(1);
    const change = changesOf(id).find((row) => row.to_status === "Follow");
    expect(change?.from_status).toBe("执行中");
  });

  it("执行中拖到暂停：带的原因记进状态变更；不带原因就不记，也不拦", () => {
    const id = project("board-hold", "拖到暂停", "执行中");
    const saved = test.service.moveDealOnBoard(id, { column: 4, rank: 0, reason: "创始人出差，下月再谈" });
    expect(saved.status).toBe("Hold");
    expect(changesOf(id).find((row) => row.to_status === "Hold")?.reason).toBe("创始人出差，下月再谈");

    const second = project("board-hold-2", "拖到暂停二", "执行中");
    expect(test.service.moveDealOnBoard(second, { column: 4, rank: 0 }).status).toBe("Hold");
    expect(changesOf(second).find((row) => row.to_status === "Hold")?.reason).toBeFalsy();
  });

  it("拖到不接：不自动填原因；带了原因才照记", () => {
    const id = project("board-pass", "拖到不接", "Leads");
    expect(test.service.moveDealOnBoard(id, { column: 7, rank: 0 }).rejection_reason).toBeNull();

    const second = project("board-pass-2", "拖到不接二", "Leads");
    expect(test.service.moveDealOnBoard(second, { column: 7, rank: 0, reason: "赛道不看" }).rejection_reason).toBe("赛道不看");
  });

  it("规则不让转的那一种：拖过去也不改，状态和排位都保持原样", () => {
    const id = project("board-blocked", "拦下的拖动", "Leads");
    const error = attempt(() => test.service.moveDealOnBoard(id, { column: 2, rank: 0 }));
    expect(codeOf(error)).toBe("rule_blocked");
    expect(fieldOf(error)).toBe("status");
    expect(dealOf(id).status).toBe("Leads");
    expect(dealOf(id).board_rank).toBeNull();
  });

  it("列号和位置不对就拦下", () => {
    const id = project("board-invalid", "参数不对", "执行中");
    expect(codeOf(attempt(() => test.service.moveDealOnBoard(id, { column: 8, rank: 0 })))).toBe("invalid_value");
    expect(codeOf(attempt(() => test.service.moveDealOnBoard(id, { column: 2, rank: 1.5 })))).toBe("invalid_value");
  });

  it("线索拖到争取中：立项评估没填完时规则照旧拦下", () => {
    const id = project("board-leads", "线索往前走");
    expect(codeOf(attempt(() => test.service.moveDealOnBoard(id, { column: 1, rank: 0 })))).toBe("rule_blocked");
    expect(dealOf(id).status).toBe("Leads");
  });
});