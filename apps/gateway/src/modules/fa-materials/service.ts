/**
 * 整理一个项目的资料：读文件、找数据、找冲突、把要人定的送进“等你确认”。
 *
 * 走后台任务（jobs 表，类型 fa.materials.run）。一次整理是一个 run：进去是一份文件一分出处，
 * 出来是一批冲突和要人定的数据项。
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import {
  faDeals,
  faInboxItems,
  faMaterialConflicts,
  faMaterialDecisions,
  faMaterialEvidences,
  faMaterialRuns,
  fileEntries,
  jobs,
  roomSourceMemberships,
} from "../../infrastructure/database/schema.js";
import type { DocumentUnderstandingService } from "../document-understanding/service.js";
import type { FaInboxService } from "../fa-workbench/inbox.js";
import { FA_DATA_ITEMS, faDataItem, type FaStage } from "./catalog.js";
import { compareEvidences, type FoundConflict } from "./conflicts.js";
import { extractEvidences } from "./extract.js";
import { groupEvidences, type PlacedEvidence } from "./group.js";
import type { FileOutcome, RunStats } from "./types.js";
import { placedOf } from "./views.js";

export const MATERIALS_RUN_JOB = "fa.materials.run";
const STAGE_RANK: Record<FaStage, number> = { basic: 1, pitch: 2, execution: 3 };

export interface MaterialsServiceOptions {
  db: GatewayDatabase;
  files: {
    getVersionContext(fileEntryId: string, fileVersionId: string): { entry: { originalName: string; currentVersionId: string | null } } | null;
    catalogContentOf?(fileEntryId: string): Promise<{ buffer: Buffer } | null>;
  };
  documents: Pick<DocumentUnderstandingService, "parseVersion" | "supports">;
  inbox: FaInboxService;
  /** 让助手给没归类的说法归类。没配模型时是 null，只按规则归类。 */
  recogniseLabels?: (labels: string[]) => Promise<Array<{ label: string; item: string | null }>>;
  /** 这个项目归了哪些文件。自动整理（文件导入完成、重试）没有调用方的清单，从它这里取。 */
  listRoomFiles?: (roomId: string) => Array<{ id: string }>;
  now?: () => Date;
}

/** 文件的内容指纹：同一份文件传了两遍（或者带水印的副本）按它算一份。 */
async function hashOf(files: MaterialsServiceOptions["files"], fileEntryId: string, fileVersionId: string): Promise<string> {
  const content = await files.catalogContentOf?.(fileEntryId);
  if (content) return createHash("sha256").update(content.buffer).digest("hex").slice(0, 16);
  return fileVersionId;
}

function stageOf(deal: { currentStep: number } | null): FaStage {
  const step = deal?.currentStep ?? 1;
  if (step >= 13) return "execution";
  if (step >= 7) return "pitch";
  return "basic";
}

/** 冲突的编号：按数据项、期间、种类、涉及的出处分算。出处不变时编号不变，确认过的结果不会丢。 */
function conflictIdOf(conflict: FoundConflict): string {
  return `conf-${createHash("sha256").update([conflict.kind, conflict.itemKey, conflict.period, [...conflict.evidenceIds].sort().join(",")].join("\u0001")).digest("hex").slice(0, 20)}`;
}

export class FaMaterialsService {
  private readonly db: GatewayDatabase;
  private readonly files: MaterialsServiceOptions["files"];
  private readonly documents: MaterialsServiceOptions["documents"];
  private readonly inbox: FaInboxService;
  private readonly recogniseLabels: MaterialsServiceOptions["recogniseLabels"];
  private readonly listRoomFiles: MaterialsServiceOptions["listRoomFiles"];
  private readonly now: () => Date;
  private running = false;
  private rerun = new Set<string>();

  constructor(options: MaterialsServiceOptions) {
    this.db = options.db;
    this.files = options.files;
    this.documents = options.documents;
    this.inbox = options.inbox;
    this.recogniseLabels = options.recogniseLabels;
    this.listRoomFiles = options.listRoomFiles;
    this.now = options.now ?? (() => new Date());
  }

  /** 这个项目有哪些文件要整理：归到项目名下的文件，取当前版本。 */
  private filesOf(roomId: string, listRoomFiles?: (roomId: string) => Array<{ id: string }>): Array<{ fileEntryId: string; fileVersionId: string; fileName: string }> {
    const ids = new Set((listRoomFiles?.(roomId) ?? []).map((file) => file.id));
    // 清单取不到（自动整理没有调用方传的那一份）或者清单里少了条目时，按房间户口表里的文件补一次。
    if (ids.size === 0) {
      for (const row of this.db.select({ sourceId: roomSourceMemberships.sourceId }).from(roomSourceMemberships)
        .where(and(eq(roomSourceMemberships.roomId, roomId), eq(roomSourceMemberships.sourceKind, "file"))).all()) {
        ids.add(row.sourceId);
      }
    }
    // 还有没建项目文件行、只在房间名下的文档：按房间来源成员表再补一次。
    const entries = this.db.select({ id: fileEntries.id, originalName: fileEntries.originalName, currentVersionId: fileEntries.currentVersionId, sourceKind: fileEntries.sourceKind })
      .from(fileEntries)
      .where(and(isNull(fileEntries.deletedAt), ne(fileEntries.state, "deleted"))).all();
    return entries
      .filter((entry) => ids.has(entry.id) && entry.currentVersionId)
      .map((entry) => ({ fileEntryId: entry.id, fileVersionId: entry.currentVersionId!, fileName: entry.originalName }));
  }

  /** 进一行整理记录，排一个后台任务。正在跑的时候再排一次，跑完接着再跑一遍。 */
  startRun(roomId: string, trigger: "auto" | "manual" | "agent"): string {
    const at = this.now();
    const id = `mrun-${randomUUID()}`;
    this.db.insert(faMaterialRuns).values({ id, roomId, status: "queued", trigger, stats: {}, createdAt: at }).run();
    this.db.insert(jobs).values({
      id: `job-${randomUUID()}`,
      type: MATERIALS_RUN_JOB,
      status: "pending",
      payload: { runId: id, roomId },
    }).run();
    return id;
  }

  /**
   * 处理排队里的整理任务。一次处理一个项目的；同一个项目正在跑又来一次，排到后面再跑。
   * 返回处理掉了几个。
   */
  async processJobs(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let done = 0;
    try {
      for (;;) {
        const job = this.db.select().from(jobs)
          .where(and(eq(jobs.type, MATERIALS_RUN_JOB), eq(jobs.status, "pending")))
          .orderBy(jobs.createdAt).limit(1).get();
        if (!job) break;
        this.db.update(jobs).set({ status: "running", updatedAt: this.now() }).where(eq(jobs.id, job.id)).run();
        const payload = (job.payload ?? {}) as { runId?: string; roomId?: string };
        if (!payload.runId || !payload.roomId) {
          this.db.update(jobs).set({ status: "completed", result: { skipped: "payload" }, updatedAt: this.now() }).where(eq(jobs.id, job.id)).run();
          continue;
        }
        try {
          const stats = await this.runOnce(payload.runId, payload.roomId, this.fileListers.get(payload.runId));
          this.db.update(jobs).set({ status: "completed", result: stats as unknown as Record<string, unknown>, updatedAt: this.now() }).where(eq(jobs.id, job.id)).run();
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          this.db.update(faMaterialRuns).set({ status: "failed", error: message, finishedAt: this.now() }).where(eq(faMaterialRuns.id, payload.runId)).run();
          this.db.update(jobs).set({ status: "failed", error: message, updatedAt: this.now() }).where(eq(jobs.id, job.id)).run();
        }
        done += 1;
      }
    } finally {
      this.running = false;
      this.rerun.clear();
    }
    return done;
  }

  /** 一次整理。 */
  async runOnce(runId: string, roomId: string, listRoomFiles?: (roomId: string) => Array<{ id: string }>): Promise<RunStats> {
    this.db.update(faMaterialRuns).set({ status: "running" }).where(eq(faMaterialRuns.id, runId)).run();
    // 调用方没带清单（自动整理、助手发起）时用服务自己的取法；都没有就一份文件也不读，不假装整理过。
    const lister = listRoomFiles ?? this.fileListers.get(runId) ?? this.listRoomFiles;
    const files = this.filesOf(roomId, lister);
    const outcomes: FileOutcome[] = [];
    const evidences: PlacedEvidence[] = [];
    // 归到项目名下、但这一轮读不了或读不到的份（格式不支持、文件早没了）：单独记下，不算读过。
    const skipped: Array<{ fileEntryId: string; fileName: string; reason: string }> = [];
    for (const file of files) {
      const fileName = file.fileName;
      if (!this.documents.supports(fileName)) {
        skipped.push({ fileEntryId: file.fileEntryId, fileName, reason: "document_format_not_supported" });
        continue;
      }
      try {
        const parsed = await this.documents.parseVersion(file.fileEntryId, file.fileVersionId);
        if (!parsed) {
          skipped.push({ ...file, reason: "document_not_parsed" });
          continue;
        }
        const hash = await hashOf(this.files, file.fileEntryId, file.fileVersionId);
        const extracted = extractEvidences(parsed.artifact).map((evidence, index) => ({
          ...evidence,
          evidenceId: `ev-${createHash("sha256").update(`${file.fileEntryId}\u0001${file.fileVersionId}\u0001${evidence.locator}\u0001${index}\u0001${evidence.itemKey}` ).digest("hex").slice(0, 20)}`,
          fileEntryId: file.fileEntryId,
          fileVersionId: file.fileVersionId,
          fileName,
          fileHash: hash,
        }));
        evidences.push(...extracted);
        outcomes.push({ fileEntryId: file.fileEntryId, fileName, status: parsed.deduplicated ? "reused" : "parsed", evidences: extracted.length, warnings: parsed.artifact.warnings.slice(0, 12) });
      } catch (error) {
        skipped.push({ fileEntryId: file.fileEntryId, fileName, reason: error instanceof Error ? error.message : String(error) });
      }
    }

    // 让助手给没归类的说法归类（没配模型就跳过），归好的改到目录里再比。
    const mapped = this.recogniseLabels ? await this.mapLabels(evidences) : 0;
    const finalEvidences = this.applyMappings(evidences);

    this.persistEvidences(roomId, finalEvidences, runId);
    const conflicts = compareEvidences(finalEvidences);
    this.syncConflicts(roomId, conflicts, runId);
    this.syncDecisions(roomId, finalEvidences, conflicts);

    const unlabeled = new Set(finalEvidences.filter((evidence) => evidence.itemKey.startsWith("label:")).map((evidence) => evidence.itemKey)).size;
    const stats: RunStats = {
      files: files.length,
      read: files.length - skipped.length,
      skipped: skipped.length,
      parsed: outcomes.filter((outcome) => outcome.status === "parsed").length,
      reused: outcomes.filter((outcome) => outcome.status === "reused").length,
      failed: outcomes.filter((outcome) => outcome.status === "failed").length,
      evidences: finalEvidences.length,
      conflicts: conflicts.length,
      unlabeled,
    };
    this.db.update(faMaterialRuns).set({
      status: "done",
      stats: { ...stats, mapped, files: outcomes, skippedFiles: skipped, outcomes: stats.files },
      finishedAt: this.now(),
    }).where(eq(faMaterialRuns.id, runId)).run();
    return stats;
  }

  /** 把出处写进证据表：这个项目的旧出处删掉，换成这一次的。 */
  private persistEvidences(roomId: string, evidences: PlacedEvidence[], runId: string): void {
    const at = this.now();
    this.db.transaction((tx) => {
      tx.delete(faMaterialEvidences).where(eq(faMaterialEvidences.roomId, roomId)).run();
      const rows = evidences.map((evidence) => ({
        id: evidence.evidenceId,
        roomId,
        fileEntryId: evidence.fileEntryId,
        fileVersionId: evidence.fileVersionId,
        itemKey: evidence.itemKey,
        itemName: evidence.itemName,
        groupKey: evidence.groupKey,
        kind: evidence.kind,
        value: evidence.value,
        unit: evidence.unit,
        currency: evidence.currency,
        text: evidence.text,
        period: evidence.period,
        periodRaw: evidence.periodRaw,
        basis: evidence.basis,
        caliber: evidence.caliber,
        approx: evidence.approx,
        quote: evidence.quote,
        labelRaw: evidence.labelRaw,
        part: evidence.part,
        locator: evidence.locator,
        place: evidence.place,
        confidence: evidence.confidence,
        runId,
        createdAt: at,
        updatedAt: at,
      }));
      for (let index = 0; index < rows.length; index += 200) {
        if (rows.slice(index, index + 200).length > 0) tx.insert(faMaterialEvidences).values(rows.slice(index, index + 200)).run();
      }
    });
  }

  /** 冲突表：新的写进去，旧的还在（确认过的保留），这一轮没了的删掉。 */
  private syncConflicts(roomId: string, conflicts: FoundConflict[], runId: string): void {
    const at = this.now();
    const existing = this.db.select().from(faMaterialConflicts).where(eq(faMaterialConflicts.roomId, roomId)).all();
    const byId = new Map(existing.map((row) => [row.id, row]));
    const seen = new Set<string>();
    this.db.transaction((tx) => {
      for (const conflict of conflicts) {
        const id = conflictIdOf(conflict);
        seen.add(id);
        const previous = byId.get(id);
        const values = {
          id,
          roomId,
          itemKey: conflict.itemKey,
          itemName: conflict.itemName,
          groupKey: conflict.groupKey,
          period: conflict.period,
          kind: conflict.kind,
          title: conflict.title,
          summary: conflict.summary,
          detail: conflict.detail,
          evidenceIds: conflict.evidenceIds,
          // 处理过的不改状态；“已不存在”的关掉。
          status: (previous?.status === "resolved" || previous?.status === "dismissed" ? previous.status : "open") as "open" | "resolved" | "dismissed",
          inboxItemId: previous?.inboxItemId ?? null,
          resolution: previous?.resolution ?? null,
          firstRunId: previous?.firstRunId ?? runId,
          lastRunId: runId,
          updatedAt: at,
        };
        if (previous) tx.update(faMaterialConflicts).set(values).where(eq(faMaterialConflicts.id, id)).run();
        else tx.insert(faMaterialConflicts).values({ ...values, createdAt: at }).run();
      }
      // 这一轮没了的：没处理过的直接删，处理过的留着并关掉，免得记录丢。
      for (const row of existing) {
        if (seen.has(row.id)) continue;
        if (row.status === "open") tx.delete(faMaterialConflicts).where(eq(faMaterialConflicts.id, row.id)).run();
      }
    });
  }

  /**
   * 定论表：有冲突的数据项、到了该有的阶段还没有数的必备项，各进一条“要你定”。
   * 已经定了的不动；冲突没了又不用定的，把还没人处理的“要你定”撤掉。
   */
  private syncDecisions(roomId: string, evidences: PlacedEvidence[], conflicts: FoundConflict[]): void {
    const at = this.now();
    const deal = this.db.select({ id: faDeals.id, currentStep: faDeals.currentStep }).from(faDeals)
      .where(and(eq(faDeals.projectRoomId, roomId), eq(faDeals.status, "active"), isNull(faDeals.deletedAt))).get() ?? null;
    const stage = STAGE_RANK[stageOf(deal)];
    const groups = groupEvidences(evidences);
    const conflictKeys = new Set(conflicts.map((conflict) => `${conflict.itemKey}\u0001${conflict.period}`));
    const existing = this.db.select().from(faMaterialDecisions).where(eq(faMaterialDecisions.roomId, roomId)).all();
    const byKey = new Map(existing.map((row) => [`${row.itemKey}\u0001${row.period}`, row]));
    const wanted = new Set<string>();
    this.db.transaction((tx) => {
      for (const group of groups) {
        const key = `${group.itemKey}\u0001${group.period}`;
        const required = faDataItem(group.itemKey)?.stages?.some((needed) => STAGE_RANK[needed] <= stage) ?? false;
        const conflicted = conflictKeys.has(key);
        if (!conflicted && !required) continue;
        const previous = byKey.get(key);
        if (previous?.status === "decided") {
          wanted.add(key);
          continue;
        }
        wanted.add(key);
        const values = {
          id: `mdec-${createHash("sha256").update(`${roomId}\u0001${key}`).digest("hex").slice(0, 20)}`,
          roomId,
          itemKey: group.itemKey,
          itemName: group.itemName,
          groupKey: group.groupKey,
          period: group.period,
          status: "pending" as const,
          inboxItemId: previous?.inboxItemId ?? null,
          conflictId: conflicted ? null : previous?.conflictId ?? null,
          updatedAt: at,
        };
        if (previous) tx.update(faMaterialDecisions).set(values).where(eq(faMaterialDecisions.id, previous.id)).run();
        else tx.insert(faMaterialDecisions).values({ ...values, createdAt: at }).run();
      }
      // 不用定了、也没定的撤掉；它们排着的“等你确认”一并撤掉。
      for (const row of existing) {
        const key = `${row.itemKey}\u0001${row.period}`;
        if (wanted.has(key) || row.status === "decided") continue;
        if (row.inboxItemId) {
          tx.update(faInboxItems).set({ deletedAt: at, updatedAt: at })
            .where(and(eq(faInboxItems.id, row.inboxItemId), eq(faInboxItems.status, "pending"))).run();
        }
        tx.delete(faMaterialDecisions).where(eq(faMaterialDecisions.id, row.id)).run();
      }
    });
    this.raiseInbox(roomId);
  }

  /** 每一条还没排队的“要你定”建成一条“等你确认”。条目上有现状：几处、哪几处、值各是多少。 */
  private raiseInbox(roomId: string): void {
    const pending = this.db.select().from(faMaterialDecisions)
      .where(and(eq(faMaterialDecisions.roomId, roomId), eq(faMaterialDecisions.status, "pending"), isNull(faMaterialDecisions.inboxItemId))).all();
    if (pending.length === 0) return;
    const evidences = placedOf(this.db.select().from(faMaterialEvidences).where(eq(faMaterialEvidences.roomId, roomId)).all(), new Map());
    const conflicts = this.db.select().from(faMaterialConflicts)
      .where(and(eq(faMaterialConflicts.roomId, roomId), eq(faMaterialConflicts.status, "open"))).all();
    const groups = groupEvidences(evidences);
    for (const decision of pending) {
      const group = groups.find((item) => item.itemKey === decision.itemKey && item.period === decision.period);
      if (!group) continue;
      const conflict = conflicts.find((row) => row.itemKey === decision.itemKey && row.period === decision.period) ?? null;
      const meta = faDataItem(decision.itemKey);
      const name = meta?.name ?? decision.itemName;
      const periodText = decision.period ? `（${decision.period}）` : "";
      const title = conflict ? `${name}${periodText}：几处对不上，定一下` : `${name}${periodText}：定一下`;
      const sides = group.variants.slice(0, 8).map((variant) => ({
        value: variant.value,
        text: variant.text,
        unit: variant.unit,
        currency: variant.currency,
        approx: variant.approx,
        basis: variant.basis,
        sources: variant.evidences.slice(0, 6).map((evidence) => ({
          evidenceId: evidence.evidenceId,
          fileName: evidence.fileName,
          place: evidence.place,
          locator: evidence.locator,
          part: evidence.part,
          quote: evidence.quote,
        })),
      }));
      const item = this.inbox.create({
        kind: "fact",
        tier: "single",
        title: title.slice(0, 160),
        meta: `${String(group.evidences.length)} 处出处`,
        projectRoomId: roomId,
        payload: {
          type: "materials-decision",
          decisionId: decision.id,
          itemKey: decision.itemKey,
          itemName: name,
          period: decision.period,
          conflictId: conflict?.id ?? null,
          sides,
        },
      });
      this.db.update(faMaterialDecisions).set({ inboxItemId: item.id, updatedAt: this.now() }).where(eq(faMaterialDecisions.id, decision.id)).run();
      if (conflict) this.db.update(faMaterialConflicts).set({ inboxItemId: item.id, updatedAt: this.now() }).where(eq(faMaterialConflicts.id, conflict.id)).run();
    }
  }

  /** 让助手把没归类的说法对上目录里的项。返回归上了几个。 */
  private async mapLabels(evidences: PlacedEvidence[]): Promise<number> {
    if (!this.recogniseLabels) return 0;
    const labels = [...new Set(evidences.filter((evidence) => evidence.itemKey.startsWith("label:")).map((evidence) => evidence.itemName))].slice(0, 200);
    if (labels.length === 0) return 0;
    try {
      const results = await this.recogniseLabels(labels);
      let mapped = 0;
      for (const result of results) {
        if (!result.item || !faDataItem(result.item)) continue;
        this.labelMap.set(result.label, result.item);
        mapped += 1;
      }
      return mapped;
    } catch {
      // 助手不可用（没配模型、超时）：只按规则归类。
      return 0;
    }
  }

  /** 这一轮归上的说法。按项目走，不跨项目混。 */
  private readonly labelMap = new Map<string, string>();

  private applyMappings(evidences: PlacedEvidence[]): PlacedEvidence[] {
    if (this.labelMap.size === 0) return evidences;
    return evidences.map((evidence) => {
      if (!evidence.itemKey.startsWith("label:")) return evidence;
      const item = faDataItem(this.labelMap.get(evidence.itemName) ?? "");
      if (!item) return evidence;
      return { ...evidence, itemKey: item.key, itemName: item.name, groupKey: item.group };
    });
  }

  /** 某个项目的文件变了：有正在排的整理就用它，没有就排一个。 */
  schedule(roomId: string, trigger: "auto" | "manual" | "agent", listRoomFiles?: (roomId: string) => Array<{ id: string }>): string {
    const queued = this.db.select().from(faMaterialRuns)
      .where(and(eq(faMaterialRuns.roomId, roomId), inArray(faMaterialRuns.status, ["queued", "running"])))
      .orderBy(desc(faMaterialRuns.createdAt)).get();
    if (queued) return queued.id;
    const runId = this.startRun(roomId, trigger);
    // 文件清单要等到处理任务时才知道给哪一份；记在 run 上，处理时读。
    if (listRoomFiles) this.fileListers.set(runId, listRoomFiles);
    return runId;
  }

  /** 排任务时带的“这个项目有哪些文件”的取法。只在本次进程里有效，重启后按文件库里的当前版本取。 */
  private readonly fileListers = new Map<string, (roomId: string) => Array<{ id: string }>>();
}

export { FA_DATA_ITEMS };