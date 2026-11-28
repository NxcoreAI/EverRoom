/**
 * FA 待确认队列：分级确认制的落点（总方案 7.5 节）。
 *
 * - 逐条确认 / 批量确认：AI 整理出的建议先停在 pending，人确认后才写档案。
 * - 自动入库：低风险的整理直接生效（applied），人可以在"已自动入库"里撤销。
 *
 * 会后反馈的明细（三路文本、原因、重启条件）留在 fa_meeting_feedbacks，队列行只
 * 存指针和队列专属的内容（档位、对话引导语、拟写入的接触记录与任务）。
 *
 * 确认不包事务：现有服务不接受事务句柄。步骤按可重试的顺序排——幂等的接触记录
 * 先写，反馈回写对"已确认"做兼容，队列状态最后落。
 *
 * 确认会后反馈时，旧表和新表都写。新表是 fa-data 的对接记录和跟进待办，走 FaDataService，
 * 来源记人工，依据是这条队列行。新表写不进去不算确认失败，原因记在队列行的 writes.skipped 里。
 * 机构档案页还在读旧表，旧表留到内容区改版的五段做完以后再清理。
 */
import { and, count, desc, eq, gte, inArray, isNull, lt, type SQL } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faExtIdMap, faInboxItems, roomEntityFacts, roomLocalActions } from "../../infrastructure/database/schema.js";
import { dateInTimezone } from "../diary/utils.js";
import { FaFeedbackService, writeConfirmedFact, type FaFeedbackDraftInput } from "../fa-archive/feedback.js";
import { ensureFaLocalData } from "../fa-data/backfill.js";
import { FaDataError } from "../fa-data/errors.js";
import type { FaWriteSource } from "../fa-data/rules.js";
import { FaDataService, type FaWriteContext } from "../fa-data/service.js";
import { FaEngagementService, type FaEngagementFields } from "./engagements.js";
import {
  asRecord,
  asString,
  autoWritesOf,
  feedbackPayloadOf,
  signalPayloadOf,
  type FaAutoWrites,
  type FaInboxTask,
} from "./inbox-payload.js";
import type { FaInboxKindHandler } from "./inbox-handler.js";
import type { FaInboxCreateInput, FaInboxRow, FaInboxStatus, FaInboxTier } from "./inbox-types.js";
import {
  FaWorkbenchError,
  clip,
  requireRoomOfKind,
  roomRefsById,
  systemTimezone,
  type FaWorkbenchEnv,
} from "./shared.js";

export interface FaInboxListFilter {
  status?: FaInboxStatus;
  tier?: FaInboxTier;
  projectRoomId?: string;
  limit?: number;
}

export interface FaFeedbackConfirmEdits {
  projectUpdates?: string;
  personSignals?: string;
  institutionSignals?: string;
  reopenConditions?: string;
  passReasons?: string[];
  /** 覆盖队列里拟写入的接触记录；null = 不动接触记录。 */
  engagement?: FaEngagementFields | null;
  /** 覆盖队列里拟生成的任务；null = 不生成。 */
  task?: FaInboxTask | null;
}

/** 确认时写进新表的内容，记在队列行的 writes 里。没写成的连同原因记在 skipped。 */
export interface FaConfirmNewTables {
  /** 新表里对接记录（deal_tracklog）的编号；没写是 null。 */
  tracklogId: string | null;
  /** 新表里跟进待办（deal_todos）的编号；没建是 null。 */
  todoId: string | null;
  skipped: Array<{ table: string; reason: string }>;
}

interface FaInboxInsertInput {
  kind: FaInboxCreateInput["kind"];
  tier: FaInboxTier;
  status: FaInboxStatus;
  title: string;
  meta?: string | null;
  occurredAt?: Date | undefined;
  projectRoomId: string;
  institutionRoomId?: string | null;
  personRoomId?: string | null;
  sourceRef?: string | null;
  payload: Record<string, unknown>;
  writes?: Record<string, unknown>;
}

/** "2026-11-25" 或 "2026-11-25 10:00"，按本地时间解析；解析不了返回 null。 */
function parseMeetingAt(text: string | null | undefined): Date | null {
  if (!text) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/.exec(text.trim());
  if (!match) return null;
  const date = new Date(
    Number(match[1]), Number(match[2]) - 1, Number(match[3]),
    Number(match[4] ?? 0), Number(match[5] ?? 0), 0, 0,
  );
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 只留给了值的列：没给的列不改，和旧表接触记录的做法一致。 */
const defined = (values: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));

const contactIdsOf = (row: Record<string, unknown>): string[] =>
  Array.isArray(row.contact_ids) ? row.contact_ids.filter((item): item is string => typeof item === "string") : [];

/** 接口上时间的写法：带时区的 ISO 字符串。无效的时间当空。 */
const isoOf = (date: Date | null): string | null => (date && Number.isFinite(date.getTime()) ? date.toISOString() : null);

type FaNewTableRef = { dealId: string | null; firmId: string | null; contactId: string | null };

export class FaInboxService {
  private readonly db: GatewayDatabase;
  private readonly feedback: FaFeedbackService;
  private readonly engagements: FaEngagementService;
  /** 确认时写新表走它：规则和活动记录都在那条接口里。 */
  private readonly faData: FaDataService;
  private readonly now: () => Date;
  private readonly timezone: string;
  /** 别的模块登记进来的条目种类（例如会议的会后整理）。见 inbox-handler.ts。 */
  private readonly handlers: readonly FaInboxKindHandler[];

  constructor(
    db: GatewayDatabase,
    env: FaWorkbenchEnv = { now: () => new Date(), timezone: systemTimezone() },
    faData?: FaDataService,
    handlers: readonly FaInboxKindHandler[] = [],
  ) {
    this.db = db;
    this.now = env.now;
    this.timezone = env.timezone;
    this.feedback = new FaFeedbackService(db);
    this.engagements = new FaEngagementService(db);
    this.faData = faData ?? new FaDataService(db, this.now);
    this.handlers = handlers;
  }

  /** 这一条归哪个登记过的处理器管。原来就有的两种（会后反馈、机构信号）不走这里。 */
  private handlerOf(item: FaInboxRow): FaInboxKindHandler | null {
    return this.handlers.find((handler) => handler.kinds.includes(item.kind)) ?? null;
  }

  /** 本地当前用户的编号，接口上的确认人记它。登录接上以前只有一个人；还没有这一行时是 null。 */
  localUserId(): string | null {
    return asString(this.faData.list("profiles", {}).items[0]?.id);
  }

  get(id: string): FaInboxRow | null {
    return this.db.select().from(faInboxItems)
      .where(and(eq(faInboxItems.id, id), isNull(faInboxItems.deletedAt))).get() ?? null;
  }

  list(filter: FaInboxListFilter = {}): FaInboxRow[] {
    const conditions: SQL[] = [isNull(faInboxItems.deletedAt)];
    if (filter.status) conditions.push(eq(faInboxItems.status, filter.status));
    if (filter.tier) conditions.push(eq(faInboxItems.tier, filter.tier));
    if (filter.projectRoomId) conditions.push(eq(faInboxItems.projectRoomId, filter.projectRoomId));
    return this.db.select().from(faInboxItems).where(and(...conditions))
      .orderBy(desc(faInboxItems.occurredAt)).limit(filter.limit ?? 200).all();
  }

  /** 某段时间内自动入库的条目。 */
  autoWritesBetween(from: Date, to: Date): FaInboxRow[] {
    return this.db.select().from(faInboxItems).where(and(
      isNull(faInboxItems.deletedAt),
      eq(faInboxItems.tier, "auto"),
      eq(faInboxItems.status, "applied"),
      gte(faInboxItems.occurredAt, from),
      lt(faInboxItems.occurredAt, to),
    )).orderBy(desc(faInboxItems.occurredAt)).limit(200).all();
  }

  /** 某段时间内处理过的条目：已确认、已驳回、已撤销。 */
  handledBetween(from: Date, to: Date): FaInboxRow[] {
    return this.db.select().from(faInboxItems).where(and(
      isNull(faInboxItems.deletedAt),
      inArray(faInboxItems.status, ["confirmed", "rejected", "undone"]),
      gte(faInboxItems.resolvedAt, from),
      lt(faInboxItems.resolvedAt, to),
    )).orderBy(desc(faInboxItems.resolvedAt)).limit(200).all();
  }

  /** 各项目待确认的条数。 */
  pendingCountByProject(): Map<string, number> {
    const rows = this.db.select({ projectRoomId: faInboxItems.projectRoomId, count: count() })
      .from(faInboxItems)
      .where(and(isNull(faInboxItems.deletedAt), eq(faInboxItems.status, "pending")))
      .groupBy(faInboxItems.projectRoomId).all();
    return new Map(rows.map((row) => [row.projectRoomId, Number(row.count)]));
  }

  create(input: FaInboxCreateInput): FaInboxRow {
    requireRoomOfKind(this.db, input.projectRoomId, "项目");
    if (input.institutionRoomId) requireRoomOfKind(this.db, input.institutionRoomId, "机构");
    return this.insert({ ...input, tier: input.tier, status: "pending" });
  }

  /** 从一场会议的整理结果建待确认条目：先落反馈草稿，再建指向它的队列行。 */
  createFromFeedbackDraft(
    input: FaFeedbackDraftInput & {
      tier: Exclude<FaInboxTier, "auto">;
      lead?: string | null;
      scheduleActionId?: string | null;
      engagement?: FaEngagementFields | null;
      task?: FaInboxTask | null;
    },
  ): FaInboxRow {
    requireRoomOfKind(this.db, input.roomId, "项目");
    if (input.institutionRoomId) requireRoomOfKind(this.db, input.institutionRoomId, "机构");
    const draft = this.feedback.createDraft(input);
    const names = roomRefsById(this.db, [input.roomId, input.institutionRoomId ?? "", input.personRoomId ?? ""]);
    const projectTitle = names.get(input.roomId)?.title ?? null;
    const title = (input.institutionRoomId ? names.get(input.institutionRoomId)?.title : null)
      ?? (input.personRoomId ? names.get(input.personRoomId)?.title : null)
      ?? projectTitle
      ?? input.roomId;
    return this.insert({
      kind: "feedback",
      tier: input.tier,
      status: "pending",
      title,
      meta: projectTitle,
      occurredAt: parseMeetingAt(input.meetingAt) ?? undefined,
      projectRoomId: input.roomId,
      institutionRoomId: input.institutionRoomId ?? null,
      personRoomId: input.personRoomId ?? null,
      sourceRef: draft.id,
      payload: {
        feedbackId: draft.id,
        lead: clip(input.lead, 500),
        scheduleActionId: clip(input.scheduleActionId, 200),
        engagement: input.engagement ? { ...input.engagement } : null,
        task: input.task
          ? { title: input.task.title, assignee: input.task.assignee, dueAt: input.task.dueAt.toISOString() }
          : null,
      },
    });
  }

  /** 低风险整理直接生效，并记下写了什么以便撤销。 */
  createAuto(input: Omit<FaInboxCreateInput, "tier"> & { writes: FaAutoWrites }): FaInboxRow {
    requireRoomOfKind(this.db, input.projectRoomId, "项目");
    return this.insert({
      ...input,
      tier: "auto",
      status: "applied",
      writes: { factGroupKey: input.writes.factGroupKey, taskIds: input.writes.taskIds, todoIds: input.writes.todoIds ?? [] },
    });
  }

  /** 撤销一条自动入库：删掉它写入的事实与任务，条目标为已撤销。 */
  undoAuto(id: string, confirmedBy: string): FaInboxRow {
    const item = this.get(id);
    if (!item || item.tier !== "auto" || item.status !== "applied") {
      throw new FaWorkbenchError(`inbox_auto_not_undoable:${id}`);
    }
    const writes = autoWritesOf(item);
    const at = this.now();
    // 新表的待办先删。它们各走一个事务，放不进下面那个事务里；已经不在的当作删过。
    for (const todoId of writes.todoIds ?? []) {
      try {
        this.faData.remove("deal_todos", todoId, { evidence: { kind: "inbox-undo", itemId: item.id } });
      } catch (error) {
        if (!(error instanceof FaDataError) || error.code !== "record_not_found") throw error;
      }
    }
    this.db.transaction((tx) => {
      if (writes.factGroupKey) {
        tx.delete(roomEntityFacts).where(eq(roomEntityFacts.evidenceGroupKey, writes.factGroupKey)).run();
      }
      if (writes.taskIds.length > 0) {
        tx.update(roomLocalActions).set({ deletedAt: at, updatedAt: at })
          .where(inArray(roomLocalActions.id, writes.taskIds)).run();
      }
      tx.update(faInboxItems).set({
        status: "undone", resolvedBy: clip(confirmedBy, 120), resolvedAt: at, updatedAt: at,
      }).where(eq(faInboxItems.id, item.id)).run();
    });
    return this.get(item.id)!;
  }

  /** source 是谁替用户点的确认：界面上是人，默认 human；助手转达用户的确认时传 agent。 */
  confirm(id: string, confirmedBy: string, edits: FaFeedbackConfirmEdits = {}, source: FaWriteSource = "human"): FaInboxRow {
    const item = this.requirePending(id);
    if (item.kind === "feedback") return this.confirmFeedback(item, confirmedBy, edits, source);
    if (item.kind === "signal") return this.confirmSignal(item, confirmedBy);
    const handler = this.handlerOf(item);
    if (handler) {
      const applied = handler.confirm(item, confirmedBy, { ...edits }, source);
      return this.resolve(item, "confirmed", confirmedBy, applied.writes);
    }
    throw new FaWorkbenchError(`inbox_kind_unconfirmable:${item.kind}`);
  }

  reject(id: string, confirmedBy: string): FaInboxRow {
    const item = this.requirePending(id);
    if (item.kind === "feedback") {
      const draft = this.feedback.get(feedbackPayloadOf(item).feedbackId);
      if (draft.status === "draft") this.feedback.dismiss(draft.id);
    } else if (item.kind !== "signal") {
      const handler = this.handlerOf(item);
      if (!handler) throw new FaWorkbenchError(`inbox_kind_unconfirmable:${item.kind}`);
      return this.resolve(item, "rejected", confirmedBy, handler.reject(item, confirmedBy).writes);
    }
    return this.resolve(item, "rejected", confirmedBy, null);
  }

  /** 批量确认：先逐条校验，全部通过才开始写，避免写一半才报错。 */
  confirmMany(ids: string[], confirmedBy: string): FaInboxRow[] {
    if (ids.length === 0) throw new FaWorkbenchError("inbox_ids_required");
    const items = ids.map((id) => this.requirePending(id));
    for (const item of items) this.assertConfirmable(item);
    return items.map((item) => this.confirm(item.id, confirmedBy));
  }

  private assertConfirmable(item: FaInboxRow): void {
    if (item.kind === "signal") return;
    if (item.kind !== "feedback") {
      const handler = this.handlerOf(item);
      if (!handler) throw new FaWorkbenchError(`inbox_kind_unconfirmable:${item.kind}`);
      handler.assertConfirmable?.(item);
      return;
    }
    const draft = this.feedback.get(feedbackPayloadOf(item).feedbackId);
    if (draft.status === "dismissed") {
      throw new FaWorkbenchError(`feedback_not_confirmable:${draft.id}:${draft.status}`);
    }
    if ((draft.disposition === "pass" || draft.disposition === "watch") && !(draft.passReasons?.length)) {
      throw new FaWorkbenchError("pass_reason_required");
    }
  }

  private confirmFeedback(item: FaInboxRow, confirmedBy: string, edits: FaFeedbackConfirmEdits, source: FaWriteSource): FaInboxRow {
    const payload = feedbackPayloadOf(item);
    const draft = this.feedback.get(payload.feedbackId);
    if (draft.status === "dismissed") {
      throw new FaWorkbenchError(`feedback_not_confirmable:${draft.id}:${draft.status}`);
    }
    const reasons = edits.passReasons ?? draft.passReasons ?? [];
    if ((draft.disposition === "pass" || draft.disposition === "watch") && reasons.length === 0) {
      throw new FaWorkbenchError("pass_reason_required");
    }
    const reopenConditions = edits.reopenConditions ?? draft.reopenConditions ?? null;
    const engagementFields = edits.engagement !== undefined ? edits.engagement : payload.engagement;
    const task = edits.task !== undefined ? edits.task : payload.task;
    // 写新表时的来源和依据。
    const context: FaWriteContext = { source, evidence: { kind: "feedback", itemId: item.id, draftId: draft.id } };
    const fresh: FaConfirmNewTables = { tracklogId: null, todoId: null, skipped: [] };
    const { lastContactAt, personRoomId, ...rest } = engagementFields ?? {};
    const contactRoomId = personRoomId !== undefined ? personRoomId : draft.personRoomId ?? null;

    // 1) 接触记录：幂等，重试安全。带了参会机构的反馈一定会更新接触记录——
    //    态度、原因、重启条件来自反馈本身，拒绝本身就是接触结论；拟定内容有则一并写入。
    let engagementId: string | null = null;
    if (draft.institutionRoomId) {
      const engagement = this.engagements.upsert({
        projectRoomId: draft.roomId,
        institutionRoomId: draft.institutionRoomId,
        ...rest,
        personRoomId: contactRoomId,
        disposition: draft.disposition,
        reasons,
        reopenCondition: reopenConditions,
        lastContactAt: lastContactAt ?? item.occurredAt,
        status: rest.status ?? (draft.disposition === "pass" && !reopenConditions ? "out" : "active"),
      });
      engagementId = engagement.id;
    }

    // 2) 反馈回写：草稿才回写；已确认的复用结果（上一次在回写后中断的重试）。
    let taskId: string | null;
    let writtenFacts: string[] = [];
    if (draft.status === "draft") {
      const feedbackEdits: {
        projectUpdates?: string;
        personSignals?: string;
        institutionSignals?: string;
        reopenConditions?: string;
        followUpTitle?: string;
        followUpDueAt?: string;
        followUpAssignee?: string;
      } = {};
      if (edits.projectUpdates !== undefined) feedbackEdits.projectUpdates = edits.projectUpdates;
      if (edits.personSignals !== undefined) feedbackEdits.personSignals = edits.personSignals;
      if (edits.institutionSignals !== undefined) feedbackEdits.institutionSignals = edits.institutionSignals;
      if (edits.reopenConditions !== undefined) feedbackEdits.reopenConditions = edits.reopenConditions;
      if (task) {
        feedbackEdits.followUpTitle = task.title;
        feedbackEdits.followUpDueAt = task.dueAt.toISOString();
        if (task.assignee) feedbackEdits.followUpAssignee = task.assignee;
      }
      const confirmed = this.feedback.confirm(draft.id, confirmedBy, {
        edits: feedbackEdits,
        createFollowUpTask: task !== null,
      });
      taskId = confirmed.applyResult.taskId;
      writtenFacts = confirmed.applyResult.writtenFacts;
    } else {
      taskId = typeof draft.applyResult?.taskId === "string" ? draft.applyResult.taskId : null;
    }

    // 3) 新表：先是对接记录，再是跟进待办。旧表都写完了，所以新表写不进去不算确认失败。
    const ref: FaNewTableRef = this.newTableRefOf(draft, contactRoomId, fresh.skipped);
    if (draft.institutionRoomId) {
      fresh.tracklogId = this.writeTracklog(context, ref, engagementId, {
        disposition: draft.disposition,
        reasons,
        reopenCondition: reopenConditions,
        step: rest.step,
        nextAction: rest.nextAction,
        nextDueAt: rest.nextDueAt,
        owed: rest.owed,
        note: rest.note,
        lastContactAt: lastContactAt ?? item.occurredAt,
        out: (rest.status ?? (draft.disposition === "pass" && !reopenConditions ? "out" : "active")) === "out",
      }, fresh.skipped);
    }
    // 旧任务建成了才建新表的待办。确认在落队列状态以前中断的话，队列行上已经记着编号，重试不再建第二条。
    const knownTodoId = asString(asRecord(item.writes)?.todoId);
    if (knownTodoId !== null) fresh.todoId = knownTodoId;
    else if (taskId !== null) fresh.todoId = this.writeTodo(item, context, ref.dealId, taskId, fresh.skipped);

    // 4) 队列状态最后落。
    return this.resolve(item, "confirmed", confirmedBy, { feedbackId: draft.id, engagementId, taskId, writtenFacts, ...fresh });
  }

  /**
   * 新表的行按房间编号找：项目、机构、投资人各一行。找不到就先把旧数据抄一遍再找——
   * 应用里新建的项目和机构，要等抄过才有新表的行。抄过还找不到的记进 skipped，这次就不写它。
   */
  private newTableRefOf(
    draft: { roomId: string; institutionRoomId: string | null },
    personRoomId: string | null,
    skipped: FaConfirmNewTables["skipped"],
  ): FaNewTableRef {
    const firmRoomId = draft.institutionRoomId;
    const find = (): FaNewTableRef => ({
      dealId: asString(this.faData.list("deals", { room_id: draft.roomId }).items[0]?.id),
      firmId: firmRoomId === null ? null : asString(this.faData.list("investment_firms", { room_id: firmRoomId }).items[0]?.id),
      contactId: personRoomId === null ? null : asString(this.faData.list("investor_contacts", { room_id: personRoomId }).items[0]?.id),
    });
    let ref = find();
    if (ref.dealId === null || (firmRoomId !== null && ref.firmId === null) || (personRoomId !== null && ref.contactId === null)) {
      try {
        ensureFaLocalData(this.db, this.now());
        ref = find();
      } catch (error) {
        skipped.push({ table: "backfill", reason: `抄旧数据失败：${error instanceof Error ? error.message : String(error)}` });
      }
    }
    if (ref.dealId === null) skipped.push({ table: "fa_projects", reason: `项目房间 ${draft.roomId} 在新表里没有对应的行` });
    if (firmRoomId !== null && ref.firmId === null) {
      skipped.push({ table: "fa_investment_firms", reason: `机构房间 ${firmRoomId} 在新表里没有对应的行` });
    }
    if (personRoomId !== null && ref.contactId === null) {
      skipped.push({ table: "investor_contacts", reason: `人物房间 ${personRoomId} 在新表里没有对应的行，对接记录不带联系人` });
    }
    return ref;
  }

  /**
   * 新表的对接记录：一个项目乘一家机构一行，有就改、没有就建。
   * 顺带在旧编号对照表里记一笔，抄旧数据时就知道这条接触记录已经抄过，不会再建一行。
   */
  private writeTracklog(
    context: FaWriteContext,
    ref: FaNewTableRef,
    engagementId: string | null,
    fields: {
      disposition: string;
      reasons: string[];
      reopenCondition: string | null;
      step: string | null | undefined;
      nextAction: string | null | undefined;
      nextDueAt: Date | null | undefined;
      owed: string | null | undefined;
      note: string | null | undefined;
      lastContactAt: Date;
      /** 明确拒绝且没有重启条件：跟进状态记 Pass。 */
      out: boolean;
    },
    skipped: FaConfirmNewTables["skipped"],
  ): string | null {
    if (ref.dealId === null || ref.firmId === null) {
      skipped.push({ table: "deal_tracklog", reason: "项目或机构在新表里没有对应的行，对接记录没有写进新表" });
      return null;
    }
    const values = defined({
      disposition: fields.disposition,
      reasons: fields.reasons,
      reopen_condition: fields.reopenCondition,
      step: fields.step,
      next_action: fields.nextAction,
      next_due_at: fields.nextDueAt === undefined ? undefined : isoOf(fields.nextDueAt),
      owed: fields.owed,
      note: fields.note,
      last_contact_at: dateInTimezone(fields.lastContactAt, this.timezone),
      contact_id: ref.contactId ?? undefined,
      follow_status: fields.out ? "Pass" : undefined,
    });
    try {
      const existing = this.faData.list("deal_tracklog", { deal_id: ref.dealId, firm_id: ref.firmId }).items[0];
      if (existing === undefined) {
        const created = this.faData.create("deal_tracklog", { deal_id: ref.dealId, firm_id: ref.firmId, ...values }, context);
        this.mapEngagement(engagementId, String(created.id));
        return String(created.id);
      }
      const id = String(existing.id);
      // 联系人补进清单，已有的不清掉。
      const known = contactIdsOf(existing);
      if (ref.contactId !== null && !known.includes(ref.contactId)) values.contact_ids = [...known, ref.contactId];
      this.faData.update("deal_tracklog", id, values, context);
      this.mapEngagement(engagementId, id);
      return id;
    } catch (error) {
      this.noteSkipped(skipped, "deal_tracklog", error);
      return null;
    }
  }

  /** 新表的跟进待办，照旧任务那一行建：标题、截止时间、备注相同，负责人是本地当前用户。 */
  private writeTodo(
    item: FaInboxRow,
    context: FaWriteContext,
    dealId: string | null,
    taskId: string,
    skipped: FaConfirmNewTables["skipped"],
  ): string | null {
    if (dealId === null) {
      skipped.push({ table: "deal_todos", reason: "项目在新表里没有对应的行，跟进待办没有写进新表" });
      return null;
    }
    try {
      const task = this.db.select().from(roomLocalActions).where(eq(roomLocalActions.id, taskId)).get();
      if (!task?.dueAt) {
        skipped.push({ table: "deal_todos", reason: task ? "跟进任务没有截止时间，新表的待办必须有" : "跟进任务找不到" });
        return null;
      }
      const actor = this.localUserId();
      const todo = this.faData.create("deal_todos", {
        deal_id: dealId, title: task.title, deadline: task.dueAt.toISOString(), assignees: actor === null ? [] : [actor],
        description: task.notes ?? "",
      }, context);
      this.noteWrite(item, { todoId: String(todo.id) });
      return String(todo.id);
    } catch (error) {
      this.noteSkipped(skipped, "deal_todos", error);
      return null;
    }
  }

  /** 旧的接触记录对应新表的哪一行。有了这一笔，抄旧数据时就不会为它再建一行。 */
  private mapEngagement(engagementId: string | null, tracklogId: string): void {
    if (engagementId === null) return;
    this.db.insert(faExtIdMap).values({ id: randomUUID(), kind: "engagement", oldId: engagementId, newId: tracklogId })
      .onConflictDoNothing().run();
  }

  /** 新表的写入被接口拦下不算确认失败，记下原因；接口之外的错误照旧抛出。 */
  private noteSkipped(skipped: FaConfirmNewTables["skipped"], table: string, error: unknown): void {
    if (!(error instanceof FaDataError)) throw error;
    skipped.push({ table, reason: error.message });
  }

  /** 确认做到一半时先把新建的待办编号记在队列行上，重试时不会再建一条。 */
  private noteWrite(item: FaInboxRow, patch: Record<string, unknown>): void {
    this.db.update(faInboxItems)
      .set({ writes: { ...(asRecord(item.writes) ?? {}), ...patch }, updatedAt: this.now() })
      .where(eq(faInboxItems.id, item.id)).run();
  }

  private confirmSignal(item: FaInboxRow, confirmedBy: string): FaInboxRow {
    const payload = signalPayloadOf(item);
    const roomId = payload.scope === "person" ? item.personRoomId : item.institutionRoomId;
    if (!roomId) throw new FaWorkbenchError(`inbox_signal_room_missing:${item.id}`);
    const factGroupKey = `fa-inbox:${item.id}`;
    const label = payload.scope === "person" ? "人物观点" : "机构信号";
    const factContent = writeConfirmedFact(this.db, {
      roomId,
      content: `${label}（${dateInTimezone(item.occurredAt, this.timezone)}）：${payload.text}`,
      sourceKind: "reality-event",
      sourceId: item.id,
      evidenceGroupKey: factGroupKey,
      at: this.now(),
    });
    return this.resolve(item, "confirmed", confirmedBy, { factGroupKey, factContent, roomId });
  }

  private insert(input: FaInboxInsertInput): FaInboxRow {
    const title = input.title.trim();
    if (!title) throw new FaWorkbenchError("inbox_title_required");
    const at = this.now();
    const id = `inbox-${randomUUID()}`;
    this.db.insert(faInboxItems).values({
      id,
      kind: input.kind,
      tier: input.tier,
      status: input.status,
      title: title.slice(0, 200),
      meta: clip(input.meta, 500),
      occurredAt: input.occurredAt ?? at,
      projectRoomId: input.projectRoomId,
      institutionRoomId: clip(input.institutionRoomId, 128),
      personRoomId: clip(input.personRoomId, 128),
      sourceRef: clip(input.sourceRef, 200),
      payload: input.payload,
      writes: input.writes ?? null,
      createdAt: at,
      updatedAt: at,
    }).run();
    return this.get(id)!;
  }

  private resolve(
    item: FaInboxRow,
    status: "confirmed" | "rejected" | "undone",
    confirmedBy: string,
    writes: Record<string, unknown> | null,
  ): FaInboxRow {
    const at = this.now();
    this.db.update(faInboxItems).set({
      status, writes, resolvedBy: clip(confirmedBy, 120), resolvedAt: at, updatedAt: at,
    }).where(eq(faInboxItems.id, item.id)).run();
    return this.get(item.id)!;
  }

  private requirePending(id: string): FaInboxRow {
    const item = this.get(id);
    if (!item) throw new FaWorkbenchError(`inbox_item_not_found:${id}`);
    if (item.status !== "pending") throw new FaWorkbenchError(`inbox_item_not_pending:${id}:${item.status}`);
    return item;
  }
}
