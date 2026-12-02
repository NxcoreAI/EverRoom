/**
 * 本地当前用户：他是同事表里的哪一行，导过备份以后能改什么，同事表的列表怎么排。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { actorOf, ensureLocalActor, localActorRowOf } from "../src/modules/fa-data/actor.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { codeOf, createFaDataDb, createProject, FA_DATA_NOW, type FaDataDb } from "./fa-data-testkit.js";
import { createFaWorkbenchDb, type FaTestDb } from "./fa-workbench-testkit.js";

const OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FIRM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = FA_DATA_NOW;

const rawOf = (test: FaTestDb): FaDb => test.db as unknown as FaDb;

/** gateway_metadata 里记的那一行；没记返回 undefined。 */
const markedActorId = (test: FaTestDb): string | undefined =>
  (test.db.get(sql`select value from gateway_metadata where key = 'fa_local_actor'`) as { value: string } | undefined)?.value;

/** 照导入的样子放一位线上账号进来：行编号和账号编号不同，创建时间比本地当前用户早。 */
function insertImportedProfile(test: FaTestDb, id: string, userId: string): void {
  test.db.run(sql`insert into fa_profiles (id, user_id, chinese_name, english_name, title, created_at, updated_at)
    values (${id}, ${userId}, '线上同事', '', '合伙人', ${new Date("2026-01-01T00:00:00Z").getTime()}, ${NOW.getTime()})`);
}

/** 记一条导入流水：导过备份的库，本地当前用户是超级管理员。 */
function recordImport(test: FaTestDb): void {
  test.db.run(sql`insert into fa_source_imports (id, file_name, file_size, tables, result, created_at)
    values ('import-1', 'backup.sql', 1, '["deals"]', '{}', ${NOW.getTime()})`);
}

function attempt(step: () => unknown): unknown {
  try {
    step();
    return undefined;
  } catch (caught) {
    return caught;
  }
}

describe("本地当前用户：同事表里的哪一行", () => {
  it("空库建一行，行编号等于账号编号，并记下是这一行；再跑一遍不多建、不改记", () => {
    const test = createFaWorkbenchDb();
    try {
      ensureFaLocalData(test.db, NOW);
      const rows = test.db.all(sql`select id, user_id from fa_profiles`) as Array<{ id: string; user_id: string }>;
      expect(rows).toHaveLength(1);
      expect(rows[0]!.user_id).toBe(rows[0]!.id);
      expect(markedActorId(test)).toBe(rows[0]!.id);
      // 空库里还没有线上账号：记人的编号就是行编号本身。
      expect(actorOf(rawOf(test))).toEqual({ id: rows[0]!.id, personId: rows[0]!.id, name: "", superAdmin: false });

      ensureFaLocalData(test.db, new Date(NOW.getTime() + 60_000));
      expect((test.db.get(sql`select count(*) as n from fa_profiles`) as { n: number }).n).toBe(1);
      expect(markedActorId(test)).toBe(rows[0]!.id);
    } finally {
      test.cleanup();
    }
  });

  it("记下这一条以前建的库没有记，同事表里最早的是线上账号：还是认行编号等于账号编号的那一行，补数据以后记上", () => {
    const test = createFaWorkbenchDb();
    try {
      const localId = ensureLocalActor(rawOf(test), NOW);
      insertImportedProfile(test, "profile-online-1", "user-online-1");
      // 这次改动以前建的库：没有记。
      test.db.run(sql`delete from gateway_metadata where key = 'fa_local_actor'`);

      const earliest = String((test.db.get(sql`select id from fa_profiles order by created_at, id limit 1`) as { id: string }).id);
      expect(earliest).toBe("profile-online-1");
      expect(localActorRowOf(rawOf(test))?.id).toBe(localId);
      expect(actorOf(rawOf(test)).id).toBe(localId);

      ensureFaLocalData(test.db, NOW);
      expect(markedActorId(test)).toBe(localId);
      // 没有多建一行。
      expect((test.db.get(sql`select count(*) as n from fa_profiles`) as { n: number }).n).toBe(2);
    } finally {
      test.cleanup();
    }
  });

  it("记的那一行不在了：退回去按行编号等于账号编号找；一行都没有就报“还没建好”", () => {
    const test = createFaWorkbenchDb();
    try {
      const localId = ensureLocalActor(rawOf(test), NOW);
      test.db.run(sql`update gateway_metadata set value = 'no-such-profile' where key = 'fa_local_actor'`);
      expect(actorOf(rawOf(test)).id).toBe(localId);

      test.db.run(sql`delete from fa_profiles`);
      expect(codeOf(attempt(() => actorOf(rawOf(test))))).toBe("not_ready");
    } finally {
      test.cleanup();
    }
  });
});

describe("导过备份：本地当前用户是全局的超级管理员", () => {
  let test: FaDataDb;
  let actor: string;

  beforeAll(() => {
    test = createFaDataDb();
    actor = actorOf(rawOf(test)).id;
  });

  afterAll(() => {
    test.cleanup();
  });

  /** 建一个项目，再把它换成别人的：团队里只有别人，创建人也是别人。 */
  function foreignProject(roomId: string, title: string): string {
    const id = String(createProject(test, roomId, title).id);
    test.db.run(sql`update fa_projects set team_members = ${JSON.stringify([OTHER])}, deal_owner = ${OTHER}, created_by = ${OTHER}, updated_by = ${OTHER} where id = ${id}`);
    return id;
  }

  it("没导过备份：不是成员、也不是创建人，照样“权限不足”", () => {
    const id = foreignProject("proj-before-import", "导入以前");
    expect(actorOf(rawOf(test)).superAdmin).toBe(false);
    expect(codeOf(attempt(() => test.service.update("deals", id, { highlights: "改一下" })))).toBe("forbidden");
  });

  it("导过备份：别人的项目、它下面的记录都能改、能建、能删，分发记录也记得了；他没有因此被加进团队", () => {
    const id = String(createProject(test, "proj-imported", "导进来的项目").id);
    const item = test.service.create("deal_progress", { deal_id: id, phase: "管理层访谈" });
    const document = test.service.create("deal_documents", { deal_id: id, doc_type: "teaser", file_name: "t.pdf", file_url: "fa-file://t" });
    test.db.run(sql`update fa_projects set team_members = ${JSON.stringify([OTHER])}, created_by = ${OTHER}, updated_by = ${OTHER} where id = ${id}`);
    recordImport(test);
    expect(actorOf(rawOf(test)).superAdmin).toBe(true);

    expect(test.service.update("deals", id, { highlights: "超级管理员改的" }).highlights).toBe("超级管理员改的");
    expect(test.service.update("deal_progress", String(item.id), { started: true }).started).toBe(true);
    expect(test.service.create("deal_todos", { deal_id: id, title: "新待办", deadline: NOW.toISOString() }).deal_id).toBe(id);
    const log = test.service.create("watermark_logs", { document_id: String(document.id), watermark_text: "仅供参考", recipient_type: "firm", firm_id: FIRM });
    expect(log.document_id).toBe(document.id);
    // 团队照原样留着：超级管理员不被加进团队。
    expect(test.service.get("deals", id).team_members).toEqual([OTHER]);
    // 活动记录里的操作人还是本地当前用户。
    const activity = test.db.get(sql`select actor_id, source from fa_ext_activity_log where resource = 'deals' and record_id = ${id} and action = 'update'`) as { actor_id: string; source: string };
    expect(activity).toEqual({ actor_id: actor, source: "human" });

    const second = foreignProject("proj-imported-2", "导进来的另一个项目");
    test.service.remove("deals", second);
    expect(codeOf(attempt(() => test.service.get("deals", second)))).toBe("record_not_found");
  });

  it("超级管理员也要项目在：项目、文件不在照样报“不存在”", () => {
    expect(codeOf(attempt(() => test.service.create("deal_todos", { deal_id: "00000000-0000-4000-8000-000000000000", title: "x", deadline: NOW.toISOString() })))).toBe("record_not_found");
    expect(codeOf(attempt(() => test.service.create("watermark_logs", { document_id: "00000000-0000-4000-8000-000000000000", watermark_text: "x" })))).toBe("record_not_found");
  });

  it("导入流水不在了，超级管理员的身份也就没有了", () => {
    test.db.run(sql`delete from fa_source_imports`);
    expect(actorOf(rawOf(test)).superAdmin).toBe(false);
    const id = foreignProject("proj-after-cleanup", "流水清掉以后");
    expect(codeOf(attempt(() => test.service.update("deals", id, { highlights: "改一下" })))).toBe("forbidden");
  });
});

describe("同事表的列表：本地当前用户排在最前", () => {
  it("默认顺序第一行是本地当前用户，哪怕别人的创建时间更早；指定了按哪一列排，就照那一列排", () => {
    const test = createFaDataDb();
    try {
      const me = String(actorOf(rawOf(test)).id);
      insertImportedProfile(test, "profile-online-1", "user-online-1");
      insertImportedProfile(test, "profile-online-2", "user-online-2");

      const byDefault = test.service.list("profiles", {}).items.map((row) => String(row.id));
      expect(byDefault).toEqual([me, "profile-online-1", "profile-online-2"]);
      expect(test.service.list("profiles", {}).total).toBe(3);

      const byCreated = test.service.list("profiles", { sort: "created_at" }).items.map((row) => String(row.id));
      expect(byCreated).toEqual(["profile-online-1", "profile-online-2", me]);
    } finally {
      test.cleanup();
    }
  });

  it("分页时第一页的第一行还是本地当前用户", () => {
    const test = createFaDataDb();
    try {
      const me = String(actorOf(rawOf(test)).id);
      insertImportedProfile(test, "profile-online-1", "user-online-1");
      expect(test.service.list("profiles", { page: 1, pageSize: 1 }).items.map((row) => String(row.id))).toEqual([me]);
      expect(test.service.list("profiles", { page: 2, pageSize: 1 }).items.map((row) => String(row.id))).toEqual(["profile-online-1"]);
    } finally {
      test.cleanup();
    }
  });
});
