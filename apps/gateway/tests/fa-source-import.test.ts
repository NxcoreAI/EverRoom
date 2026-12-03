/**
 * 数据迁移：读备份、导进来、再导一次不多。用一份手写的小备份，照 Supabase 面板导出的样子。
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeCapabilities } from "@nxcore/agent-contract";
import {
  AsyncEventQueue,
  type AgentRuntime,
  type ResumeRuntimeRunInput,
  type RuntimeEvent,
  type RuntimeRun,
  type StartRuntimeRunInput,
} from "@nxcore/agent-runtime";
import { actorOf } from "../src/modules/fa-data/actor.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDataService } from "../src/modules/fa-data/service.js";
import type { FaDb } from "../src/modules/fa-data/rows.js";
import { contextRooms } from "../src/infrastructure/database/schema.js";
import { AgentEventBroker } from "../src/modules/agent/event-broker.js";
import { AgentService } from "../src/modules/agent/service.js";
import { ContextRoomService } from "../src/modules/context-rooms/service.js";
import { faSourceImportRoutes } from "../src/modules/fa-source-import/routes.js";
import { FaSourceImportService } from "../src/modules/fa-source-import/service.js";
import { createFaWorkbenchDb, type FaTestDb } from "./fa-workbench-testkit.js";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const FIRM = "22222222-2222-4222-8222-222222222222";
const CONTACT = "33333333-3333-4333-8333-333333333333";
const TRACK = "44444444-4444-4444-8444-444444444444";
const DOC = "55555555-5555-4555-8555-555555555555";
const CLOSING = "abababab-abab-4bab-8bab-abababababab";
/** 多出来的一家机构和一位投资人：谁都没引用他们，能删。 */
const EXTRA_FIRM = "21212121-2121-4121-8121-212121212121";
const EXTRA_CONTACT = "31313131-3131-4131-8131-313131313131";

const SQL = `
--
-- PostgreSQL database dump
--
SET statement_timeout = 0;

COPY public.deals (id, short_name, project_code, company_full_name, track, funding_round, funding_amount, status, highlights, founder, founder_contact, created_by, created_at, updated_at, deal_owner, internal_source, external_source_type, external_source_contact_id, external_source_text, team_members, logo_url, fa_signing_date, fa_expiry_date, is_exclusive, fa_fee_rate, estimated_funding_min, estimated_funding_max, company_address, team_member_roles, founder_team_background, funding_history, business_details, launch_date, priority, tracklog_sort_config, lose_reason, investment_logic, rejection_reason) FROM stdin;
${PROJECT}	测试项目	FA-1	测试有限公司	{企业服务}	B轮	2 亿	执行中	一句话简介	某创始人	\\N	\\N	2026-01-01 00:00:00+08	2026-06-01 00:00:00+08	\\N	\\N	投资人	\\N			\\N	\\N	\\N	t	2%	100000000	200000000			{}\\N	\\N	中	\\N	\\N	\\N
\\.

COPY public.investment_firms (id, org_name, org_english_name, preferred_tracks, org_description, ic_mechanism, created_by, created_at, updated_at, fund_type, investment_stages, updated_by, latest_meeting_notes) FROM stdin;
${FIRM}	测试资本	Test Capital	{企业服务}	\\N	\\N	\\N	2026-01-01 00:00:00+08	2026-01-01 00:00:00+08	{人民币}	{成长期}	\\N	近况
\\.

COPY public.investor_contacts (id, firm_id, name, english_name, preferred_tracks, email, wechat, phone, title, past_investments, latest_meeting_notes, created_by, created_at, updated_at, updated_by, investment_stages, education_background, work_experience, investment_preference) FROM stdin;
${CONTACT}	${FIRM}	某投资人	\\N	\\N	\\N	\\N	\\N	合伙人	\\N	\\N	\\N	2026-01-01 00:00:00+08	2026-01-01 00:00:00+08	\\N	\\N	\\N	\\N	\\N
\\.

COPY public.deal_tracklog (id, deal_id, firm_id, contact_id, priority, follow_status, investor_feedback, feedback_updated_at, feedback_updated_by, teaser_sent, teaser_sent_at, bp_sent, bp_sent_at, dp_sent, dp_sent_at, fm_sent, fm_sent_at, dd_materials_sent, dd_materials_sent_at, ts_sent, ts_sent_at, spa_sha_sent, spa_sha_sent_at, created_by, created_at, updated_at, contact_ids, investor_feedbacks, payment_sent, payment_sent_at, ts_issued, ts_issued_at, ts_signed, ts_signed_at, spa_sha_issued, spa_sha_issued_at, spa_sha_signed, spa_sha_signed_at, nda_sent, nda_sent_at) FROM stdin;
${TRACK}	${PROJECT}	${FIRM}	${CONTACT}	高	待推荐	\\N	\\N	\\N	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N	\\N	2026-01-01 00:00:00+08	2026-02-01 00:00:00+08	{${CONTACT}}	[{"date": "2026-01-20", "text": "聊过一次"}]	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N	f	\\N
\\.

COPY public.deal_documents (id, deal_id, doc_type, file_name, file_url, uploaded_by, created_at) FROM stdin;
${DOC}	${PROJECT}	teaser	项目Teaser.pdf	${PROJECT}/teaser/1.pdf	\\N	2026-01-05 00:00:00+08
\\.

COPY public.watermark_logs (id, document_id, watermark_text, recipient_type, firm_id, contact_id, distributed_by, created_at) FROM stdin;
66666666-6666-4666-8666-666666666666	${DOC}	仅供测试资本参考	firm	${FIRM}	${CONTACT}	\\N	2026-01-06 00:00:00+08
\\.

COPY public.deal_progress (id, deal_id, phase, started, started_at, ended, ended_at, not_applicable, created_at, updated_at) FROM stdin;
77777777-7777-4777-8777-777777777777	${PROJECT}	谦恒管理层访谈	t	2026-01-10	\\N	\\N	f	2026-01-10 00:00:00+08	2026-01-10 00:00:00+08
\\.

COPY public.deal_todos (id, deal_id, title, description, deadline, assignees, created_by, calendar_event_id, created_at, updated_at, completed, completed_at) FROM stdin;
88888888-8888-4888-8888-888888888888	${PROJECT}	发数据包	\\N	2026-02-10 18:00:00+08	{}	\\N	\\N	2026-01-10 00:00:00+08	2026-01-10 00:00:00+08	f	\\N
\\.

COPY public.investment_events (id, short_name, company_full_name, primary_track, secondary_track, description, deal_id, created_by, created_at, updated_at) FROM stdin;
aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa	测试公司	测试公司科技有限公司	企业服务	SaaS	一句话简介	\\N	\\N	2026-01-01 00:00:00+08	2026-01-01 00:00:00+08
\\.

-- 第二条融资记录所属的公司不在备份里：要跳过。
COPY public.investment_event_rounds (id, event_id, funding_date, funding_round, investor_firms, investor_contacts, firm_ids, contact_ids, funding_amount, valuation, created_by, created_at, updated_at, fa_info) FROM stdin;
bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb	aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa	2026-09	B轮	[{"id": "${FIRM}", "name": "测试资本"}]	[]	{${FIRM}}	{}	1.2 亿人民币	10 亿人民币	\\N	2026-09-01 00:00:00+08	2026-09-01 00:00:00+08	{本机构}
cccccccc-cccc-4ccc-8ccc-cccccccccccc	99999999-9999-4999-8999-999999999999	2026-08	天使轮	[]	[]	{}	{}	1,000 万人民币		\\N	2026-08-01 00:00:00+08	2026-08-01 00:00:00+08	{}
\\.

COPY public.profiles (id, user_id, chinese_name, english_name, title, joined_at, created_at, updated_at) FROM stdin;
dddddddd-dddd-4ddd-8ddd-dddddddddddd	eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee	测试同事	\N	合伙人	2024-01-01	2026-01-01 00:00:00+08	2026-01-01 00:00:00+08
ffffffff-ffff-4fff-8fff-ffffffffffff	12121212-1212-4212-8212-121212121212	\N	\N	\N	\N	2026-01-01 00:00:00+08	2026-01-01 00:00:00+08
\\.

INSERT INTO public.custom_options (id, category, label, sort_order, created_at) VALUES
('99999999-9999-4999-8999-999999999999', 'meeting_type', '谦恒约见公司', 1, '2026-01-01 00:00:00+08');
`;

const firmLine = SQL.split("\n").find((line) => line.startsWith(`${FIRM}\t`))!;
const contactLine = SQL.split("\n").find((line) => line.startsWith(`${CONTACT}\t`))!;
/** 同一份备份多一家机构、一位投资人。 */
const SQL_WITH_EXTRA = SQL
  .replace(firmLine, `${firmLine}\n${firmLine.replace(FIRM, EXTRA_FIRM).replace("测试资本", "备选资本")}`)
  .replace(contactLine, `${contactLine}\n${contactLine.replace(CONTACT, EXTRA_CONTACT).replace(FIRM, EXTRA_FIRM).replace("某投资人", "另一位投资人")}`);

/** 同一份备份多一条交割记录：重导时只有它是新的。 */
const SQL_WITH_CLOSING = `${SQL}
COPY public.deal_closings (id, deal_id, firm_id, investor_type, investment_amount, chargeable_amount, fee_rate, created_at, updated_at) FROM stdin;
${CLOSING}	${PROJECT}	${FIRM}	新股东	1000000	1000000	3	2026-03-01 00:00:00+08	2026-03-01 00:00:00+08
\\.
`;

let test: FaTestDb;
let dir: string;
/** 应用自己建的本地当前用户：行编号等于账号编号。 */
let localActorId: string;

beforeAll(() => {
  test = createFaWorkbenchDb();
  dir = mkdtempSync(join(tmpdir(), "fa-import-test-"));
});

afterAll(() => {
  test.cleanup();
});

const counts = (table: string): number => (test.db.get(sql`select count(*) c from ${sql.identifier(table)}`) as { c: number }).c;
const raw = (): FaDb => test.db as unknown as FaDb;
const uiRoom = (db: FaTestDb["db"], id: string) =>
  db.select().from(contextRooms).where(eq(contextRooms.id, id)).get() as Record<string, unknown> | undefined;

/** 跑完就结束的运行时，只为让一轮运行走得通。 */
class DoneRuntime implements AgentRuntime {
  readonly id = "done";

  async getCapabilities(): Promise<RuntimeCapabilities> {
    return { streaming: true, reasoning: false, tools: true, steering: false, resume: false };
  }

  async start(input: StartRuntimeRunInput): Promise<RuntimeRun> {
    const events = new AsyncEventQueue<RuntimeEvent>();
    events.push({ type: "run.completed", payload: {} });
    events.end();
    return { runId: input.runId, runtimeSessionRef: `done-${input.sessionId}`, events };
  }

  async resume(_input: ResumeRuntimeRunInput): Promise<RuntimeRun> {
    throw new Error("not supported");
  }
  async sendInput(): Promise<void> {}
  async cancel(_runId: string): Promise<void> {}
  async deleteSession(): Promise<void> {}
  async dispose(): Promise<void> {}
}

describe("数据迁移：从线上库的备份导入", () => {
  it("先看预览，再导入：项目、机构、投资人、对接记录、文件、分发记录都进来了", async () => {
    const file = join(dir, "hkcap.sql");
    writeFileSync(file, SQL);
    const service = new FaSourceImportService(test.db, test.sqlite, () => new Date("2026-11-27T03:00:00Z"));

    const preview = await service.preview(file);
    expect(preview.problem).toBeUndefined();
    expect(preview.tables.find((table) => table.name === "deals")?.rows).toBe(1);
    expect(preview.tables.find((table) => table.name === "investment_events")?.rows).toBe(1);
    expect(preview.tables.find((table) => table.name === "investment_event_rounds")?.rows).toBe(2);

    const result = await service.run(file);
    expect(result.projects).toBe(1);
    expect(result.firms).toBe(1);
    expect(result.contacts).toBe(1);
    expect(result.tracklog).toBe(1);
    expect(result.documents).toBe(1);
    expect(result.watermarkLogs).toBe(1);
    expect(result.investmentEvents).toBe(1);
    // 第二条融资记录所属的公司不在备份里，跳过。
    expect(result.investmentEventRounds).toBe(1);
    expect(counts("fa_investment_events")).toBe(1);
    expect(counts("fa_investment_event_rounds")).toBe(1);
    const round = test.db.get(sql`select investor_firms, fa_info from fa_investment_event_rounds`) as { investor_firms: string; fa_info: string };
    expect(JSON.parse(round.investor_firms)).toEqual([{ id: FIRM, name: "测试资本" }]);
    expect(JSON.parse(round.fa_info)).toEqual(["本机构"]);
    expect(counts("fa_projects")).toBe(1);
    expect(counts("fa_investment_firms")).toBe(1);
    expect(counts("fa_investor_contacts")).toBe(1);

    // 旧模型的交易表也补了；旧接触记录表不补，对接记录只认新表。
    expect(counts("fa_deals")).toBe(1);
    expect(counts("fa_engagements")).toBe(0);

    // 房间：项目、机构、人物各一个。
    const rooms = test.db.all(sql`select kind, count(*) c from rooms group by kind order by kind`) as Array<{ kind: string; c: number }>;
    expect(rooms.map((row) => `${row.kind}:${String(row.c)}`)).toContain("项目:1");
    expect(rooms.map((row) => `${row.kind}:${String(row.c)}`)).toContain("机构:1");
    // 项目房间的建档时间照源库抄（备份里是 2026-01-01 +08），不写成导入那一刻：侧栏的“第 N 天”从它算。
    const projectRoom = test.db.get(sql`select created_at from rooms where kind = '项目'`) as { created_at: string };
    expect(new Date(projectRoom.created_at).toISOString()).toBe("2025-12-31T16:00:00.000Z");
  });

  it("同事：账号编号照抄备份，没填姓名的也导进来；重导时已有的行跟着更新", async () => {
    const profiles = test.db.all(sql`select id, user_id, chinese_name from fa_profiles order by id`) as Array<Record<string, string>>
    const named = profiles.find((row) => row.id === "dddddddd-dddd-4ddd-8ddd-dddddddddddd")
    expect(named?.user_id).toBe("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee")
    expect(named?.chinese_name).toBe("测试同事")
    // 没填姓名的那位也进来了
    expect(profiles.some((row) => row.id === "ffffffff-ffff-4fff-8fff-ffffffffffff")).toBe(true)
    // 再导一次：不会多出人
    const before = profiles.length
    const again = await new FaSourceImportService(test.db, test.sqlite).run(join(dir, "hkcap.sql"))
    expect(again.profiles).toBe(0)
    expect((test.db.get(sql`select count(*) c from fa_profiles`) as { c: number }).c).toBe(before)
  })

  it("本地当前用户：导入以后还是应用自己建的那一行，同事表里最早的是线上账号；导进来的行都记在他名下；他是超级管理员", async () => {
    const profiles = test.db.all(sql`select id, user_id from fa_profiles`) as Array<{ id: string; user_id: string }>
    const local = profiles.find((row) => row.id === row.user_id)
    expect(profiles).toHaveLength(3)
    expect(local).toBeDefined()
    localActorId = local!.id
    // 线上账号的创建时间更早（2026-01-01），本地当前用户是导入时建的（2026-11-27）。
    expect(String((test.db.get(sql`select id from fa_profiles order by created_at, id limit 1`) as { id: string }).id)).not.toBe(localActorId)
    expect(actorOf(raw()).id).toBe(localActorId)
    expect(actorOf(raw()).superAdmin).toBe(true)
    for (const table of ["fa_projects", "fa_investment_firms", "fa_investor_contacts", "fa_deal_tracklog", "fa_deal_progress", "fa_deal_todos"]) {
      expect(test.db.all(sql`select distinct created_by from ${sql.identifier(table)}`), table).toEqual([{ created_by: localActorId }])
    }
  })

  it("重导一次：新进来的行还记在本地当前用户名下，不是记在同事表里最早的那位线上账号名下", async () => {
    const file = join(dir, "hkcap-with-closing.sql")
    writeFileSync(file, SQL_WITH_CLOSING)
    const again = await new FaSourceImportService(test.db, test.sqlite, () => new Date("2026-11-28T03:00:00Z")).run(file)
    expect(again.closings).toBe(1)
    expect(test.db.get(sql`select created_by, updated_by from fa_deal_closings where id = ${CLOSING}`)).toEqual({ created_by: localActorId, updated_by: localActorId })
    expect(actorOf(raw()).id).toBe(localActorId)
  })

  it("导入以后再启动：导进来的项目在界面的房间表里补上一行；补数据不报错，不另抄接触记录", () => {
    // 导入只在知识库登记了房间。界面的房间表里没有这一行，在这个项目里就发不出话。
    expect(uiRoom(test.db, PROJECT)).toBeUndefined();
    expect(ensureFaLocalData(test.db, new Date("2026-11-28T03:00:00Z"))).toEqual({ projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0, rooms: 1 });
    expect(uiRoom(test.db, PROJECT)).toMatchObject({ title: "测试项目", kind: "项目", lifecycle: "active", deletedAt: null });
    expect(counts("fa_deal_tracklog")).toBe(1);
    // 再启动一次也不变。
    expect(ensureFaLocalData(test.db, new Date("2026-11-28T03:00:01Z"))).toEqual({ projects: 0, progress: 0, firms: 0, contacts: 0, tracklog: 0, rooms: 0 });
    expect(counts("fa_deal_tracklog")).toBe(1);
  });

  it("项目对话每一轮都带着项目：界面房间里没有这个项目时被拒，补上以后发得出去", async () => {
    const fresh = createFaWorkbenchDb();
    const agent = new AgentService(
      fresh.db,
      new DoneRuntime(),
      new AgentEventBroker(),
      undefined,
      new ContextRoomService(fresh.db),
      { validateActiveDocumentContext: (context) => context },
    );
    try {
      const file = join(dir, "hkcap-rooms.sql");
      writeFileSync(file, SQL);
      await new FaSourceImportService(fresh.db, fresh.sqlite).run(file);
      const before = agent.createSession({ pageLabel: "FA 项目", roomId: PROJECT });
      await expect(agent.startRun(before.id, { prompt: "帮我做个BP", idempotencyKey: "run-before", context: { selectedRoomId: PROJECT } }))
        .rejects.toThrow("agent_room_not_available");

      ensureFaLocalData(fresh.db);
      const session = agent.createSession({ pageLabel: "FA 项目", roomId: PROJECT });
      const run = await agent.startRun(session.id, { prompt: "帮我做个BP", idempotencyKey: "run-after", context: { selectedRoomId: PROJECT } });
      expect(run.roomId).toBe(PROJECT);
      expect(run.status).toBe("accepted");
    } finally {
      await agent.dispose();
      fresh.cleanup();
    }
  });

  it("从设置页导入：导完就补上界面房间，不用等重启", async () => {
    const fresh = createFaWorkbenchDb();
    const app = Fastify();
    try {
      await app.register(faSourceImportRoutes(fresh.db, { sqlite: fresh.sqlite }));
      const file = join(dir, "hkcap-route.sql");
      writeFileSync(file, SQL);
      const response = await app.inject({ method: "POST", url: "/v1/fa/source-import/run", payload: { path: file } });
      expect(response.statusCode).toBe(200);
      expect(uiRoom(fresh.db, PROJECT)).toMatchObject({ title: "测试项目", kind: "项目", lifecycle: "active" });
    } finally {
      await app.close();
      fresh.cleanup();
    }
  });

  it("线上版触发器的事补上了：分发了 Teaser 就打勾，待推荐变了已推荐", async () => {
    const tracklog = test.db.get(sql`select teaser_sent, teaser_sent_at, follow_status from fa_deal_tracklog where id = ${TRACK}`) as
      | { teaser_sent: number; teaser_sent_at: number | null; follow_status: string }
      | undefined;
    expect(tracklog?.teaser_sent).toBe(1);
    expect(tracklog?.teaser_sent_at).not.toBeNull();
    expect(tracklog?.follow_status).toBe("已推荐");
  });

  it("选项合进来了，带客户机构名的值换成了中性的叫法", async () => {
    // 本地有自己的预置（五种中性的叫法）；线上库多出来的标签照收，带客户机构名的那两个值不进选项表。
    const options = test.db.all(sql`select label from fa_custom_options where category = 'meeting_type' order by sort_order`) as Array<{ label: string }>;
    expect(options.map((row) => row.label)).toContain("投资人约见公司");
    const mapped = test.db.all(sql`select meeting_type from fa_calendar_events`) as Array<{ meeting_type: string }>;
    expect(mapped.every((row) => !row.meeting_type.startsWith("谦恒"))).toBe(true);
    const phase = test.db.get(sql`select phase from fa_deal_progress where deal_id = ${PROJECT}`) as { phase: string };
    expect(phase.phase).toBe("管理层访谈");
  });

  it("再导一次不多写；上一次导入也查得到", async () => {
    const file = join(dir, "hkcap.sql");
    const service = new FaSourceImportService(test.db, test.sqlite, () => new Date("2026-11-27T03:00:00Z"));
    const again = await service.run(file);
    expect(again.projects).toBe(0);
    expect(again.tracklog).toBe(0);
    expect(counts("fa_projects")).toBe(1);
    expect(counts("fa_deal_tracklog")).toBe(1);
    // 流水里有一次导进了 1 个项目（后面的重导是 0 行）。
    const flows = test.db.all(sql`select result from fa_source_imports`) as Array<{ result: string }>
    expect(flows.some((row) => (JSON.parse(row.result) as { projects: number }).projects === 1)).toBe(true);
    expect(service.lastImport()?.fileName).toBe("hkcap.sql");
  });

  it("删掉的机构、投资人重导时会补回来，但不连已经跟着收起的房间；没删过的照旧连着", async () => {
    const file = join(dir, "hkcap-extra.sql");
    writeFileSync(file, SQL_WITH_EXTRA);
    const service = new FaSourceImportService(test.db, test.sqlite, () => new Date("2026-11-27T03:00:00Z"));
    const data = new FaDataService(test.db, () => new Date("2026-11-27T03:00:00Z"));
    expect((await service.run(file)).firms).toBe(1);
    expect(data.get("investment_firms", EXTRA_FIRM).room_id).toBe(EXTRA_FIRM);
    expect(data.get("investor_contacts", EXTRA_CONTACT).room_id).toBe(EXTRA_CONTACT);

    // 导过备份，本地当前用户是超级管理员：删得掉。房间跟着收起。
    data.remove("investment_firms", EXTRA_FIRM);
    data.remove("investor_contacts", EXTRA_CONTACT);
    const retired = (id: string): boolean => (test.db.get(sql`select deleted_at from rooms where id = ${id}`) as { deleted_at: number | null }).deleted_at !== null;
    expect(retired(EXTRA_FIRM) && retired(EXTRA_CONTACT)).toBe(true);

    // 重导：删掉的两行补回来。房间还是收起的，所以不再连房间，界面上不会出现点不开的“机构页”。
    const again = await service.run(file);
    expect(again.firms).toBe(1);
    expect(again.contacts).toBe(1);
    expect(data.get("investment_firms", EXTRA_FIRM)).toMatchObject({ org_name: "备选资本", room_id: null });
    expect(data.get("investor_contacts", EXTRA_CONTACT)).toMatchObject({ name: "另一位投资人", firm_id: EXTRA_FIRM, room_id: null });
    expect(retired(EXTRA_FIRM) && retired(EXTRA_CONTACT)).toBe(true);
    // 没删过的那家照旧连着它的房间。
    expect(data.get("investment_firms", FIRM).room_id).toBe(FIRM);
  });

  it("不是备份的文件：如实报错，不写数据", async () => {
    const file = join(dir, "random.sql");
    writeFileSync(file, "SELECT 1;\n");
    const service = new FaSourceImportService(test.db, test.sqlite);
    const preview = await service.preview(file);
    expect(preview.problem).toBeTruthy();
  });
});
