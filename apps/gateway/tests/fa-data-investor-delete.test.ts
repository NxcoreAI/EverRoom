/**
 * 删投资机构、删投资人：谁能删，什么会拦着删，删掉以后别处指着它的编号怎么处理，它带的房间和旧模型里连着的行怎么收。
 * 新表里的做法照线上版的库规则：对接记录跟着机构删，人和会议里指向它的一头留空，交割记录和分发记录记着的删不掉。
 */
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { ensureFirmRowOfRoom } from "../src/modules/fa-workbench/engagement-views.js";
import { FaDataError } from "../src/modules/fa-data/errors.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import { codeOf, createFaDataDb, createProject, FA_DATA_NOW, fieldOf, type FaDataDb } from "./fa-data-testkit.js";
import { seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

const NOW = FA_DATA_NOW;
const rawOf = (test: FaTestDb): FaDb => test.db as unknown as FaDb;

function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

/** 这张表里还有几行记着这个编号。列是存编号的，或者存编号数组的。 */
function referencesTo(test: FaTestDb, table: string, column: string, id: string): number {
  const row = test.db.get(sql`select count(*) as n from ${sql.identifier(table)} where ${sql.identifier(column)} = ${id}
    or ${sql.identifier(column)} like ${`%"${id}"%`}`) as { n: number };
  return row.n;
}

/** 记一条导入流水：导过备份的库，本地当前用户是超级管理员。 */
function recordImport(test: FaTestDb): void {
  test.db.run(sql`insert into fa_source_imports (id, file_name, file_size, tables, result, created_at)
    values ('import-1', 'backup.sql', 1, '["deals"]', '{}', ${NOW.getTime()})`);
}

interface Linked {
  dealId: string;
  firmId: string;
  personId: string;
  tracklogId: string;
  eventId: string;
  roundId: string;
}

/** 一个项目，连着一家机构、机构下的一位投资人：对接记录、会议、融资记录各一条，都指着这家机构或这位投资人。key 用来区分同一个库里建了几份。 */
function linkedWorld(test: FaDataDb, key = "linked"): Linked {
  const dealId = String(createProject(test, `proj-${key}`, "连着的记录").id);
  const firmId = String(test.service.create("investment_firms", { org_name: "澜峰资本" }).id);
  const personId = String(test.service.create("investor_contacts", { firm_id: firmId, name: "王珉" }).id);
  const tracklogId = String(test.service.create("deal_tracklog", { deal_id: dealId, firm_id: firmId, contact_id: personId, contact_ids: [personId] }).id);
  const start = new Date(NOW.getTime() + 3_600_000).toISOString();
  const eventId = String(test.service.create("calendar_events", {
    deal_id: dealId, meeting_type: "其他", meeting_name: "初会", start_time: start, end_time: new Date(NOW.getTime() + 7_200_000).toISOString(),
    firm_id: firmId, contact_id: personId,
  }).id);
  const companyId = String(test.service.create("investment_events", { short_name: "砚山数据" }).id);
  const roundId = String(test.service.create("investment_event_rounds", {
    event_id: companyId,
    investor_firms: [{ id: firmId, name: "澜峰资本" }],
    investor_contacts: [{ id: personId, name: "王珉" }],
    firm_ids: [firmId], contact_ids: [personId],
  }).id);
  return { dealId, firmId, personId, tracklogId, eventId, roundId };
}

/** 活动记录：哪种来源、对哪条记录做了什么。给了 action 就只看这一种。 */
function activities(test: FaTestDb, resource: string, action?: string): Array<{ record_id: string; action: string; source: string; deal_id: string | null; changes: string | null }> {
  return test.db.all(sql`select record_id, action, source, deal_id, changes from fa_ext_activity_log
    where resource = ${resource} ${action ? sql`and action = ${action}` : sql``} order by rowid`) as Array<{
    record_id: string; action: string; source: string; deal_id: string | null; changes: string | null;
  }>;
}

/** 旧模型里连着一间房的行：一条对接记录、一条任职、一条待确认项。 */
function oldModelRows(test: FaTestDb, roomId: string, kind: "机构" | "人物"): void {
  const projectRoom = kind === "机构" ? "proj-old" : "proj-old-person";
  if (kind === "机构") seedRoom(test.db, "proj-old", "旧模型里的项目", "项目");
  test.db.run(sql`insert into fa_engagements (id, project_room_id, institution_room_id, person_room_id, disposition, created_at, updated_at)
    values ('eng-1', ${kind === "机构" ? "proj-old" : "proj-old-person"}, ${kind === "机构" ? roomId : "inst-old"}, ${kind === "人物" ? roomId : null}, 'interest', ${NOW.getTime()}, ${NOW.getTime()})`);
  test.db.run(sql`insert into fa_positions (id, person_room_id, institution_room_id, title, created_at, updated_at)
    values ('pos-1', ${kind === "人物" ? roomId : "person-old"}, ${kind === "机构" ? roomId : "inst-old"}, '合伙人', ${NOW.getTime()}, ${NOW.getTime()})`);
  test.db.run(sql`insert into fa_inbox_items (id, kind, tier, title, occurred_at, project_room_id, institution_room_id, person_room_id, payload, created_at, updated_at)
    values ('inbox-1', 'feedback', 'single', '会后反馈', ${NOW.getTime()}, ${projectRoom}, ${kind === "机构" ? roomId : "inst-old"}, ${kind === "人物" ? roomId : null}, '{}', ${NOW.getTime()}, ${NOW.getTime()})`);
  if (kind === "人物") {
    // 只关于这个人的待确认项（没挂机构）。
    test.db.run(sql`insert into fa_inbox_items (id, kind, tier, title, occurred_at, project_room_id, person_room_id, payload, created_at, updated_at)
      values ('inbox-2', 'signal', 'single', '人物观点', ${NOW.getTime()}, ${projectRoom}, ${roomId}, '{}', ${NOW.getTime()}, ${NOW.getTime()})`);
  }
}

const alive = (test: FaTestDb, table: string, id: string): boolean =>
  (test.db.get(sql`select deleted_at from ${sql.identifier(table)} where id = ${id}`) as { deleted_at: number | null }).deleted_at === null;

describe("删机构、删投资人：谁能删", () => {
  it("没导过备份：不是超级管理员，机构和投资人都删不掉，报“权限不足”，别处的记录一条没动", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      const firmError = attempt(() => test.service.remove("investment_firms", world.firmId));
      expect(codeOf(firmError)).toBe("forbidden");
      expect((firmError as FaDataError).message).toBe("只有超级管理员能删除投资机构和投资人");
      expect(codeOf(attempt(() => test.service.remove("investor_contacts", world.personId)))).toBe("forbidden");
      expect(test.service.get("investment_firms", world.firmId).org_name).toBe("澜峰资本");
      expect(test.service.get("investor_contacts", world.personId).firm_id).toBe(world.firmId);
      expect(test.service.get("deal_tracklog", world.tracklogId).firm_id).toBe(world.firmId);
    } finally {
      test.cleanup();
    }
  });

  it("导过备份：超级管理员能删机构和投资人", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      recordImport(test);
      test.service.remove("investor_contacts", world.personId);
      expect(codeOf(attempt(() => test.service.get("investor_contacts", world.personId)))).toBe("record_not_found");
      test.service.remove("deal_tracklog", world.tracklogId);
      expect(codeOf(attempt(() => test.service.get("deal_tracklog", world.tracklogId)))).toBe("record_not_found");
    } finally {
      test.cleanup();
    }
  });
});

describe("删一家机构", () => {
  it("对接记录跟着删（连它的扩展行）；机构下的人、会议不再连着它；融资记录里名字留着、编号清掉", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      // 对接记录的扩展表里有一行，要跟着删。
      test.service.update("deal_tracklog", world.tracklogId, { next_action: "发数据室清单" });
      recordImport(test);

      test.service.remove("investment_firms", world.firmId);

      expect(codeOf(attempt(() => test.service.get("investment_firms", world.firmId)))).toBe("record_not_found");
      expect(codeOf(attempt(() => test.service.get("deal_tracklog", world.tracklogId)))).toBe("record_not_found");
      expect((test.db.get(sql`select count(*) as n from fa_ext_deal_tracklog where record_id = ${world.tracklogId}`) as { n: number }).n).toBe(0);

      const person = test.service.get("investor_contacts", world.personId);
      expect(person.firm_id).toBeNull();
      expect(person.name).toBe("王珉");
      expect(test.service.get("calendar_events", world.eventId)).toMatchObject({ firm_id: null, contact_id: world.personId });
      expect(test.service.get("investment_event_rounds", world.roundId)).toEqual(expect.objectContaining({
        investor_firms: [{ id: null, name: "澜峰资本" }],
        firm_ids: [],
        investor_contacts: [{ id: world.personId, name: "王珉" }],
        contact_ids: [world.personId],
      }));
      // 哪张表里都没有指着它的编号了。
      for (const [table, column] of [["fa_deal_tracklog", "firm_id"], ["fa_investor_contacts", "firm_id"], ["fa_calendar_events", "firm_id"], ["fa_investment_event_rounds", "firm_ids"]] as const) {
        expect(referencesTo(test, table, column, world.firmId), `${table}.${column}`).toBe(0);
      }
    } finally {
      test.cleanup();
    }
  });

  it("活动记录：删机构是人工的一条；连带删掉、改掉的那些各有一条来源是“规则”的", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      recordImport(test);
      test.service.remove("investment_firms", world.firmId);

      expect(activities(test, "investment_firms", "delete")).toEqual([expect.objectContaining({ record_id: world.firmId, source: "human", deal_id: null })]);
      expect(activities(test, "deal_tracklog", "delete")).toEqual([expect.objectContaining({ record_id: world.tracklogId, source: "rule", deal_id: world.dealId })]);
      expect(activities(test, "investor_contacts", "update")).toEqual([expect.objectContaining({ record_id: world.personId, source: "rule" })]);
      expect(activities(test, "calendar_events", "update")).toEqual([expect.objectContaining({ record_id: world.eventId, source: "rule", deal_id: world.dealId })]);
      expect(activities(test, "investment_event_rounds", "update")).toEqual([expect.objectContaining({ record_id: world.roundId, source: "rule" })]);
      // 改掉的那几处，活动记录里写明了是哪一列、从什么改成什么。
      const changes = JSON.parse(activities(test, "investor_contacts", "update")[0]!.changes ?? "[]") as Array<{ field: string; before: unknown; after: unknown }>;
      expect(changes).toEqual([{ field: "firm_id", before: world.firmId, after: null }]);
    } finally {
      test.cleanup();
    }
  });

  it("别的机构、没挂机构的记录不受影响", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      const otherId = String(test.service.create("investment_firms", { org_name: "青楝资本" }).id);
      const freeId = String(test.service.create("investor_contacts", { name: "温荇" }).id);
      const otherLog = String(test.service.create("deal_tracklog", { deal_id: world.dealId, firm_id: otherId }).id);
      recordImport(test);

      test.service.remove("investment_firms", world.firmId);

      expect(test.service.get("investment_firms", otherId).org_name).toBe("青楝资本");
      expect(test.service.get("investor_contacts", freeId)).toMatchObject({ name: "温荇", firm_id: null });
      expect(test.service.get("deal_tracklog", otherLog).firm_id).toBe(otherId);
    } finally {
      test.cleanup();
    }
  });
});

describe("删一家机构、删一位投资人：别处记着它、又不能跟着变的，拦下", () => {
  it("有交割记录记着这家机构：拦下，机构和它的对接记录都还在；删掉交割记录以后就能删", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      const closingId = String(test.service.create("deal_closings", { deal_id: world.dealId, firm_id: world.firmId, investment_amount: 20_000_000, fee_rate: 3 }).id);
      recordImport(test);

      const error = attempt(() => test.service.remove("investment_firms", world.firmId));
      expect(codeOf(error)).toBe("rule_blocked");
      expect(fieldOf(error)).toBe("deal_closings");
      expect((error as FaDataError).message).toBe("有 1 条交割记录记着这家机构，先删掉那些交割记录");
      expect(test.service.get("investment_firms", world.firmId).org_name).toBe("澜峰资本");
      expect(test.service.get("deal_tracklog", world.tracklogId).firm_id).toBe(world.firmId);
      expect(activities(test, "investment_firms", "delete")).toEqual([]);

      test.service.remove("deal_closings", closingId);
      test.service.remove("investment_firms", world.firmId);
      expect(codeOf(attempt(() => test.service.get("investment_firms", world.firmId)))).toBe("record_not_found");
    } finally {
      test.cleanup();
    }
  });

  it("有分发记录发给了这家机构、发给了这位投资人：各自拦下，删不掉", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      const documentId = String(test.service.create("deal_documents", { deal_id: world.dealId, doc_type: "other", file_name: "数据包.pdf", file_url: "fa-file://pack" }).id);
      const onlyFirm = String(test.service.create("watermark_logs", { document_id: documentId, watermark_text: "仅供参考", recipient_type: "firm", firm_id: world.firmId }).id);
      recordImport(test);

      const firmError = attempt(() => test.service.remove("investment_firms", world.firmId));
      expect(codeOf(firmError)).toBe("rule_blocked");
      expect(fieldOf(firmError)).toBe("watermark_logs");
      expect((firmError as FaDataError).message).toBe("有 1 条分发记录发给了这家机构，不能删除");
      // 发给机构、没写联系人的分发记录不拦投资人。
      test.service.remove("investor_contacts", world.personId);

      const second = linkedWorld(test, "second");
      // 分发记录不归项目，项目跟着文件走：这条记在第一个项目的文件上。
      test.service.create("watermark_logs", { document_id: documentId, watermark_text: "仅供参考", recipient_type: "firm", firm_id: second.firmId, contact_id: second.personId });
      const personError = attempt(() => test.service.remove("investor_contacts", second.personId));
      expect(codeOf(personError)).toBe("rule_blocked");
      expect((personError as FaDataError).message).toBe("有 1 条分发记录发给了这位投资人，不能删除");
      expect(test.service.get("investor_contacts", second.personId).name).toBe("王珉");
      expect((test.db.get(sql`select count(*) as n from fa_watermark_logs`) as { n: number }).n).toBe(2);
      expect(String(test.service.get("watermark_logs", onlyFirm).id)).toBe(onlyFirm);
    } finally {
      test.cleanup();
    }
  });

  it("拦下发生在权限之后：不是超级管理员的人先听到“权限不足”", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      test.service.create("deal_closings", { deal_id: world.dealId, firm_id: world.firmId, investment_amount: 20_000_000, fee_rate: 3 });
      expect(codeOf(attempt(() => test.service.remove("investment_firms", world.firmId)))).toBe("forbidden");
    } finally {
      test.cleanup();
    }
  });
});

describe("删一位投资人", () => {
  it("对接记录和会议还在，只是不再带着这位联系人；融资记录里名字留着、编号清掉", () => {
    const test = createFaDataDb();
    try {
      const world = linkedWorld(test);
      // 第二位联系人也记在同一条对接记录里，删第一位不影响第二位。
      const secondId = String(test.service.create("investor_contacts", { firm_id: world.firmId, name: "顾言" }).id);
      test.service.update("deal_tracklog", world.tracklogId, { contact_ids: [world.personId, secondId] });
      const looseId = String(test.service.create("investor_contacts", { firm_id: world.firmId, name: "林一舟" }).id);
      const otherDeal = String(createProject(test, "proj-other", "另一个项目").id);
      const looseLog = String(test.service.create("deal_tracklog", { deal_id: otherDeal, firm_id: world.firmId }).id);
      // 这一条里，编号只在数组里，不是主联系人。
      test.db.run(sql`update fa_deal_tracklog set contact_ids = ${JSON.stringify([world.personId, looseId])} where id = ${looseLog}`);
      recordImport(test);

      test.service.remove("investor_contacts", world.personId);

      expect(codeOf(attempt(() => test.service.get("investor_contacts", world.personId)))).toBe("record_not_found");
      expect(test.service.get("deal_tracklog", world.tracklogId)).toMatchObject({ firm_id: world.firmId, contact_id: null, contact_ids: [secondId] });
      expect(test.service.get("deal_tracklog", looseLog)).toMatchObject({ contact_id: null, contact_ids: [looseId] });
      expect(test.service.get("calendar_events", world.eventId)).toMatchObject({ firm_id: world.firmId, contact_id: null });
      expect(test.service.get("investment_event_rounds", world.roundId)).toMatchObject({
        investor_firms: [{ id: world.firmId, name: "澜峰资本" }], firm_ids: [world.firmId],
        investor_contacts: [{ id: null, name: "王珉" }], contact_ids: [],
      });
      for (const [table, column] of [["fa_deal_tracklog", "contact_id"], ["fa_deal_tracklog", "contact_ids"], ["fa_calendar_events", "contact_id"], ["fa_investment_event_rounds", "contact_ids"]] as const) {
        expect(referencesTo(test, table, column, world.personId), `${table}.${column}`).toBe(0);
      }
      expect(activities(test, "investor_contacts", "delete")).toEqual([expect.objectContaining({ record_id: world.personId, source: "human" })]);
      // 这一条原先的主联系人就是他：改了两列。
      expect(activities(test, "deal_tracklog").filter((row) => row.source === "rule").map((row) => [row.record_id, row.action])).toEqual([[world.tracklogId, "update"], [looseLog, "update"]]);
      const changes = JSON.parse(activities(test, "deal_tracklog", "update").find((row) => row.record_id === world.tracklogId && row.source === "rule")!.changes ?? "[]") as Array<{ field: string; after: unknown }>;
      expect(changes).toEqual(expect.arrayContaining([{ field: "contact_id", before: world.personId, after: null }, { field: "contact_ids", before: [world.personId, secondId], after: [secondId] }]));
    } finally {
      test.cleanup();
    }
  });
});

describe("机构、投资人带着房间的，房间跟着删", () => {
  it("机构：房间收起，旧模型里连着这间房的对接记录、任职、待确认项收掉；再跑启动补数据，不会把这家机构补回来", () => {
    const test = createFaDataDb();
    try {
      seedRoom(test.db, "inst-gone", "澜峰资本", "机构");
      const firm = test.service.create("investment_firms", { org_name: "澜峰资本", room_id: "inst-gone" });
      oldModelRows(test, "inst-gone", "机构");
      recordImport(test);

      test.service.remove("investment_firms", String(firm.id));

      expect(alive(test, "rooms", "inst-gone")).toBe(false);
      expect(alive(test, "fa_engagements", "eng-1")).toBe(false);
      expect(alive(test, "fa_positions", "pos-1")).toBe(false);
      expect(alive(test, "fa_inbox_items", "inbox-1")).toBe(false);
      // 行还在库里，只是收掉了。
      expect((test.db.get(sql`select count(*) as n from fa_engagements where id = 'eng-1'`) as { n: number }).n).toBe(1);

      // 旧模型里的对接记录还在（收起的）：补数据不会再按它的房间建一家机构。
      const copied = ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000));
      expect(copied.firms).toBe(0);
      expect(copied.tracklog).toBe(0);
      expect(test.service.list("investment_firms", { room_id: "inst-gone" }).items).toEqual([]);
    } finally {
      test.cleanup();
    }
  });

  it("对照：只删新表那一行、房间留着，启动补数据不会凭空补回来；这个机构再被用到时按房间补行", () => {
    const test = createFaDataDb();
    try {
      seedRoom(test.db, "inst-back", "又回来的机构", "机构");
      const firm = test.service.create("investment_firms", { org_name: "又回来的机构", room_id: "inst-back" });
      // 绕开接口的规则，只删新表那一行。
      test.db.run(sql`delete from fa_investment_firms where id = ${String(firm.id)}`);

      expect(ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000)).firms).toBe(0);
      expect(test.service.list("investment_firms", { room_id: "inst-back" }).total).toBe(0);
      // 下次写这个机构的接触记录时按房间补行。
      expect(ensureFirmRowOfRoom(test.db, "inst-back")).toEqual(expect.any(String));
      expect(test.service.list("investment_firms", { room_id: "inst-back" }).total).toBe(1);
    } finally {
      test.cleanup();
    }
  });

  it("投资人：人物房间收起，任职和只关于这个人的待确认项收掉；对接记录还在，只是不带这个人；补数据不补回", () => {
    const test = createFaDataDb();
    try {
      seedRoom(test.db, "inst-stay", "澜峰资本", "机构");
      seedRoom(test.db, "person-gone", "王珉", "人物");
      const person = test.service.create("investor_contacts", { firm_id: null, name: "王珉", room_id: "person-gone" });
      oldModelRows(test, "person-gone", "人物");
      recordImport(test);

      test.service.remove("investor_contacts", String(person.id));

      expect(alive(test, "rooms", "person-gone")).toBe(false);
      expect(alive(test, "rooms", "inst-stay")).toBe(true);
      expect(alive(test, "fa_engagements", "eng-1")).toBe(true);
      expect((test.db.get(sql`select person_room_id from fa_engagements where id = 'eng-1'`) as { person_room_id: string | null }).person_room_id).toBeNull();
      expect(alive(test, "fa_positions", "pos-1")).toBe(false);
      expect(alive(test, "fa_inbox_items", "inbox-1")).toBe(true);
      expect(alive(test, "fa_inbox_items", "inbox-2")).toBe(false);
      expect(ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000)).contacts).toBe(0);
      expect(test.service.list("investor_contacts", { room_id: "person-gone" }).items).toEqual([]);
    } finally {
      test.cleanup();
    }
  });

  it("房间里记的类别对不上（机构带着一个项目房间的编号）：房间不动，补数据也不会认它", () => {
    const test = createFaDataDb();
    try {
      seedRoom(test.db, "proj-not-inst", "其实是个项目", "项目");
      const firm = test.service.create("investment_firms", { org_name: "编号占错了", room_id: "proj-not-inst" });
      recordImport(test);

      test.service.remove("investment_firms", String(firm.id));

      expect(alive(test, "rooms", "proj-not-inst")).toBe(true);
    } finally {
      test.cleanup();
    }
  });

  it("组合根交进来别的做法时用那个做法：带着房间的删掉时叫一次，没带房间的不叫", () => {
    const test = createFaDataDb();
    try {
      seedRoom(test.db, "inst-hook", "交了做法的机构", "机构");
      const withRoom = test.service.create("investment_firms", { org_name: "交了做法的机构", room_id: "inst-hook" });
      const withoutRoom = test.service.create("investment_firms", { org_name: "没带房间的机构" });
      recordImport(test);
      const retireRoom = vi.fn();
      const service = new FaDataService(test.db, () => NOW, { retireRoom });

      service.remove("investment_firms", String(withoutRoom.id));
      expect(retireRoom).not.toHaveBeenCalled();
      service.remove("investment_firms", String(withRoom.id));
      expect(retireRoom).toHaveBeenCalledTimes(1);
      expect(retireRoom).toHaveBeenCalledWith("inst-hook");
      // 交进来的做法自己决定房间怎么删；这里交进来的什么都没做，房间就还在。
      expect(alive(test, "rooms", "inst-hook")).toBe(true);
      expect(codeOf(attempt(() => service.get("investment_firms", String(withRoom.id))))).toBe("record_not_found");
    } finally {
      test.cleanup();
    }
  });
});
