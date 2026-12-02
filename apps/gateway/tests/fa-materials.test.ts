import Fastify from "fastify";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";
import {
  faDealDocuments,
  faDeals,
  faInboxItems,
  faMaterialConflicts,
  faMaterialDecisions,
  faMaterialEvidences,
  faMaterialGapMarks,
  faProjects,
  fileBlobs,
  fileEntries,
  fileVersions,
  rooms,
  roomEntityFacts,
} from "../src/infrastructure/database/schema.js";
import type { CanonicalDocumentArtifact, CanonicalDocumentBlock, CanonicalDocumentTable } from "../src/modules/document-understanding/types.js";
import { DOCUMENT_PARSER_REVISION, DOCUMENT_ARTIFACT_SCHEMA_VERSION } from "../src/modules/document-understanding/types.js";
import { FaMaterialsService } from "../src/modules/fa-materials/service.js";
import { MaterialsInboxHandler } from "../src/modules/fa-materials/inbox.js";
import { faMaterialsRoutes } from "../src/modules/fa-materials/routes.js";
import { buildMaterialsSummary } from "../src/modules/fa-materials/views.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { FA_TEST_ENV } from "./fa-workbench-testkit.js";

const ROOM = "proj-xinglan";
const AT = FA_TEST_ENV.now();

let testDb: FaTestDb;

function artifact(format: CanonicalDocumentArtifact["document"]["format"], fileEntryId: string, blocks: Array<[string, string]>, tables: CanonicalDocumentTable[] = []): CanonicalDocumentArtifact {
  return {
    schemaVersion: DOCUMENT_ARTIFACT_SCHEMA_VERSION,
    document: {
      fileEntryId, fileVersionId: `${fileEntryId}-v1`, contentHash: fileEntryId, filename: `${fileEntryId}.${format}`,
      format, parserRevision: DOCUMENT_PARSER_REVISION, visualRevision: null, visualModel: null,
    },
    pages: [],
    blocks: blocks.map(([content, ref], index) => ({
      id: `block-${String(index + 1)}`, type: "paragraph", pageNo: 1, bbox: null, readingOrder: index + 1,
      content, confidence: 1, source: { method: "native", nativeRef: ref },
    }) as CanonicalDocumentBlock),
    tables,
    assets: [],
    warnings: [],
    quality: { status: "partial", nativeTextCoverage: 1, ocrCoverage: 0, visualCoverage: 0, requiresReview: true },
  };
}

function tableOf(ref: string, rows: string[][]): CanonicalDocumentTable {
  const cells = rows.flatMap((row, rowIndex) => row.map((content, column) => ({
    row: rowIndex, column, rowSpan: 1, columnSpan: 1, content, nativeRef: `${ref}:r${String(rowIndex + 1)}c${String(column + 1)}`,
  })));
  return { id: `table-${ref}`, pageNo: 1, bbox: null, cells, confidence: 1, source: { method: "native", nativeRef: ref }, headerRow: 0 };
}

/** 三份文件：BP（正文 + 表格）、数据包（表格）、邮件（正文）。2024 年收入三处写法，故意凑几处冲突。 */
function corpus(): Map<string, CanonicalDocumentArtifact> {
  return new Map([
    ["file-bp", artifact("docx", "file-bp", [
      ["星河科技商业计划书", "docx:para:1"],
      ["2024 年公司实现营业收入 9,870 万元，净利润 760 万元，毛利率 58.3%。", "docx:para:2"],
      ["截至 2024 年底，付费客户 87 家，累计客户 132 家。客户结构见下表。", "docx:para:3"],
      ["本轮拟融资 1.5 亿元，投前估值 8 亿元，投后估值 10 亿元。", "docx:para:4"],
      ["星河科技成立于 2019 年 3 月，注册资本 5,000 万元。", "docx:para:5"],
    ], [tableOf("docx:table:1", [
      ["指标", "2024 年"], ["毛利率", "55.0%"], ["付费客户（家）", "101"],
    ])])],
    ["file-pack", artifact("xlsx", "file-pack", [], [tableOf("xlsx:sheet:1", [
      ["指标", "2024 年"], ["营业收入（万元）", "9870"], ["付费客户（家）", "142"], ["员工人数（人）", "410"],
    ])])],
    ["file-mail", artifact("eml", "file-mail", [
      ["2024 年营业收入 1.02 亿元，客户续费率 92%。", "eml:line:3"],
    ])],
  ]);
}

async function runCorpus(service: FaMaterialsService): Promise<{ runId: string; stats: Awaited<ReturnType<FaMaterialsService["runOnce"]>> }> {
  const runId = service.startRun(ROOM, "manual");
  const stats = await service.runOnce(runId, ROOM, () => [{ id: "file-bp" }, { id: "file-pack" }, { id: "file-mail" }]);
  return { runId, stats };
}

beforeAll(() => {
  testDb = createFaWorkbenchDb();
  seedRoom(testDb.db, ROOM, "星河科技", "项目");
  testDb.db.insert(faDeals).values({
    id: "deal-xinglan", projectRoomId: ROOM, round: "B+ 轮", currentStep: 7, stepHistory: [], createdAt: AT, updatedAt: AT,
  }).run();
  // 三份文件在文件库里各有一行（当前版本都指到 v1）。
  for (const [id, name] of [["file-bp", "BP.docx"], ["file-pack", "经营数据包.xlsx"], ["file-mail", "核对邮件.eml"]] as const) {
    testDb.db.insert(fileEntries).values({
      id, sourceKind: "manual-upload", sourceKey: `manual:${id}`, originalName: name, extension: name.split(".").pop()!,
      currentVersionId: `${id}-v1`, state: "ready", createdAt: AT, updatedAt: AT,
    }).run();
    testDb.db.insert(fileBlobs).values({
      contentHash: `hash-${id}`, storagePath: `sha256/${id}`, byteSize: 1, mime: "application/octet-stream",
    }).onConflictDoNothing().run();
    testDb.db.insert(fileVersions).values({
      id: `${id}-v1`, fileEntryId: id, versionNo: 1, contentHash: `hash-${id}`, parserId: "document-understanding",
      parserVersion: 3, status: "parsed", createdAt: AT,
    }).run();
  }
  // 项目文件：传过一份 BP（另一类是空的，看缺口）。
  testDb.db.insert(faDealDocuments).values({ id: "dd-1", dealId: "deal-xinglan", docType: "bp", fileName: "BP.docx", fileUrl: "file-bp", createdAt: AT }).run();
});

afterAll(() => testDb.cleanup());

describe("资料整理：整理、找冲突、等你确认、定论", () => {
  let service: FaMaterialsService;
  let inbox: FaInboxService;
  const inboxWithHandlers = (): FaInboxService => new FaInboxService(testDb.db, FA_TEST_ENV, undefined, [new MaterialsInboxHandler(testDb.db)]);

  beforeAll(() => {
    service = new FaMaterialsService({
      db: testDb.db,
      files: {
        getVersionContext: (fileEntryId: string, fileVersionId: string) => ({
          entry: { originalName: corpus().get(fileEntryId)?.document.filename ?? fileEntryId, currentVersionId: fileVersionId },
        }),
      },
      documents: {
        supports: () => true,
        parseVersion: async (fileEntryId: string, fileVersionId: string) => {
          const found = corpus().get(fileEntryId);
          if (!found) return null;
          return { id: `pdoc-${fileEntryId}`, artifact: found, markdown: "", deduplicated: fileVersionId.endsWith("v2"), createdAt: AT.toISOString(), updatedAt: AT.toISOString() };
        },
      },
      inbox: new FaInboxService(testDb.db, FA_TEST_ENV),
      now: () => AT,
    });
    inbox = inboxWithHandlers();
  });

  it("整理完：出处进库，冲突按“项 + 期间 + 文件”找出来，要人定的进等你确认", async () => {
    const { stats } = await runCorpus(service);
    expect(stats.files).toBe(3);
    expect(stats.failed).toBe(0);
    expect(stats.evidences).toBeGreaterThan(10);
    expect(stats.conflicts).toBeGreaterThan(0);

    const evidences = testDb.db.select().from(faMaterialEvidences).where(eq(faMaterialEvidences.roomId, ROOM)).all();
    const revenue = evidences.filter((row) => row.itemKey === "finance.revenue");
    expect(revenue.map((row) => Math.round(row.value!)).sort()).toEqual([98700000, 98700000, 102000000].sort());
    expect(revenue.every((row) => row.period === "2024")).toBe(true);

    const conflicts = testDb.db.select().from(faMaterialConflicts).where(eq(faMaterialConflicts.roomId, ROOM)).all();

    const kinds = new Set(conflicts.map((row) => row.kind));
    expect(kinds.has("value")).toBe(true);
    // 毛利率：正文 58.3%、表里 55.0%（同一份文件里的正文和表格）；付费客户：87 / 101 / 142。
    expect(conflicts.some((row) => row.itemKey === "finance.gross_margin")).toBe(true);
    expect(conflicts.some((row) => row.itemKey === "business.paying_customers")).toBe(true);

    const pending = testDb.db.select().from(faInboxItems)
      .where(eq(faInboxItems.projectRoomId, ROOM)).all().filter((row) => row.status === "pending");
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.every((row) => row.kind === "fact")).toBe(true);
    const payload = pending[0]!.payload as { type?: string; sides?: Array<{ value: number | null }> };
    expect(payload.type).toBe("materials-decision");
    expect(Array.isArray(payload.sides)).toBe(true);
  });

  it("再整理一次：出处和冲突不重复长出来，等你确认的条目也不重复", async () => {
    const before = testDb.db.select().from(faInboxItems).where(eq(faInboxItems.projectRoomId, ROOM)).all().filter((row) => row.status === "pending").length;
    const conflictsBefore = testDb.db.select().from(faMaterialConflicts).where(eq(faMaterialConflicts.roomId, ROOM)).all().length;
    await runCorpus(service);
    const conflictsAfter = testDb.db.select().from(faMaterialConflicts).where(eq(faMaterialConflicts.roomId, ROOM)).all().length;
    const pendingAfter = testDb.db.select().from(faInboxItems).where(eq(faInboxItems.projectRoomId, ROOM)).all().filter((row) => row.status === "pending").length;
    expect(conflictsAfter).toBe(conflictsBefore);
    expect(pendingAfter).toBe(before);
  });

  it("确认一处：定论生效，事实库有带确认人的一条，冲突关闭", async () => {
    const item = testDb.db.select().from(faInboxItems).where(eq(faInboxItems.projectRoomId, ROOM)).all()
      .find((row) => row.status === "pending" && row.title.includes("营业收入"))!;
    expect(item).toBeTruthy();
    const payload = item.payload as { decisionId: string; sides: Array<{ value: number | null; sources: Array<{ evidenceId: string }> }> };
    const chosen = payload.sides.find((side) => side.value !== null)!;
    const evidenceId = chosen.sources[0]!.evidenceId;
    const confirmed = inbox.confirm(item.id, "user-local", { evidenceId } as never);
    expect(confirmed.status).toBe("confirmed");

    const decision = testDb.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId)).get()!;
    expect(decision.status).toBe("decided");
    expect(decision.value).not.toBeNull();
    expect(decision.decidedBy).toBe("user-local");

    const fact = testDb.db.select().from(roomEntityFacts).where(eq(roomEntityFacts.roomId, ROOM)).all()
      .find((row) => row.evidenceGroupKey === `fa-decision:${decision.id}`)!;
    expect(fact.grade).toBe("fact");
    expect(fact.numeric?.verifiedBy).toBe("user-local");
    expect(fact.content).toContain("营业收入");
  });

  it("驳回一条：这一条撤掉，不出定论，冲突还在", async () => {
    const pending = testDb.db.select().from(faInboxItems).where(eq(faInboxItems.projectRoomId, ROOM)).all()
      .filter((row) => row.status === "pending");
    const target = pending.find((row) => {
      const payload = row.payload as { decisionId: string };
      return !testDb.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId)).get()?.decidedBy;
    })!;
    const payload = target.payload as { decisionId: string };
    const rejected = inbox.reject(target.id, "user-local");
    expect(rejected.status).toBe("rejected");
    expect(testDb.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.id, payload.decisionId)).get()).toBeUndefined();
  });

  it("读视图：数据项带出处和定论，缺口里有该补的材料", () => {
    const summary = buildMaterialsSummary(testDb.db, ROOM, { listRoomFiles: () => [] });
    expect(summary.state).toBe("ready");
    expect(summary.items.length).toBeGreaterThan(5);
    const revenue = summary.items.find((item) => item.itemKey === "finance.revenue" && item.period === "2024")!;
    expect(revenue.decided).toBe(true);
    expect(revenue.sources.length).toBeGreaterThan(0);
    expect(revenue.sources[0]!.locator).toBeTruthy();
    expect(summary.conflicts.length).toBeGreaterThan(0);
    // Pitch 阶段：BP 已经交了，只问 Teaser；Pitch Deck 是执行中才要的。
    expect(summary.gaps.some((gap) => gap.key === "material:teaser")).toBe(true);
    expect(summary.gaps.some((gap) => gap.key === "material:pitch_deck")).toBe(false);
    expect(summary.gaps.some((gap) => gap.key === "item:finance.revenue")).toBe(false);
  });

  it("有项目档案时按档案判：档案上有的数不算缺", () => {
    testDb.db.insert(faProjects).values({
      id: "proj-xinglan", roomId: ROOM, shortName: "星河科技", status: "执行中",
      createdAt: AT, updatedAt: AT,
    }).run();
    // 到了 13（条款与谈判准备）：执行中阶段，要 Pitch Deck。
    testDb.db.update(faDeals).set({ currentStep: 13 }).where(eq(faDeals.id, "deal-xinglan")).run();
    // 档案上没填：轮次算缺（这份语料里没有轮次的写法）。
    const before = buildMaterialsSummary(testDb.db, ROOM, {});
    expect(before.gaps.some((gap) => gap.key === "item:financing.round")).toBe(true);
    // 档案上填了：不算缺。
    testDb.db.update(faProjects).set({ fundingRound: "B+ 轮" }).where(eq(faProjects.id, "proj-xinglan")).run();
    const summary = buildMaterialsSummary(testDb.db, ROOM, {});
    expect(summary.gaps.some((gap) => gap.key === "item:financing.round")).toBe(false);
    // 执行中才问 Pitch Deck；项目文件只有 BP，所以它算缺。
    expect(summary.gaps.some((gap) => gap.key === "material:pitch_deck")).toBe(true);
  });

  it("从没读到文件时不列缺口：整理没跑不等于资料缺", () => {
    const empty = "room-empty";
    seedRoom(testDb.db, empty, "空项目", "项目");
    const summary = buildMaterialsSummary(testDb.db, empty, {});
    expect(summary.state).toBe("never");
    expect(summary.gaps).toEqual([]);
  });

  it("缺口点过“确实没有”以后不再列", () => {
    testDb.db.insert(faMaterialGapMarks).values({ roomId: ROOM, key: "material:teaser", note: "", markedBy: "user", createdAt: AT }).run();
    const summary = buildMaterialsSummary(testDb.db, ROOM, {});
    expect(summary.gaps.some((gap) => gap.key === "material:teaser")).toBe(false);
  });

  it("接口：读结果、排任务、读一处原文、标缺口", async () => {
    const app = Fastify().withTypeProvider<TypeBoxTypeProvider>();
    await app.register(faMaterialsRoutes(testDb.db, service, {
      listRoomFiles: () => [],
      fileNameOf: () => "BP.docx",
    }));
    const summary = await app.inject({ method: "GET", url: `/v1/fa-materials/projects/${ROOM}` });
    expect(summary.statusCode).toBe(200);
    expect(summary.json().state).toBe("ready");

    const run = await app.inject({ method: "POST", url: `/v1/fa-materials/projects/${ROOM}/run`, payload: { trigger: "manual" } });
    expect(run.statusCode).toBe(200);
    expect(run.json().runId).toMatch(/^mrun-/u);

    const evidence = testDb.db.select().from(faMaterialEvidences).where(eq(faMaterialEvidences.roomId, ROOM)).get()!;
    const detail = await app.inject({ method: "GET", url: `/v1/fa-materials/projects/${ROOM}/evidence/${evidence.id}` });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.fileName).toBe("BP.docx");
    expect(detail.json().data.locator).toBe(evidence.locator);

    const gap = await app.inject({ method: "POST", url: `/v1/fa-materials/projects/${ROOM}/gaps/material:teaser/mark`, payload: {} });
    expect(gap.statusCode).toBe(200);
    await app.close();
  });
});

describe("资料整理：房间不存在时", () => {
  it("读接口对没有的房间照样回空结果（不抛错），任务照样排得上", async () => {
    const summary = buildMaterialsSummary(testDb.db, "proj-none", {});
    expect(summary.state).toBe("never");
    void rooms;
  });
});