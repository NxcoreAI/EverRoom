import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { faDeals } from "../src/infrastructure/database/schema.js";
import { FaDealService } from "../src/modules/fa-workbench/deals.js";
import { FA_TEST_NOW, createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

let testDb: FaTestDb;
/** 固定时钟的一小时之后。 */
const later = () => new Date(FA_TEST_NOW.getTime() + 3_600_000);

beforeAll(() => {
  testDb = createFaWorkbenchDb();
  const { db } = testDb;
  seedRoom(db, "proj-1", "星析科技", "项目");
  seedRoom(db, "proj-2", "曜途科技", "项目");
  seedRoom(db, "inst-1", "澜峰资本", "机构");
  seedRoom(db, "inst-2", "恒曜资本", "机构");
  seedRoom(db, "person-1", "王珉", "人物");
});

afterAll(() => {
  testDb.cleanup();
});

describe("FA 工作台：交易", () => {
  const service = () => new FaDealService(testDb.db, () => FA_TEST_NOW);

  it("没有交易的项目第一次取用时建一笔默认交易，之后取到同一笔", () => {
    const first = service().ensureForProject("proj-1");
    expect(first).toMatchObject({
      projectRoomId: "proj-1", dealType: "equity", currentStep: 1, status: "active",
    });
    expect(first.stepHistory).toEqual([{ step: 1, enteredAt: FA_TEST_NOW.getTime() }]);
    expect(service().ensureForProject("proj-1")?.id).toBe(first.id);
    expect(service().activeByProject().get("proj-1")?.id).toBe(first.id);
  });

  it("项目不是「项目」类型或不存在时，拒绝建交易", () => {
    expect(() => service().ensureForProject("inst-1")).toThrowError("room_kind_mismatch");
    expect(() => service().ensureForProject("room-missing")).toThrowError("project_room_not_found");
  });

  it("修改融资条款；负数金额和不存在被拒绝", () => {
    const deal = service().ensureForProject("proj-1");
    const updated = service().update(deal.id, {
      dealType: "secondary", round: "老股", askAmount: 2000, askCurrency: "万元", plan: "寻领投",
    });
    expect(updated).toMatchObject({
      dealType: "secondary", round: "老股", askAmount: 2000, askCurrency: "万元", plan: "寻领投",
    });
    expect(() => service().update(deal.id, { askAmount: -1 })).toThrowError("ask_amount_invalid");
    expect(() => service().update(deal.id, { valuation: -5 })).toThrowError("valuation_invalid");
    expect(() => service().update("deal-missing", { plan: "x" })).toThrowError("deal_not_found");
  });

  it("推进环节时记录历史；同一环节不重复记录；越界的环节号被拒绝", () => {
    const deal = service().ensureForProject("proj-1");
    const step3 = service().moveToStep(deal.id, 3, later());
    expect(step3.currentStep).toBe(3);
    expect(step3.stepEnteredAt?.getTime()).toBe(later().getTime());
    expect(service().moveToStep(deal.id, 3, later()).stepHistory).toHaveLength(2);
    const step11 = service().moveToStep(deal.id, 11, later());
    expect(step11.stepHistory.map((entry) => entry.step)).toEqual([1, 3, 11]);
    expect(() => service().moveToStep(deal.id, 0)).toThrowError("fa_step_invalid");
    expect(() => service().moveToStep(deal.id, 16)).toThrowError("fa_step_invalid");
  });

  it("进行中的交易关闭后，可以再建一笔新的", () => {
    const first = service().ensureForProject("proj-2");
    testDb.db.update(faDeals).set({ status: "closed" }).where(eq(faDeals.id, first.id)).run();
    const second = service().ensureForProject("proj-2");
    expect(second.id).not.toBe(first.id);
    expect(service().activeForProject("proj-2")?.id).toBe(second.id);
    expect(second.currentStep).toBe(1);
  });
});
