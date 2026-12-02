/**
 * FA 实体级语义关系（fa-industry-iteration 工作项一：语义关系自动抽取）。
 * 覆盖：llm.ts 关系解析（方向/类别校验、去重、上限）→ store 候选落库与
 * 指纹跳过 → 两端 Room 齐备即自动确认并投影房边（全自动）→ 启动补投 /
 * 过期引用刷新 → 驳回撤边 → 实体合并迁移。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { and, eq } from "drizzle-orm";
import { createDatabase } from "../src/infrastructure/database/client.js";
import {
  entities,
  faRelations,
  roomRelations,
  rooms,
} from "../src/infrastructure/database/schema.js";
import { FaRelationStore } from "../src/modules/knowledge/fa-relations.js";
import type { FaAutoConfirmedHook } from "../src/modules/knowledge/fa-relations.js";
import { RoomRelationRegistry } from "../src/modules/knowledge/room-relations.js";
import { parseExtractionResponse } from "../src/modules/knowledge/llm.js";
import type { GatewayDatabase } from "../src/infrastructure/database/client.js";

let root: string;
let db: GatewayDatabase;
let sqlite: ReturnType<typeof createDatabase>["sqlite"];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "fa-relations-test-"));
  const created = createDatabase(join(root, "gateway.sqlite"), resolve("drizzle"));
  db = created.db;
  sqlite = created.sqlite;
});

afterAll(async () => {
  sqlite.close();
  await rm(root, { recursive: true, force: true });
});

const silentLogger = { info: () => {}, warn: () => {} };
const store = (onAutoConfirmed?: FaAutoConfirmedHook) => {
  const instance = new FaRelationStore(db, silentLogger);
  instance.setAutoConfirmHook(onAutoConfirmed ?? null);
  return instance;
};

function seedEntity(id: string, name: string, kind: typeof entities.$inferInsert["kind"], roomId?: string) {
  const values: typeof entities.$inferInsert = {
    id, name, kind, status: roomId ? "room" : "weak", ...(roomId ? { roomId } : {}),
  };
  db.insert(entities).values(values).onConflictDoNothing().run();
}

function seedRoom(id: string, title: string, kind: string) {
  db.insert(rooms).values({ id, title, kind, origin: "user" }).onConflictDoNothing().run();
}

describe("parseExtractionResponse：FA 关系段", () => {
  const base = JSON.stringify({
    summary: "测试资料",
    entities: [
      { name: "沈屿", kind: "人物", salience: 0.9, evidence: "创始人沈屿" },
      { name: "星析科技", kind: "项目", salience: 1.0, evidence: "本项目围绕星析科技" },
      { name: "峰瑞远帆", kind: "机构", salience: 0.8, evidence: "峰瑞远帆领投" },
    ],
    facts: [],
  });

  it("解析合法关系：founder_of 带头衔与年份", () => {
    const result = parseExtractionResponse(`${base.slice(0, -1)},"relations":[
      {"type":"founder_of","subject":"沈屿","object":"星析科技","title":"CEO","from":2019,
       "evidence":"沈屿于2019年创立星析科技"}
    ]}`);
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0]).toMatchObject({
      type: "founder_of", subject: "沈屿", object: "星析科技",
      title: "CEO", from: 2019,
    });
  });

  it("方向反了丢弃：项目 founder_of 人物（subject 应为人物）", () => {
    const result = parseExtractionResponse(`${base.slice(0, -1)},"relations":[
      {"type":"founder_of","subject":"星析科技","object":"沈屿","evidence":"星析科技由沈屿创立"}
    ]}`);
    expect(result.relations).toHaveLength(0);
  });

  it("类别不符丢弃：机构 employed_by 机构（subject 应为人物）", () => {
    const result = parseExtractionResponse(`${base.slice(0, -1)},"relations":[
      {"type":"employed_by","subject":"峰瑞远帆","object":"星析科技","evidence":"无效组合"}
    ]}`);
    expect(result.relations).toHaveLength(0);
  });

  it("端点不在 entities 里丢弃：subject 未注册", () => {
    const result = parseExtractionResponse(`${base.slice(0, -1)},"relations":[
      {"type":"invested_in","subject":"峰瑞远帆","object":"棱镜检测","evidence":"不在实体表"}
    ]}`);
    expect(result.relations).toHaveLength(0);
  });

  it("同三元组去重；缺 evidence 丢弃；无 relations 段给空数组", () => {
    const dup = parseExtractionResponse(`${base.slice(0, -1)},"relations":[
      {"type":"employed_by","subject":"沈屿","object":"峰瑞远帆","evidence":"第一条"},
      {"type":"employed_by","subject":"沈屿","object":"峰瑞远帆","evidence":"重复"},
      {"type":"partner_of","subject":"沈屿","object":"星析科技","evidence":""}
    ]}`);
    expect(dup.relations).toHaveLength(1);
    expect(dup.relations[0]!.evidence).toBe("第一条");

    const none = parseExtractionResponse(base);
    expect(none.relations).toEqual([]);
  });
});

describe("FaRelationStore：候选 → 自动投影（全自动）", () => {
  it("候选落库与指纹跳过；两端未晋升 → pending 不投影", () => {
    seedEntity("ent-shen", "沈屿", "人物");
    seedEntity("ent-xingxi", "星析科技", "项目");
    const s = store();
    const inserted = s.ingestCandidates([
      { type: "founder_of", subjectEntityId: "ent-shen", objectEntityId: "ent-xingxi", title: "CEO", fromYear: 2019,
        sourceKind: "file", sourceId: "src-1", evidence: "沈屿于2019年创立星析科技" },
    ]);
    expect(inserted).toBe(1);
    // 同三元组重放：跳过
    const again = s.ingestCandidates([
      { type: "founder_of", subjectEntityId: "ent-shen", objectEntityId: "ent-xingxi", evidence: "重复陈述" },
    ]);
    expect(again).toBe(0);
    const pending = s.list("pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]!.subjectName).toBe("沈屿");
    expect(pending[0]!.objectName).toBe("星析科技");
    expect(pending[0]!.roomRelationId).toBeNull();
  });

  it("晋升回填凑齐两端 → 自动确认并投影类型化房边（无需人工 confirm）", () => {
    seedRoom("room-shen", "沈屿", "人物");
    seedRoom("room-xingxi", "星析科技", "项目");
    db.update(entities).set({ status: "room", roomId: "room-shen" }).where(eq(entities.id, "ent-shen")).run();
    db.update(entities).set({ status: "room", roomId: "room-xingxi" }).where(eq(entities.id, "ent-xingxi")).run();
    const s = store();
    // 只回填一端：仍不够
    s.backfillRoomIds("ent-shen", "room-shen");
    expect(s.list("pending")).toHaveLength(1);
    // 第二端到齐：自动确认 + 投影
    s.backfillRoomIds("ent-xingxi", "room-xingxi");
    const confirmed = s.list("confirmed").find((item) => item.type === "founder_of")!;
    expect(confirmed.status).toBe("confirmed");
    expect(confirmed.confirmedBy).toBe("auto");
    expect(confirmed.roomRelationId).toBeTruthy();
    expect(s.list("pending")).toHaveLength(0);

    const edge = db.select().from(roomRelations)
      .where(eq(roomRelations.id, confirmed.roomRelationId!)).get();
    expect(edge?.manualType).toBe("founder_of");
    // 方向：manualFrom（创始人）→ manualTo（项目）
    expect(edge?.manualFromRoomId).toBe("room-shen");
    expect(edge?.manualToRoomId).toBe("room-xingxi");
    expect(edge?.manualNote).toBe("沈屿于2019年创立星析科技");
  });

  it("候选插入时两端已是 Room → 落库即自动投影（投资方向：投资方 → 项目）", () => {
    seedEntity("ent-fengrui", "峰瑞远帆", "机构", "room-fengrui");
    seedRoom("room-fengrui", "峰瑞远帆", "机构");
    const autoConfirmed: string[] = [];
    const s = store((row) => { autoConfirmed.push(row.id); });
    const inserted = s.ingestCandidates([
      { type: "invested_in", subjectEntityId: "ent-fengrui", objectEntityId: "ent-xingxi",
        round: "B轮", role: "lead", evidence: "峰瑞远帆领投星析科技B轮" },
    ]);
    expect(inserted).toBe(1);
    const row = s.list("confirmed").find((item) => item.type === "invested_in")!;
    expect(row.status).toBe("confirmed");
    expect(row.roomRelationId).toBeTruthy();
    // 回调只在自动确认时触发一次
    expect(autoConfirmed).toEqual([row.id]);

    const edge = db.select().from(roomRelations)
      .where(eq(roomRelations.id, row.roomRelationId!)).get();
    expect(edge?.manualType).toBe("invested_in");
    expect(edge?.manualFromRoomId).toBe("room-fengrui");
    expect(edge?.manualToRoomId).toBe("room-xingxi");
  });

  it("dismiss：驳回已自动投影的关系 → 撤下房边（manual 槽位清空）", () => {
    const s = store();
    const row = s.list("confirmed").find((item) => item.type === "invested_in")!;
    const dismissed = s.dismiss(row.id);
    expect(dismissed?.status).toBe("dismissed");
    expect(dismissed?.roomRelationId).toBeNull();
    // 纯为投影建的行（无 auto 共现分）整行撤掉，不留永不上屏的死行
    const edge = db.select().from(roomRelations)
      .where(eq(roomRelations.id, row.roomRelationId!)).get();
    expect(edge?.manualType ?? null).toBeNull();
    // 另一条未被驳回的边仍在
    const kept = db.select().from(roomRelations)
      .where(eq(roomRelations.id, s.list("confirmed").find((item) => item.type === "founder_of")!.roomRelationId!)).get();
    expect(kept?.manualType).toBe("founder_of");
  });

  it("dismiss 共用行：投影落在既有 auto 共现行上时只清 manual 槽位，auto 分保留", () => {
    seedEntity("ent-caocai", "曹采", "人物", "room-caocai");
    seedRoom("room-caocai", "曹采", "人物");
    // 既有共现行（auto 分够阈值）
    db.insert(roomRelations).values({
      id: "rel-shared", roomAId: "room-caocai", roomBId: "room-xingxi",
      autoScore: 2.5, autoType: "shared_entity", strength: "medium",
    }).onConflictDoNothing().run();
    const s = store();
    s.ingestCandidates([
      { type: "employed_by", subjectEntityId: "ent-caocai", objectEntityId: "ent-xingxi",
        title: "CTO", evidence: "曹采任星析科技 CTO" },
    ]);
    const row = s.list("confirmed").find((item) => item.type === "employed_by")!;
    expect(row.roomRelationId).toBe("rel-shared");
    s.dismiss(row.id);
    const shared = db.select().from(roomRelations).where(eq(roomRelations.id, "rel-shared")).get();
    expect(shared).toBeDefined();
    expect(shared?.manualType).toBeNull();
    expect(shared?.autoScore).toBe(2.5);
  });

  it("dismiss：pending → dismissed，不再可确认", () => {
    seedEntity("ent-wang", "王铭", "人物");
    const s = store();
    s.ingestCandidates([
      { type: "introduced_by", subjectEntityId: "ent-xingxi", objectEntityId: "ent-wang",
        evidence: "王铭引荐了星析项目" },
    ]);
    const row = s.list("pending").find((item) => item.type === "introduced_by")!;
    const dismissed = s.dismiss(row.id);
    expect(dismissed?.status).toBe("dismissed");
    // 再确认幂等返回 dismissed 态
    const again = s.confirm(row.id, "tester");
    expect(again?.status).toBe("dismissed");
  });

  it("Room 图谱默认只出语义边：自动投影的 founder_of 可见，共现边隐藏", () => {
    // 一条纯共现自动边（无 manual 槽位），分够阈值
    db.insert(roomRelations).values({
      id: "rel-cooccur", roomAId: "room-shen", roomBId: "room-fengrui",
      autoScore: 3.5, autoType: "shared_entity", strength: "strong",
    }).onConflictDoNothing().run();
    const graph = new RoomRelationRegistry(db).graph("active");
    const edgeTypes = graph.edges.map((edge) => edge.type).sort();
    // founder_of + invested_in（dismiss 后 invested_in 已撤边）→ 只剩 founder_of
    expect(edgeTypes).toEqual(["founder_of"]);
    // includeAuto 诊断视图恢复旧行为（含共现边：rel-cooccur + rel-shared）
    const full = new RoomRelationRegistry(db).graph("active", { includeAuto: true });
    expect(full.edges.map((edge) => edge.type).sort()).toEqual(["founder_of", "shared_entity", "shared_entity"]);
  });

  it("projectAllReady：存量「两端齐备仍 pending」行启动补投；dismissed 不复活", () => {
    // 造一条历史行：模拟自动投影上线前已 backfill 过 roomId 的 pending 行
    seedEntity("ent-legacy-a", "历史人物甲", "人物", "room-legacy-a");
    seedEntity("ent-legacy-b", "历史项目乙", "项目", "room-legacy-b");
    seedRoom("room-legacy-a", "历史人物甲", "人物");
    seedRoom("room-legacy-b", "历史项目乙", "项目");
    db.insert(faRelations).values({
      id: "farel-legacy", type: "founder_of",
      subjectEntityId: "ent-legacy-a", objectEntityId: "ent-legacy-b",
      subjectRoomId: "room-legacy-a", objectRoomId: "room-legacy-b",
      status: "pending", createdAt: new Date(), updatedAt: new Date(),
    }).run();
    // 一条 dismissed 的两端齐备行：终态，不应被补投复活
    db.insert(faRelations).values({
      id: "farel-legacy-dismissed", type: "employed_by",
      subjectEntityId: "ent-legacy-a", objectEntityId: "ent-legacy-b",
      subjectRoomId: "room-legacy-a", objectRoomId: "room-legacy-b",
      status: "dismissed", createdAt: new Date(), updatedAt: new Date(),
    }).run();
    const s = store();
    const projected = s.projectAllReady();
    // 本用例新造 1 条 + 之前「pending & 一端未晋升」的 introduced_by 仍缺一端不计
    expect(projected).toBe(1);
    const healed = s.listByIds(["farel-legacy"])[0]!;
    expect(healed.status).toBe("confirmed");
    expect(healed.confirmedBy).toBe("auto");
    expect(healed.roomRelationId).toBeTruthy();
    expect(s.listByIds(["farel-legacy-dismissed"])[0]!.status).toBe("dismissed");
    expect(s.listByIds(["farel-legacy-dismissed"])[0]!.roomRelationId).toBeNull();
    // 幂等：再跑一次无新增
    expect(s.projectAllReady()).toBe(0);
  });

  it("projectAllReady：行上 room 引用过期（指向已合并旧 Room）→ 以 entities 为准刷新并跟随合并链", () => {
    seedEntity("ent-person-x", "人物丙", "人物", "room-person-x");
    seedEntity("ent-proj-y", "项目丁", "项目", "room-proj-y-canonical");
    seedRoom("room-person-x", "人物丙", "人物");
    seedRoom("room-proj-y-canonical", "项目丁", "项目");
    // 历史行：object_room_id 指向已合并的旧 Room（非空但非 active）
    db.insert(faRelations).values({
      id: "farel-stale", type: "founder_of",
      subjectEntityId: "ent-person-x", objectEntityId: "ent-proj-y",
      subjectRoomId: "room-person-x", objectRoomId: "room-proj-y-merged",
      status: "pending", createdAt: new Date(), updatedAt: new Date(),
    }).run();
    const s = store();
    // 模拟 KnowledgeService.canonicalRoomId：旧 id → canonical
    const resolve = (id: string) => (id === "room-proj-y-merged" ? "room-proj-y-canonical" : id);
    expect(s.projectAllReady(resolve)).toBe(1);
    const healed = s.listByIds(["farel-stale"])[0]!;
    expect(healed.objectRoomId).toBe("room-proj-y-canonical");
    expect(healed.status).toBe("confirmed");
    const edge = db.select().from(roomRelations).where(eq(roomRelations.id, healed.roomRelationId!)).get();
    expect(edge?.manualType).toBe("founder_of");
    expect(edge?.manualToRoomId).toBe("room-proj-y-canonical");
  });

  it("rewriteEntity：实体合并迁移行，撞唯一索引删除", () => {
    seedEntity("ent-shen-dup", "沈屿（重复）", "人物");
    const s = store();
    s.ingestCandidates([
      { type: "introduced_by", subjectEntityId: "ent-xingxi", objectEntityId: "ent-shen-dup",
        evidence: "重复实体上的介绍关系" },
    ]);
    // 合并 dup → 正身：该行应改指 ent-shen，与既有 introduced_by(xingxi→shen) 撞索引 → 删除
    s.rewriteEntity("ent-shen-dup", "ent-shen");
    const rows = db.select().from(faRelations)
      .where(eq(faRelations.objectEntityId, "ent-shen-dup")).all();
    expect(rows).toHaveLength(0);
    // 正身行仍在（此前 dismissed 的那条）
    const kept = db.select().from(faRelations)
      .where(and(
        eq(faRelations.type, "introduced_by"),
        eq(faRelations.objectEntityId, "ent-shen"),
      )).all();
    expect(kept).toHaveLength(1);
  });
});
