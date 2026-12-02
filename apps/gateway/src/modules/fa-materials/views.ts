/**
 * 读一个项目的资料整理结果：整理到哪一步、每个数据项的值和出处、冲突、缺口、联网核对。
 *
 * 定论从 fa_material_decisions 读；没定的数据项给“几处都这么写的那个值”，
 * 并标明有没有冲突。出处每次都从证据表里现取，点开就能回到原文的那一处。
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faDealDocuments,
  faDeals,
  faInboxItems,
  faMaterialConflicts,
  faMaterialDecisions,
  faMaterialEvidences,
  faMaterialGapMarks,
  faMaterialRuns,
  faMaterialWebChecks,
  faProjects,
  documents,
  fileEntries,
  rooms,
  roomDocumentLinks,
} from "../../infrastructure/database/schema.js";
import { FA_DATA_ITEMS, faDataItem, faGroupName, type FaStage } from "./catalog.js";
import { stepOfStatus } from "../fa-workbench/steps.js";
import { groupEvidences, type PlacedEvidence, type ValueGroup } from "./group.js";
import type { ConflictView, DataItemView, GapView, MaterialsSummary, RunStats, WebCheckView } from "./types.js";

const DOC_TYPE_NAMES: Record<string, string> = { pitch_deck: "Pitch Deck", teaser: "Teaser", bp: "BP", other: "其他材料" };
const STAGE_RANK: Record<FaStage, number> = { basic: 1, pitch: 2, execution: 3 };

/** 项目到了哪一步：按十五环节，7 开始要 BP 一级的材料，13 开始要条款。 */
function stageOfStep(step: number): FaStage {
  if (step >= 13) return "execution";
  if (step >= 7) return "pitch";
  return "basic";
}

/**
 * 项目现在到了哪一步。本机的项目一律记在 fa_projects（房间号对上这张表），
 * 旧模型的 fa_deals 只是老数据：两边取靠后的那个，导入的库上没有 fa_deals 行也照样判。
 */
function stageOfProject(project: { status: string } | null, deal: { currentStep: number } | null): FaStage {
  const step = Math.max(project ? stepOfStatus(project.status) : 1, deal?.currentStep ?? 1);
  return stageOfStep(step);
}

function runStatsOf(stats: Record<string, unknown> | null): RunStats {
  const number = (key: string) => (typeof stats?.[key] === "number" ? stats[key] as number : 0);
  return {
    files: number("files"), read: number("read"), skipped: number("skipped"),
    parsed: number("parsed"), reused: number("reused"), failed: number("failed"),
    evidences: number("evidences"), conflicts: number("conflicts"), unlabeled: number("unlabeled"),
  };
}

/** 上次整理读了几份文件、认出几处数。
 *  records 是旧的记录，那时 `files` 是份数；现在的记录 `files` 是逐份的结果，份数叫 `outcomes`。
 *  旧记录没记 `read`，那时读不了的也照样送去比对，所以 `read` 当 `parsed` 用。 */
function readOf(stats: Record<string, unknown> | null): { files: number; evidences: number } {
  const parsed = runStatsOf(stats);
  const files = typeof stats?.outcomes === "number" ? stats.outcomes : typeof stats?.files === "number" ? stats.files : 0;
  return { files: files > 0 ? parsed.read || parsed.parsed : 0, evidences: parsed.evidences };
}

/** 证据表里的行转成比对用的出处。 */
export function placedOf(rows: Array<typeof faMaterialEvidences.$inferSelect>, fileNames: Map<string, string>): PlacedEvidence[] {
  return rows.map((row) => ({
    evidenceId: row.id,
    fileEntryId: row.fileEntryId,
    fileVersionId: row.fileVersionId,
    fileName: fileNames.get(row.fileEntryId) ?? row.fileEntryId,
    fileHash: row.fileVersionId,
    itemKey: row.itemKey,
    itemName: row.itemName,
    groupKey: row.groupKey as PlacedEvidence["groupKey"],
    kind: row.kind,
    value: row.value,
    unit: row.unit,
    currency: row.currency,
    text: row.text,
    period: row.period,
    periodRaw: row.periodRaw,
    basis: row.basis,
    caliber: row.caliber,
    approx: row.approx,
    quote: row.quote,
    labelRaw: row.labelRaw,
    part: row.part,
    locator: row.locator,
    place: row.place,
    confidence: row.confidence,
  }));
}

/** 同一个值的只列一处（正文优先）：看数的时候看一处就够，点开还有别的出处。 */
function dedupeSources(evidences: PlacedEvidence[]): PlacedEvidence[] {
  const seen = new Set<string>();
  const sorted = [...evidences].sort((left, right) =>
    Number(right.part === "text") - Number(left.part === "text") || right.confidence - left.confidence);
  return sorted.filter((evidence) => {
    const key = `${evidence.fileEntryId}\u0001${evidence.text ?? String(evidence.value)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourcesOf(evidences: PlacedEvidence[]): DataItemView["sources"] {
  const merged = new Map<string, DataItemView["sources"][number] & { files: Set<string> }>();
  for (const evidence of dedupeSources(evidences).slice(0, 20)) {
    const key = evidence.text ?? String(evidence.value);
    const existing = merged.get(key);
    if (existing) {
      existing.files.add(evidence.fileName);
      continue;
    }
    merged.set(key, {
      evidenceId: evidence.evidenceId,
      fileId: evidence.fileEntryId,
      fileName: evidence.fileName,
      place: evidence.place,
      locator: evidence.locator,
      part: evidence.part,
      quote: evidence.quote,
      value: evidence.value,
      text: evidence.text,
      unit: evidence.unit,
      currency: evidence.currency,
      approx: evidence.approx,
      files: new Set([evidence.fileName]),
    });
  }
  return [...merged.values()].map(({ files, ...source }) => ({ ...source, fileName: [...files].slice(0, 3).join("、") }));
}

/** 一个数据项现在算定了还是没定，给人看的值是什么。 */
function itemViews(
  groups: ValueGroup[],
  decisions: Array<typeof faMaterialDecisions.$inferSelect>,
  openConflictKeys: Set<string>,
): DataItemView[] {
  const decisionByKey = new Map(decisions.map((decision) => [`${decision.itemKey}\u0001${decision.period}`, decision]));
  const views: DataItemView[] = [];
  for (const group of groups) {
    const item = faDataItem(group.itemKey);
    const name = item?.name ?? group.itemName;
    const groupKey = item?.group ?? group.groupKey;
    const decision = decisionByKey.get(`${group.itemKey}\u0001${group.period}`);
    const ranked = [...group.variants].sort((left, right) => right.evidences.length - left.evidences.length);
    const top = ranked[0] ?? null;
    const consensus = top !== null && top.evidences.length >= 2 && (ranked[1]?.evidences.length ?? 0) < top.evidences.length;
    const decided = decision?.status === "decided";
    // 最近多会一句话就说清的项目数，不动用大模型。
    views.push({
      itemKey: group.itemKey,
      itemName: name,
      groupKey,
      groupName: faGroupName(groupKey),
      kind: group.kind,
      period: group.period,
      basis: (group.basis === "actual" || group.basis === "forecast" || group.basis === "target" ? group.basis : "unknown"),
      value: decided ? decision?.value ?? null : top?.value ?? null,
      text: decided ? decision?.text ?? null : top?.text ?? null,
      unit: decided ? decision?.unit ?? null : top?.unit ?? null,
      currency: decided ? decision?.currency ?? null : top?.currency ?? null,
      approx: decided ? false : top?.approx ?? false,
      decided,
      decidedBy: decision?.decidedBy ?? null,
      consensus: decided || consensus,
      hasConflict: openConflictKeys.has(`${group.itemKey}\u0001${group.period}`) || ranked.length > 1,
      sources: sourcesOf(group.evidences),
    });
  }
  return views.sort((left, right) =>
    Number(right.decided) - Number(left.decided)
    || Number(right.hasConflict) - Number(left.hasConflict)
    || left.groupKey.localeCompare(right.groupKey)
    || left.itemKey.localeCompare(right.itemKey)
    || left.period.localeCompare(right.period));
}

/**
 * 缺口：该有的材料、该有的数据。点过“确实没有”的不再列。
 *
 * 先看这份资料本身读到了什么：
 * - 从没读到过文件（整理没跑、或清单没取到）：不列缺口。那时每个项目都会被报成整份清单都缺，
 *   那是统计没跑，不是资料缺。
 * - 读到的文件几乎都没认出数的：识别没接上，也不列缺口。
 * 数据项看资料和项目档案：资料认出来的算有；融资轮次、融资金额这类档案上已有的也算有。
 */
function gapsOf(
  db: GatewayDatabase,
  project: typeof faProjects.$inferSelect | null,
  deal: { id: string; currentStep: number } | null,
  groups: ValueGroup[],
  marked: Map<string, Date>,
  read: { files: number; evidences: number } | null,
  delivered: Delivered,
): GapView[] {
  const gaps: GapView[] = [];
  const add = (key: string, kind: "material" | "item", title: string, detail: string) => {
    if (marked.has(key)) return;
    gaps.push({ key, kind, title, detail, markedAt: null });
  };
  if (!read || read.files === 0) return gaps;
  const stage = stageOfProject(project, deal);
  // 资料里认出来的那些项的键。识别没接上（读到的文件几乎都没认出数）时只有计划、没有数据项，
  // 那照样算“还没判”，不看材料也不看数。
  const have = new Set(groups.map((group) => group.itemKey));
  if (have.size === 0) return gaps;
  const items = FA_DATA_ITEMS.filter((item) => item.stages?.some((needed) => STAGE_RANK[needed] <= STAGE_RANK[stage]));
  // 材料：按团队在用的几类看。线索阶段不问；Pitch 起看 BP 和 Teaser；执行中再加 Pitch Deck。
  const types = stage === "basic" ? [] : stage === "pitch" ? ["bp", "teaser"] : ["bp", "teaser", "pitch_deck"];
  for (const type of types) {
    if (delivered.has(type)) continue;
    add(`material:${type}`, "material", `${DOC_TYPE_NAMES[type]} 还没有`, "对外材料里常用的一份");
  }
  // 数据：该有的项按资料和项目档案各看一次。
  for (const item of items) {
    if (have.has(item.key) || (item.fromProfile && profileHas(project, item.key))) continue;
    add(`item:${item.key}`, "item", `${item.name} 还没有`, "这个阶段该有的数");
  }
  return gaps;
}

/** 项目档案上已有的数：判缺的时候现读，不在整理结果里另存。 */
function profileHas(project: typeof faProjects.$inferSelect | null, key: string): boolean {
  if (!project) return false;
  const filled = (...values: Array<string | null>) => values.some((value) => (value ?? "").trim().length > 0);
  if (key === "financing.round") return filled(project.fundingRound);
  if (key === "financing.amount") {
    return filled(project.fundingAmount) || project.estimatedFundingMin != null || project.estimatedFundingMax != null;
  }
  return false;
}

/**
 * 资料里“已经给过”的对外材料：项目文件行（bp、teaser 这类分类）加上归到项目名下的文档。
 * 文档不论原文件在不在文件库里都算：用户已经把这份材料放进项目了。
 */
interface Delivered {
  has: (type: string) => boolean;
}

const DELIVERED_DOC = /(?:[（(]\s*(?:bp|teaser|pitch\s*deck)\s*[）)]|(?:^|[^a-z])(?:bp|teaser|pitch\s*deck)(?:$|[^a-z]))/iu;

function deliveredOf(db: GatewayDatabase, roomId: string, dealId: string | null): Delivered {
  // 什么算“给过”：项目文件行里记着的分类，或者归到项目名下、名字写着 BP / Teaser / Pitch Deck 的文档。
  const types = new Set(dealId
    ? db.select({ docType: faDealDocuments.docType }).from(faDealDocuments).where(eq(faDealDocuments.dealId, dealId)).all().map((row) => row.docType)
    : []);
  for (const row of db.select({ title: documents.title }).from(roomDocumentLinks)
    .innerJoin(documents, eq(documents.id, roomDocumentLinks.documentId))
    .where(and(eq(roomDocumentLinks.roomId, roomId), isNull(documents.deletedAt))).all()) {
    const found = DELIVERED_DOC.exec(row.title);
    if (found) types.add(found[1]!.toLowerCase().replace(/\s+/gu, "_"));
  }
  return { has: (type) => types.has(type) };
}

function conflictViews(rows: Array<typeof faMaterialConflicts.$inferSelect>): ConflictView[] {
  return rows.map((row) => {
    const detail = (row.detail ?? {}) as Record<string, unknown>;
    return {
      id: row.id,
      kind: row.kind,
      itemKey: row.itemKey,
      itemName: row.itemName,
      period: row.period,
      title: row.title,
      summary: row.summary,
      status: row.status,
      inboxItemId: row.inboxItemId,
      detail,
      sides: Array.isArray(detail.sides) ? detail.sides as Array<Record<string, unknown>> : [],
    };
  });
}

function webViews(rows: Array<typeof faMaterialWebChecks.$inferSelect>): WebCheckView[] {
  return rows.map((row) => ({
    id: row.id,
    subject: row.subject,
    itemKey: row.itemKey,
    itemName: row.itemName,
    class: row.class,
    webValue: row.webValue,
    internalValue: row.internalValue,
    url: row.url,
    title: row.title,
    siteName: row.siteName,
    quote: row.quote,
    publishedAt: row.publishedAt,
    retrievedAt: row.retrievedAt,
  }));
}

/** 一个项目的整理结果。没整理过时各项都是空的，状态是 never。 */
export function buildMaterialsSummary(
  db: GatewayDatabase,
  roomId: string,
  options: { listRoomFiles?: (roomId: string) => Array<{ id: string; originalName: string }> } = {},
): MaterialsSummary {
  const lastRunRow = db.select().from(faMaterialRuns)
    .where(eq(faMaterialRuns.roomId, roomId)).orderBy(desc(faMaterialRuns.createdAt)).limit(1).get() ?? null;
  const evidenceRows = db.select().from(faMaterialEvidences).where(eq(faMaterialEvidences.roomId, roomId)).all();
  const fileIds = [...new Set(evidenceRows.map((row) => row.fileEntryId))];
  const names = new Map<string, string>(options.listRoomFiles?.(roomId).map((file) => [file.id, file.originalName]) ?? []);
  if (fileIds.length > 0) {
    for (const row of db.select({ id: fileEntries.id, originalName: fileEntries.originalName }).from(fileEntries)
      .where(inArray(fileEntries.id, fileIds)).all()) {
      if (!names.has(row.id)) names.set(row.id, row.originalName);
    }
    for (const doc of db.select({ fileUrl: faDealDocuments.fileUrl, fileName: faDealDocuments.fileName }).from(faDealDocuments)
      .where(inArray(faDealDocuments.fileUrl, fileIds)).all()) {
      if (!names.has(doc.fileUrl)) names.set(doc.fileUrl, doc.fileName);
    }
  }
  const evidences = placedOf(evidenceRows, names);
  const groups = groupEvidences(evidences);
  const decisions = db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.roomId, roomId)).all();
  const conflictRows = db.select().from(faMaterialConflicts).where(eq(faMaterialConflicts.roomId, roomId)).orderBy(desc(faMaterialConflicts.updatedAt)).all();
  const openConflictKeys = new Set(conflictRows.filter((row) => row.status === "open").map((row) => `${row.itemKey}\u0001${row.period}`));
  const deal = db.select({ id: faDeals.id, currentStep: faDeals.currentStep }).from(faDeals)
    .where(and(eq(faDeals.projectRoomId, roomId), eq(faDeals.status, "active"), isNull(faDeals.deletedAt))).get() ?? null;
  const project = db.select().from(faProjects).where(eq(faProjects.roomId, roomId)).get() ?? null;
  const marked = new Map(db.select().from(faMaterialGapMarks).where(eq(faMaterialGapMarks.roomId, roomId)).all()
    .map((row) => [row.key, row.createdAt] as const));
  // 最近一次跑完的整理真正读了几份文件、认出几处数；没跑过或没读到时是空。判缺口要看它，不能只看有没有行。
  const lastStats = lastRunRow ? runStatsOf(lastRunRow.stats) : null;
  const read = lastRunRow && lastRunRow.status === "done"
    ? readOf(lastRunRow.stats)
    : null;
  const delivered = deliveredOf(db, roomId, deal?.id ?? null);
  const gaps = gapsOf(db, project, deal, groups, marked, read, delivered);
  const webRows = db.select().from(faMaterialWebChecks).where(eq(faMaterialWebChecks.roomId, roomId)).all();
  const conflicts = conflictViews(conflictRows);
  const stats: RunStats = lastStats ?? runStatsOf(null);

  const state: MaterialsSummary["state"] = !lastRunRow ? "never"
    : lastRunRow.status === "queued" ? "queued"
    : lastRunRow.status === "running" ? "running"
    : lastRunRow.status === "failed" ? "failed" : "ready";

  return {
    roomId,
    state,
    lastRun: lastRunRow ? {
      id: lastRunRow.id,
      status: lastRunRow.status,
      trigger: lastRunRow.trigger,
      stats,
      error: lastRunRow.error,
      finishedAt: lastRunRow.finishedAt ? lastRunRow.finishedAt.toISOString() : null,
    } : null,
    counts: {
      // 份数：真正读过的文件；还没读到的时候是归到项目名下的份数。
      files: lastStats ? Math.max(lastStats.read, lastStats.files) : new Set(evidenceRows.map((row) => row.fileEntryId)).size,
      evidences: evidenceRows.length,
      conflicts: conflicts.filter((conflict) => conflict.status === "open").length,
      decisions: decisions.filter((decision) => decision.status === "decided").length,
      gaps: gaps.length,
      web: webRows.length,
    },
    items: itemViews(groups, decisions, openConflictKeys),
    conflicts,
    gaps,
    web: webViews(webRows),
  };
}

/** 项目的名字：项目房间的名字；联网检索只用它（公司名和机构名这类公开主体）。 */
export function projectNameOf(db: GatewayDatabase, roomId: string): string {
  const room = db.select({ title: rooms.title }).from(rooms).where(eq(rooms.id, roomId)).get();
  return room?.title ?? roomId;
}

/** 被确认待确认条目的数量：界面上“等你确认”的红点用。 */
export function pendingMaterialInboxCount(db: GatewayDatabase, roomId: string): number {
  return db.select({ id: faInboxItems.id }).from(faInboxItems)
    .where(and(eq(faInboxItems.projectRoomId, roomId), eq(faInboxItems.kind, "fact"), eq(faInboxItems.status, "pending"))).all().length;
}

export type { GapView, MaterialsSummary };