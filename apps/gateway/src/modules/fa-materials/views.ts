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
  faInvestmentEvents,
  faMaterialConflicts,
  faMaterialDecisions,
  faMaterialEvidences,
  faMaterialGapMarks,
  faMaterialRuns,
  faMaterialWebChecks,
  fileEntries,
  rooms,
} from "../../infrastructure/database/schema.js";
import { FA_DATA_ITEMS, faDataItem, faGroupName, type FaDataItem, type FaStage } from "./catalog.js";
import { groupEvidences, type PlacedEvidence, type ValueGroup } from "./group.js";
import type { ConflictView, DataItemView, GapView, MaterialsSummary, RunStats, WebCheckView } from "./types.js";

const DOC_TYPES = ["pitch_deck", "teaser", "bp", "other"] as const;
const DOC_TYPE_NAMES: Record<string, string> = { pitch_deck: "Pitch Deck", teaser: "Teaser", bp: "BP", other: "其他材料" };
const STAGE_RANK: Record<FaStage, number> = { basic: 1, pitch: 2, execution: 3 };

/** 项目到了哪一步：按十五环节，7 开始要 BP 一级的材料，13 开始要条款。 */
function stageOf(deal: { currentStep: number } | null): FaStage {
  const step = deal?.currentStep ?? 1;
  if (step >= 13) return "execution";
  if (step >= 7) return "pitch";
  return "basic";
}

function runStatsOf(stats: Record<string, unknown> | null): RunStats {
  const number = (key: string) => (typeof stats?.[key] === "number" ? stats[key] as number : 0);
  return {
    files: number("files"), parsed: number("parsed"), reused: number("reused"), failed: number("failed"),
    evidences: number("evidences"), conflicts: number("conflicts"), unlabeled: number("unlabeled"),
  };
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

/** 缺口：该有的材料、该有的数据。点过“确实没有”的不再列。 */
function gapsOf(
  db: GatewayDatabase,
  deal: { id: string; currentStep: number } | null,
  groups: ValueGroup[],
  marked: Map<string, Date>,
): GapView[] {
  const gaps: GapView[] = [];
  const add = (key: string, kind: "material" | "item", title: string, detail: string) => {
    if (marked.has(key)) return;
    gaps.push({ key, kind, title, detail, markedAt: null });
  };
  // 材料：项目文件按类别看。
  const uploaded = new Set(deal
    ? db.select({ docType: faDealDocuments.docType }).from(faDealDocuments).where(eq(faDealDocuments.dealId, deal.id)).all().map((row) => row.docType)
    : []);
  for (const type of DOC_TYPES) {
    if (uploaded.has(type)) continue;
    add(`material:${type}`, "material", `${DOC_TYPE_NAMES[type]} 还没有`, type === "other" ? "按需补充" : "对外材料里常用的一份");
  }
  // 数据：按项目进度看该有的数据项。同一项只要有一个期间有数就算有。
  const stage = STAGE_RANK[stageOf(deal)];
  const have = new Set(groups.map((group) => group.itemKey));
  for (const item of FA_DATA_ITEMS) {
    if (!item.stages || !item.stages.some((needed) => STAGE_RANK[needed] <= stage)) continue;
    if (have.has(item.key)) continue;
    add(`item:${item.key}`, "item", `${item.name} 还没有`, "这个阶段该有的数");
  }
  return gaps;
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
  const marked = new Map(db.select().from(faMaterialGapMarks).where(eq(faMaterialGapMarks.roomId, roomId)).all()
    .map((row) => [row.key, row.createdAt] as const));
  const gaps = gapsOf(db, deal, groups, marked);
  const webRows = db.select().from(faMaterialWebChecks).where(eq(faMaterialWebChecks.roomId, roomId)).all();
  const conflicts = conflictViews(conflictRows);
  const stats: RunStats = lastRunRow ? runStatsOf(lastRunRow.stats) : runStatsOf(null);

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
      files: new Set(evidenceRows.map((row) => row.fileEntryId)).size,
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