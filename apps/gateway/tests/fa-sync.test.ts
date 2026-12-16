import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFaDataDb, createProject, type FaDataDb } from "./fa-data-testkit.js";
import type { FaCloudClient } from "../src/modules/fa-sync/sync.js";
import type { FaRow } from "../src/modules/fa-data/rows.js";
import {
  adoptRemoteSelfRow,
  createFaSyncObserver,
  localToRemotePeople,
  mapLocalActorToRemote,
  mapPersonFields,
  pruneOffboardedProfiles,
  pullResource,
  pushOutbox,
  pushableOf,
} from "../src/modules/fa-sync/sync.js";


/**
 * FA 云端同步：写入进箱、推送、拉取、删除比对。
 * 云端用一个内存里的假服务：形状和 SaaS 的 /api/v1/fa 一样（列表分页、创建、修改、删除）。
 */

class FakeCloud implements FaCloudClient {
  readonly tables = new Map<string, Map<string, FaRow>>();
  readonly calls: string[] = [];
  failNext: Error | null = null;

  private table(resource: string): Map<string, FaRow> {
    let rows = this.tables.get(resource);
    if (!rows) { rows = new Map(); this.tables.set(resource, rows) }
    return rows;
  }

  seed(resource: string, row: FaRow): void {
    this.table(resource).set(String(row.id), row);
  }

  async list(resource: string, query: Record<string, string>): Promise<{ items: FaRow[]; total: number; page: number; pageSize: number }> {
    this.calls.push(`list:${resource}`);
    const all = [...this.table(resource).values()];
    const page = Number(query.page ?? "1");
    const pageSize = Number(query.pageSize ?? "2000");
    return { items: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
  }

  async create(resource: string, body: Record<string, unknown>): Promise<FaRow> {
    this.calls.push(`create:${resource}`);
    if (this.failNext) { const error = this.failNext; this.failNext = null; throw error }
    const id = String(body.id);
    if (this.table(resource).has(id)) throw Object.assign(new Error("exists"), { status: 409 });
    this.table(resource).set(id, body);
    return body;
  }

  async update(resource: string, id: string, body: Record<string, unknown>): Promise<FaRow> {
    this.calls.push(`update:${resource}`);
    if (!this.table(resource).has(id)) throw Object.assign(new Error("missing"), { status: 404 });
    const row = { ...this.table(resource).get(id), ...body };
    this.table(resource).set(id, row);
    return row;
  }

  async remove(resource: string, id: string): Promise<void> {
    this.calls.push(`remove:${resource}`);
    if (!this.table(resource).delete(id)) throw Object.assign(new Error("missing"), { status: 404 });
  }

  async get(resource: string, id: string): Promise<FaRow> {
    this.calls.push(`get:${resource}`);
    const row = this.table(resource).get(id);
    if (!row) throw Object.assign(new Error("missing"), { status: 404 });
    return row;
  }

  /* 原件按记录编号存：没补过原件的记录答 409，和云端的形状一致。 */
  readonly files = new Map<string, { buffer: Buffer; mime: string }>();

  async documentFile(id: string): Promise<{ buffer: Buffer; mime: string }> {
    this.calls.push(`documentFile:${id}`);
    const file = this.files.get(id);
    if (!file) throw Object.assign(new Error("这份文件的原件还没补到云端"), { status: 409 });
    return file;
  }

  /* 成员上传：记下来，和 documentFile 用同一份内存。 */
  async uploadDocumentFile(id: string, _fileName: string, buffer: Buffer): Promise<{ uploadId: string }> {
    this.calls.push(`uploadDocumentFile:${id}`);
    this.files.set(id, { buffer, mime: "application/pdf" });
    return { uploadId: `fa-deal-files/test/${id}` };
  }
}

let test: FaDataDb;
let cloud: FakeCloud;

beforeAll(() => { test = createFaDataDb() });
afterAll(() => { test.cleanup() });
beforeEach(() => { cloud = new FakeCloud() });

const observer = (): ReturnType<typeof createFaSyncObserver> => createFaSyncObserver(test.db);

describe("FA 云端同步：写入进箱", () => {
  it("人工新建进箱，同一行再改只留一条；规则的新增不进箱", () => {
    test.service.observeWrites(observer());
    const project = createProject(test, "room-sync-1", "同步一号");
    const todos = test.connection.prepare("select resource, record_id as recordId, action from fa_sync_outbox order by created_at").all() as Array<{ resource: string; recordId: string; action: string }>;
    expect(todos.some((row) => row.resource === "deals" && row.recordId === project.id && row.action === "create")).toBe(true);
    test.service.update("deals", String(project.id), { short_name: "同步一号改" });
    const after = test.connection.prepare("select action from fa_sync_outbox where resource = 'deals' and record_id = ?").get(project.id) as { action: string };
    // 新建后又改：动作留 create，推的时候一次建好。
    expect(after.action).toBe("create");
    // 规则的新增（建项目后自动进团队、自动建的日程）不进箱。
    const rules = test.connection.prepare("select count(*) as n from fa_sync_outbox where resource = 'deal_todos'").get() as { n: number };
    expect(rules.n).toBe(0);
  });

  it("没登录线上账号时也进箱：登录前写下的行要有得推，不能被整表拉取当成云端删掉的", async () => {
    // 网关启动早于桌面端交登录态：这时的写入也要进箱。
    test.service.observeWrites(createFaSyncObserver(test.db));
    const project = createProject(test, "room-sync-2", "登录前写下");
    const row = test.connection.prepare("select action from fa_sync_outbox where resource = 'deals' and record_id = ?").get(project.id) as { action: string } | undefined;
    expect(row?.action).toBe("create");
    // 登录态到了以后照常推出去，推完箱子清空。
    test.connection.prepare("update fa_profiles set user_id = 'remote-me' where id in (select value from gateway_metadata where key = 'fa_local_actor')").run();
    const result = await pushOutbox(test.db, cloud);
    expect(cloud.calls).toContain("create:deals");
    expect(result.failed).toBe(0);
    const left = test.connection.prepare("select count(*) as n from fa_sync_outbox where pushed_at is null").get() as { n: number };
    expect(left.n).toBe(0);
  });
});

describe("FA 云端同步：推送", () => {
  beforeEach(() => {
    // 本地当前用户当成已经推送过账号、拿到了云端编号：推送测试只看推送本身。
    test.connection.prepare("update fa_profiles set user_id = 'remote-me' where id in (select value from gateway_metadata where key = 'fa_local_actor')").run();
    test.connection.prepare("delete from fa_sync_outbox").run();
  });

  it("推完记 pushed_at；云端已经有这条的新建改成更新", async () => {
    test.service.observeWrites(observer());
    const project = createProject(test, "room-sync-3", "推送测试");
    cloud.seed("deals", { id: project.id, short_name: "云端已有" });
    const result = await pushOutbox(test.db, cloud);
    expect(result.failed).toBe(0);
    expect(result.pushed).toBeGreaterThan(0);
    expect(cloud.calls.some((call) => call === "create:deals")).toBe(true);
    expect(cloud.calls.some((call) => call === "update:deals")).toBe(true);
    const pending = (test.connection.prepare("select count(*) as n from fa_sync_outbox where pushed_at is null").get() as { n: number }).n;
    expect(pending).toBe(0);
    // 云端把 created_at / updated_at 当保护列，带上就整条 422：推送的一行不能带这两列。
    const pushed = cloud.tables.get("deals")?.get(String(project.id)) ?? {};
    expect(pushed).not.toHaveProperty("created_at");
    expect(pushed).not.toHaveProperty("updated_at");
  });

  it("云端删了的行本地还在改：算冲突，不推，箱子清掉，动态里留一句", async () => {
    test.service.observeWrites(observer());
    const project = createProject(test, "room-sync-4", "冲突测试");
    test.connection.prepare("update fa_sync_outbox set action = 'update' where resource = 'deals' and record_id = ?").run(project.id);
    const result = await pushOutbox(test.db, cloud);
    expect(result.failed).toBe(0);
    const log = test.connection.prepare("select count(*) as n from fa_ext_activity_log where resource = 'deals' and record_id = ? and evidence like '%云端已经删了%'").get(project.id) as { n: number };
    expect(log.n).toBe(1);
  });
});

describe("FA 云端同步：拉取", () => {
  it("选项表云端整表为准：产品预置不删，云端多出来的照收，顺序按产品清单排", async () => {
    const builtIn = (): string[] => (test.connection.prepare("select label from fa_custom_options where category = 'follow_status' order by sort_order").all() as Array<{ label: string }>).map((row) => row.label);
    expect(builtIn()).toContain("Hold");
    // 云端第一轮空表：产品预置一个都不删，跟进状态还能写。
    const empty = await pullResource(test.db, cloud, "custom_options");
    expect(empty.error).toBeUndefined();
    expect(builtIn()).toContain("Pass");
    const firm = test.service.create("investment_firms", { org_name: "云端同步下的机构" });
    const project = createProject(test, "room-sync-options", "选项同步");
    const log = test.service.create("deal_tracklog", { deal_id: project.id, firm_id: firm.id, follow_status: "待推荐" });
    const updated = test.service.update("deal_tracklog", String(log.id), { follow_status: "Hold" });
    expect(updated.follow_status).toBe("Hold");
    // 云端第二轮带上了自己的一套值：产品预置留在前面按产品顺序排，云端多出来的接在后面。
    cloud.seed("custom_options", { id: "opt-cloud-1", category: "follow_status", label: "云端自定状态", sort_order: 0 });
    const second = await pullResource(test.db, cloud, "custom_options");
    expect(second.removed).toBe(0);
    expect(builtIn().slice(0, 9)).toEqual(["已交割", "三方尽调中", "持续跟进中", "已路演", "待路演", "已推荐", "待推荐", "Hold", "Pass"]);
    expect(builtIn()).toContain("云端自定状态");
  });

  it("云端的行写进本地；云端删掉的本地行跟进删除", async () => {
    cloud.seed("deals", { id: "deal-cloud-1", short_name: "云端项目", status: "Leads", room_id: null });
    const first = await pullResource(test.db, cloud, "deals");
    expect(first.upserted).toBe(1);
    expect(first.removed).toBe(0);
    const local = test.connection.prepare("select short_name as shortName, room_id as roomId from fa_projects where id = 'deal-cloud-1'").get() as { shortName: string; roomId: string } | undefined;
    expect(local?.shortName).toBe("云端项目");
    // 云端没有 room_id，本地给一个稳定的房间编号。
    expect(local?.roomId).toBe("fa-deal-deal-cloud-1");

    cloud.tables.get("deals")!.delete("deal-cloud-1");
    const second = await pullResource(test.db, cloud, "deals");
    // 前面的用例在本地建过项目，当时云端还没有：这一轮都以云端为准清掉，至少删掉了云端刚删的那一条。
    expect(second.removed).toBeGreaterThanOrEqual(1);
    expect(test.connection.prepare("select 1 from fa_projects where id = 'deal-cloud-1'").get()).toBeUndefined();
  });

  it("拉取不把本地待推送的行删掉", async () => {
    test.service.observeWrites(observer());
    const project = createProject(test, "room-sync-5", "待推送");
    await pullResource(test.db, cloud, "deals");
    expect(test.connection.prepare("select 1 from fa_projects where id = ?").get(project.id)).toBeDefined();
  });

  it("拉取不把本地还没推上去的修改覆盖掉", async () => {
    test.service.observeWrites(observer());
    const project = createProject(test, "room-sync-6", "本地新名字");
    // 云端还是旧名字，本地这次改名还在箱里没推上去。
    cloud.seed("deals", { id: project.id, short_name: "云端旧名字", status: "Leads" });
    await pullResource(test.db, cloud, "deals");
    const local = test.connection.prepare("select short_name as shortName from fa_projects where id = ?").get(project.id) as { shortName: string };
    expect(local.shortName).toBe("本地新名字");
  });

  it("自动待办云端不认识时留在本地，不跟“云端为准”删；别处删掉的待办照旧跟进删除", async () => {
    const project = createProject(test, "room-sync-auto", "自动待办不被删");
    const dealId = String(project.id);
    // 先有一轮同步状态：这一轮起，云端没有的本地行会被当成云端删掉的。
    await pullResource(test.db, cloud, "deal_todos");
    const auto = test.service.create("deal_todos", {
      deal_id: dealId, title: "补齐数据室清单", description: "按项目概览的下一步自动建成：补齐数据室清单", deadline: new Date().toISOString(),
    });
    // 云端整表里没有它（项目在云端还没建、或者云端不认这种写法）：本地留着。
    const pulled = await pullResource(test.db, cloud, "deal_todos");
    expect(pulled.error).toBeUndefined();
    expect(test.connection.prepare("select 1 from fa_deal_todos where id = ?").get(auto.id)).toBeDefined();
    // 核实过一次（云端说找不到）之后，下一轮不再每轮去问。
    const before = cloud.calls.filter((call) => call === "get:deal_todos").length;
    await pullResource(test.db, cloud, "deal_todos");
    expect(cloud.calls.filter((call) => call === "get:deal_todos").length).toBe(before);
    // 人自己建、云端也有的待办照旧：云端删了，本地跟着删。先清箱子，否则这条算“还在等推送”、拉取不覆盖。
    const manual = test.service.create("deal_todos", { deal_id: dealId, title: "手动建的", deadline: new Date().toISOString() });
    test.connection.prepare("delete from fa_sync_outbox").run();
    cloud.seed("deal_todos", { id: manual.id, deal_id: dealId, title: "手动建的", completed: false });
    await pullResource(test.db, cloud, "deal_todos");
    expect(test.connection.prepare("select 1 from fa_deal_todos where id = ?").get(manual.id)).toBeDefined();
    cloud.tables.get("deal_todos")!.delete(String(manual.id));
    await pullResource(test.db, cloud, "deal_todos");
    expect(test.connection.prepare("select 1 from fa_deal_todos where id = ?").get(manual.id)).toBeUndefined();
    expect(test.connection.prepare("select 1 from fa_deal_todos where id = ?").get(auto.id)).toBeDefined();
  });

  it("整表拉下来的行写进动态，但不进箱、不会再推回云端", async () => {
    // 先有一轮同步状态：否则“从来没同步过”的规则会跳过删行比对，走不到真实写入那一步。
    await pullResource(test.db, cloud, "deals");
    cloud.seed("deals", { id: "11111111-2222-4333-8444-555555555555", short_name: "云端项目", status: "Leads" });
    const pulled = await pullResource(test.db, cloud, "deals", undefined, test.service);
    expect(pulled.upserted).toBe(1);
    // 拉下来的新建记一条动态（来源记规则以外的一种也行，重点是记下了）。
    const activity = test.connection.prepare("select source from fa_ext_activity_log where resource = 'deals' and record_id = '11111111-2222-4333-8444-555555555555' and action = 'create'").get() as { source: string } | undefined;
    expect(activity).toBeDefined();
    expect(activity?.source).toBe("human");
    // 观察点挂着也不进箱：不然下一轮把云端自己的行又推回去。
    test.service.observeWrites(observer());
    const repeat = await pullResource(test.db, cloud, "deals", undefined, test.service);
    expect(repeat.upserted).toBe(0);
    const outbox = test.connection.prepare("select count(*) as n from fa_sync_outbox where resource = 'deals'").get() as { n: number };
    expect(outbox.n).toBe(0);
    // 无字段变化的重复拉取不写空 update 动态。
    const emptyUpdates = test.connection.prepare("select count(*) as n from fa_ext_activity_log where resource = 'deals' and record_id = '11111111-2222-4333-8444-555555555555' and action = 'update'").get() as { n: number };
    expect(emptyUpdates.n).toBe(0);
  });

  it("金额过一次云端不变：本地库里万元，推上去万元，拉回来还是万元，接口读出来是元", async () => {
    const project = createProject(test, "room-sync-money", "金额往返");
    const dealId = String(project.id);
    // 先清掉库里其它行等推送的金额改动，这一轮只核对这一条。
    test.connection.prepare("delete from fa_sync_outbox").run();
    test.service.observeWrites(observer());
    test.service.update("deals", dealId, { estimated_funding_min: 10_000_000 });
    // 云端已经有一行旧版本：这次推送走修改。
    cloud.seed("deals", { id: dealId, short_name: "金额往返", status: "Leads", estimated_funding_min: 500, updated_at: "2026-01-01T00:00:00.000Z" });
    const result = await pushOutbox(test.db, cloud);
    expect(result.failed).toBe(0);
    // 云端收到的仍是万元。
    expect(cloud.tables.get("deals")!.get(dealId)?.estimated_funding_min).toBe(1000);
    // 云端改成 2000 万，拉回来落库还是 2000，接口上是 2000 万元。
    cloud.tables.get("deals")!.set(dealId, { ...cloud.tables.get("deals")!.get(dealId)!, estimated_funding_min: 2000, updated_at: "2026-12-04T12:00:00.000Z" });
    const pulled = await pullResource(test.db, cloud, "deals");
    expect(pulled.error).toBeUndefined();
    // 拉取按云端为准：云端没有的项目这一轮会删掉，这个项目在云端有，不会被删。
    const raw = test.connection.prepare("select estimated_funding_min as v from fa_projects where id = ?").get(dealId) as { v: number } | undefined;
    expect(raw?.v).toBe(2000);
    expect(test.service.get("deals", dealId).estimated_funding_min).toBe(20_000_000);
  });

  it("在职目录把离职成员标成不在职，档案行留着；一个都对不上时不动", () => {
    const insert = (id: string, userId: string): void => {
      test.connection.prepare("insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at) values (?, ?, '同事', 0, 0)").run(id, userId);
    };
    const inDirectory = (id: string): number | undefined => (test.connection.prepare("select in_directory from fa_profiles where id = ?").get(id) as { in_directory: number } | undefined)?.in_directory;
    insert("profile-active", "user-active");
    insert("profile-gone", "user-gone");
    // 云端还没导入成员（空目录）：什么都不改。
    expect(pruneOffboardedProfiles(test.db as never, [])).toBe(0);
    expect(inDirectory("profile-gone")).toBe(1);
    // 目录一个都对不上：也不改，不猜。
    expect(pruneOffboardedProfiles(test.db as never, [{ userId: "user-other" }])).toBe(0);
    expect(inDirectory("profile-gone")).toBe(1);
    // 对得上：名单以外的人标成不在职，行照留，名字还查得到。
    expect(pruneOffboardedProfiles(test.db as never, [{ userId: "user-active" }])).toBe(2);
    expect(inDirectory("profile-gone")).toBe(0);
    expect(inDirectory("profile-active")).toBe(1);
    expect(test.connection.prepare("select chinese_name from fa_profiles where id = 'profile-gone'").get()).toBeDefined();
    // 再次录用：目录里又出现，标记恢复。
    expect(pruneOffboardedProfiles(test.db as never, [{ userId: "user-active" }, { userId: "user-gone" }])).toBe(2);
    expect(inDirectory("profile-gone")).toBe(1);
  });
});
describe("FA 云端同步：人员编号换成云端编号", () => {
  it("推送前把本地人员编号换成云端编号；换不了的行留到下一轮；tenant_id 永不推送", async () => {
    const insertProfile = (id: string, userId: string, name: string): void => {
      test.connection.prepare("insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at) values (?, ?, ?, 0, 0)").run(id, userId, name);
    };
    insertProfile("profile-local-new", "profile-local-new", "本地新同事");
    insertProfile("profile-imported", "remote-imported", "导入的同事");
    test.connection.prepare("insert into fa_projects (id, room_id, short_name, status, deal_owner, team_members, created_at, updated_at) values ('deal-people', 'room-people', '带人的项目', 'Leads', 'profile-local-new', '[\"remote-imported\"]', 0, 0)").run();

    // 本地当前用户还没有云端编号：这一行推不了，留在箱里。
    const blocked = mapPersonFields({ deal_owner: "profile-local-new", team_members: [] }, localToRemotePeople(test.db as never));
    expect(blocked).toBeNull();

    // 账号建好以后，对照表里有云端编号：能推了，人列都换成云端编号。
    test.connection.prepare("insert into fa_sync_account_map (local_id, remote_id, email, created_at) values ('profile-local-new', 'remote-new', null, 0)").run();
    const mapped = mapPersonFields({ deal_owner: "profile-local-new", team_members: ["profile-local-new", "remote-imported"] }, localToRemotePeople(test.db as never));
    expect(mapped).toEqual({ deal_owner: "remote-new", team_members: ["remote-new", "remote-imported"] });
    // tenant_id 不是资源列，客户端永远不推（带上去服务端创建会失败）。
    expect(pushableOf("deals", { id: "x", short_name: "x", tenant_id: "t-1", room_id: "r-1" })).toEqual({ id: "x", short_name: "x" });
  });
});

describe("FA 云端同步：登录人对上云端账号", () => {
  it("登录账号对上云端编号；云端的人员档案下来以后本地当前用户换成那一行，旧的自建行删掉", async () => {
    const self = (test.connection.prepare("select value from gateway_metadata where key = 'fa_local_actor'").get() as { value: string }).value;
    // 前面的用例把“我”记成了 remote-me：这里重新起一个没有云端编号的本地账号，单独核对这条路径。
    test.connection.prepare("delete from fa_sync_account_map").run();
    test.connection.prepare("update fa_profiles set user_id = id where id = ?").run(self);
    test.connection.prepare("insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at) values ('local-fresh', 'local-fresh', '本地新账号', 0, 0)").run();
    expect(localToRemotePeople(test.db as never).has('local-fresh')).toBe(false);
    // 首推前：本地当前用户还没有云端编号，带“我”的行换不出来。
    expect(mapPersonFields({ deal_owner: self, team_members: [] }, localToRemotePeople(test.db as never))).toBeNull();
    mapLocalActorToRemote(test.db as never, "remote-liu");
    expect(mapPersonFields({ deal_owner: self, team_members: [self] }, localToRemotePeople(test.db as never)))
      .toEqual({ deal_owner: "remote-liu", team_members: ["remote-liu"] });

    // 云端的人员档案下来：那边“我”的那一行编号是云端账号编号。
    test.connection.prepare("insert into fa_profiles (id, user_id, chinese_name, created_at, updated_at) values ('remote-liu', 'remote-liu', '刘安麒', 0, 0)").run();
    expect(adoptRemoteSelfRow(test.db as never, "remote-liu")).toBe(true);
    const now = (test.connection.prepare("select value from gateway_metadata where key = 'fa_local_actor'").get() as { value: string }).value;
    expect(now).toBe("remote-liu");
    expect(test.connection.prepare("select 1 from fa_profiles where id = ?").get(self)).toBeUndefined();

    // 拉取删行时本地当前用户不删。
    cloud.seed("profiles", { id: "remote-liu", chinese_name: "刘安麒" });
    test.connection.prepare("insert into fa_sync_state (resource, last_full_sync_at) values ('profiles', 1)").run();
    await pullResource(test.db, cloud, "profiles");
    expect(test.connection.prepare("select 1 from fa_profiles where id = 'remote-liu'").get()).toBeDefined();
  });
});

describe("FA 云端同步：项目的房间", () => {
  it("同步下来的项目在知识库和界面各补一个房间，打开项目不再报找不到房间", async () => {
    cloud.seed("deals", { id: "deal-room-1", short_name: "云端带房间的项目", status: "Leads", room_id: null });
    await pullResource(test.db, cloud, "deals");
    const roomId = "fa-deal-deal-room-1";
    expect(test.connection.prepare("select 1 from rooms where id = ? and deleted_at is null").get(roomId)).toBeDefined();
    expect(test.connection.prepare("select title, kind from context_rooms where id = ?").get(roomId)).toMatchObject({ title: "云端带房间的项目", kind: "项目" });
    // 再拉一轮：房间还在，不会重复建。
    await pullResource(test.db, cloud, "deals");
    expect((test.connection.prepare("select count(*) n from context_rooms where id = ?").get(roomId) as { n: number }).n).toBe(1);
  });
});
