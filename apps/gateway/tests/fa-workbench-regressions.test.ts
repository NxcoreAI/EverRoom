/**
 * 工作台两个修复过的行为，按不变量写成测试：
 * 1. 项目的天数自建档日起算，从 1 起（修复前按环节进入日算，数字会跳回去）。
 * 2. 接触记录视图一次取全：一条查询带的编号个数有上限（本机 SQLite 3.53 实测 32766，再多报 too many SQL variables），
 *    分块以后超过上限也不丢行、不报错。
 */
import { describe, expect, it } from "vitest";

import { FaDealService } from "../src/modules/fa-workbench/deals.js";
import { tracklogViewsByProject } from "../src/modules/fa-workbench/engagement-views.js";
import { dayRange } from "../src/modules/fa-workbench/shared.js";
import { faStepView } from "../src/modules/fa-workbench/steps.js";
import { seedRoom, createFaWorkbenchDb } from "./fa-workbench-testkit.js";

describe("项目天数自建档日起算", () => {
  it("建档当天是第 1 天，不随环节推进重置", () => {
    const test = createFaWorkbenchDb();
    seedRoom(test.db, "room-day", "天数项目", "项目");
    const createdAt = new Date("2026-11-01T04:00:00Z");
    const deal = new FaDealService(test.db, () => new Date("2026-11-08T04:00:00Z")).ensureForProject("room-day");
    const today = dayRange(new Date("2026-11-08T04:00:00Z"), "Asia/Shanghai");
    const view = faStepView(deal, createdAt, today, "Asia/Shanghai");
    expect(view.days).toBe(8);
    expect(view.n).toBe(1);

    // 推进到第十环节，天数仍按建档日算。
    new FaDealService(test.db, () => new Date("2026-11-08T04:00:00Z")).moveToStep(deal.id, 10);
    const moved = new FaDealService(test.db).activeForProject("room-day");
    const after = faStepView(moved, createdAt, today, "Asia/Shanghai");
    expect(after.n).toBe(10);
    expect(after.days).toBe(8);

    // 建档前后不会出现 0 或负数。
    const sameDay = faStepView(deal, today.start, today, "Asia/Shanghai");
    expect(sameDay.days).toBe(1);
    test.cleanup();
  });
});

describe("接触记录一次取全（超过 SQL 编号上限也不丢）", () => {
  it("一条项目关联的机构数超过一条 SQL 的编号上限时，全部落到这个项目下", () => {
    const test = createFaWorkbenchDb();
    seedRoom(test.db, "room-many", "多机构项目", "项目");
    // 接触记录连的是项目表，不是房间表：先补一行项目。
    test.connection.prepare(
      "insert into fa_projects (id, room_id, short_name, status, track, external_source_type, created_at, updated_at) values (?, ?, ?, 'Leads', '[]', '', ?, ?)",
    ).run("room-many", "room-many", "多机构项目", Date.now(), Date.now());
    const rows = Array.from({ length: 32_800 }, (_, at) => ({
      id: `log-${at}`,
      dealId: "room-many",
      firmId: `firm-${at}`,
      followStatus: "Follow",
      createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z"),
    }));
    for (const row of rows) {
      test.connection.prepare(
        "insert into fa_deal_tracklog (id, deal_id, firm_id, follow_status, created_at, updated_at) values (?, ?, ?, ?, ?, ?)",
      ).run(row.id, row.dealId, row.firmId, row.followStatus, row.createdAt.getTime(), row.updatedAt.getTime());
    }
    const grouped = tracklogViewsByProject(test.db, ["room-many"], new Set());
    expect(grouped.get("room-many")?.length).toBe(32_800);
    test.cleanup();
  });
});