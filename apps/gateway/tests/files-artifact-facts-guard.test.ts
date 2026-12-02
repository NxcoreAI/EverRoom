/**
 * 产物回流污染守卫（fa-ts-eval 2026-11-23 发现）。
 *
 * 事故：Agent 生成的 TS docx 走 room 管线被抽成 room_entity_facts，其中算术错误
 * "持股 10.00%"（实为 11.11%）被标 grade=fact——而同 Room 真实材料的事实全是 opinion。
 * 下一次 Agent 读 Room 上下文就把它当已确认事实：自我背书的闭环。
 *
 * 三层防御，本文件逐层断言：
 *   L1 纯函数  effectiveIngestPipelines：产物来源 → room/wiki 强制关
 *   L2 写入    importFileStream(agent-generated) 的 job payload 不含 room:true
 *   L3 读取    Room 上下文 / Room 详情事实 / FA 会前简报 三处读点剔除产物来源的 fact
 *              且真实来源（everroom-doc / reality-event / 普通文件）不受影响
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createDatabase, type DatabaseClient, type GatewayDatabase } from "../src/infrastructure/database/client.js";
import {
  contextRooms,
  fileBlobs,
  fileEntries,
  fileVersions,
  jobs,
  roomEntityFacts,
  rooms,
} from "../src/infrastructure/database/schema.js";
import {
  ARTIFACT_SOURCE_KINDS,
  effectiveIngestPipelines,
  notFromArtifactFile,
} from "../src/modules/files/file-kind.js";
import { buildRoomContextDigest } from "../src/modules/context-rooms/room-context-digest.js";
import { ContextRoomService } from "../src/modules/context-rooms/service.js";
import { buildMeetingBrief } from "../src/modules/fa-archive/brief.js";

const temporaryDirectories: string[] = [];
const databases: DatabaseClient[] = [];

async function setup(): Promise<DatabaseClient> {
  const dir = await mkdtemp(join(tmpdir(), "nxcore-artifact-facts-guard-"));
  temporaryDirectories.push(dir);
  const database = createDatabase(join(dir, "gateway.sqlite"), resolve("drizzle"));
  databases.push(database);
  return database;
}

afterEach(async () => {
  for (const database of databases.splice(0)) {
    try {
      database.sqlite.close();
    } catch {
      // already closed
    }
  }
  await Promise.all(temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
});

const fingerprint = (content: string) => createHash("sha256").update(content.trim()).digest("hex").slice(0, 20);

function seedFileEntry(db: GatewayDatabase, id: string, sourceKind: "agent-generated" | "manual-upload", originalName: string): void {
  const now = new Date();
  const contentHash = createHash("sha256").update(id).digest("hex");
  // fileVersions.contentHash → fileBlobs 外键；只存元数据，不落字节
  db.insert(fileBlobs).values({
    contentHash,
    storagePath: `sha256/test/${id}`,
    byteSize: 1,
  }).run();
  db.insert(fileEntries).values({
    id,
    sourceKind,
    sourceKey: `test:${id}`,
    originalName,
    extension: ".docx",
    currentVersionId: `fver-${id}`,
    state: "ready",
    createdAt: now,
    updatedAt: now,
  }).run();
  db.insert(fileVersions).values({
    id: `fver-${id}`,
    fileEntryId: id,
    versionNo: 1,
    contentHash,
    parserId: "test",
    parserVersion: 1,
    status: "parsed",
  }).run();
}

function insertFact(
  db: GatewayDatabase,
  roomId: string,
  content: string,
  source: { kind: "file" | "everroom-doc" | "reality-event"; id: string },
  grade: "fact" | "opinion" = "fact",
): void {
  db.insert(roomEntityFacts).values({
    id: randomUUID(),
    roomId,
    factId: fingerprint(content),
    content,
    type: "属性",
    grade,
    sourceKind: source.kind,
    sourceId: source.id,
    sourceVersion: 1,
    evidenceGroupKey: "g",
  }).run();
}

/** 一个 Room + 三类来源各一条 fact：产物文件 / 云文档 / 现实事件。 */
function seedRoomWithMixedFacts(db: GatewayDatabase, roomId = "room-1"): void {
  const now = new Date();
  db.insert(contextRooms).values({
    id: roomId,
    title: "星析科技",
    kind: "项目",
    data: {},
    createdAt: now,
    updatedAt: now,
  }).run();
  seedFileEntry(db, "file-agent-ts", "agent-generated", "星析-TS-20261123.docx");
  seedFileEntry(db, "file-real-bp", "manual-upload", "星析-BP.docx");
  insertFact(db, roomId, "测算持股比例约10.00%（算术错误）", { kind: "file", id: "file-agent-ts" });
  insertFact(db, roomId, "2025 全年收入 6,800 万（已审计）", { kind: "file", id: "file-real-bp" });
  insertFact(db, roomId, "2026 年 ARR 9,600 万", { kind: "everroom-doc", id: "doc-1" });
  insertFact(db, roomId, "CEO 口述 runway 14 个月", { kind: "reality-event", id: "evt-1" });
}

describe("L1 effectiveIngestPipelines：产物来源强制关闭 Room 抽取链路", () => {
  it.each([...ARTIFACT_SOURCE_KINDS])("%s → room=false wiki=false，memory 透传", (sourceKind) => {
    expect(effectiveIngestPipelines(sourceKind, { room: true, wiki: true, memory: true }))
      .toEqual({ room: false, wiki: false, memory: true });
    expect(effectiveIngestPipelines(sourceKind, { room: true, wiki: false, memory: false }))
      .toEqual({ room: false, wiki: false, memory: false });
  });

  it.each(["manual-upload", "local-folder", "connector", "migration", "web-clipper"] as const)(
    "非产物 %s 原样透传",
    (sourceKind) => {
      const pipelines = { room: true, wiki: true, memory: false };
      expect(effectiveIngestPipelines(sourceKind, pipelines)).toBe(pipelines);
    },
  );

  it("未指定 pipelines 返回 undefined（走策略层默认）", () => {
    expect(effectiveIngestPipelines("agent-generated", undefined)).toBeUndefined();
  });
});

describe("L2 写入：agent-generated 导入的 job payload 不再携带 room:true", () => {
  it("FilesService.importFileStream 入队 payload 经 effectiveIngestPipelines 处理", async () => {
    const database = await setup();
    const { FilesService } = await import("../src/modules/files/service.js");
    const service = new FilesService(database.db, join(tmpdir(), "nxcore-artifact-facts-guard-data"));
    await service.importFileStream({
      sourceKind: "agent-generated",
      sourceKey: "agent:word:test-1",
      originalName: "星析-TS.docx",
      stream: (await import("node:stream")).Readable.from([Buffer.from("PK\u0003\u0004fake-docx")]),
      roomId: "room-1",
      pipelines: { room: true, wiki: false, memory: true },
      deferIngest: false,
    });
    const job = database.db.select().from(jobs).where(undefined).all().find((row) => row.type === "file.ingest");
    expect(job).toBeDefined();
    const payload = job!.payload as { pipelines?: { room: boolean; wiki: boolean; memory: boolean } };
    expect(payload.pipelines).toEqual({ room: false, wiki: false, memory: true });
    await service.dispose();
  });
});

describe("L3 读取：三处读点剔除产物来源的事实行，真实来源不受影响", () => {
  it("Room 上下文摘要（Agent 读 Room 的出口）不含产物 fact，含其余三类", async () => {
    const database = await setup();
    seedRoomWithMixedFacts(database.db);
    const digest = buildRoomContextDigest(database.db, "room-1");
    const contents = digest.facts.map((fact) => fact.content);
    expect(contents).not.toContain("测算持股比例约10.00%（算术错误）");
    expect(contents).toContain("2025 全年收入 6,800 万（已审计）");
    expect(contents).toContain("2026 年 ARR 9,600 万");
    expect(contents).toContain("CEO 口述 runway 14 个月");
    expect(contents).toHaveLength(3);
  });

  it("Room 已应用实体/事实（roomAppliedEntities）不含产物 fact", async () => {
    const database = await setup();
    seedRoomWithMixedFacts(database.db);
    const service = new ContextRoomService(database.db);
    const applied = service.roomAppliedEntities("room-1");
    const contents = applied.facts.map((fact) => fact.content);
    expect(contents).not.toContain("测算持股比例约10.00%（算术错误）");
    expect(contents).toContain("2025 全年收入 6,800 万（已审计）");
  });

  it("FA 会前简报的 verifiedProjectFacts 不含产物 fact 的 grade=fact", async () => {
    const database = await setup();
    database.db.insert(rooms).values([
      { id: "inst-1", title: "峰瑞远帆", kind: "机构", origin: "user" },
    ]).run();
    seedRoomWithMixedFacts(database.db);
    const brief = buildMeetingBrief(database.db, { projectRoomId: "room-1", institutionRoomId: "inst-1" });
    const text = JSON.stringify(brief);
    expect(text).not.toContain("测算持股比例约10.00%");
    expect(text).toContain("2025 全年收入 6,800 万");
  });

  it("notFromArtifactFile：sourceKind 非 file / file 不存在 / file 非产物 → 保留", () => {
    // 纯 SQL 片段，这里只断言可组合进 where 不抛错；语义由上面三个集成用例覆盖
    expect(() => notFromArtifactFile(roomEntityFacts)).not.toThrow();
  });
});
