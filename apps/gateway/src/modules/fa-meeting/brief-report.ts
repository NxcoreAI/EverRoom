/**
 * 会前简报里的“参会简报”。要点（brief-points.ts）是给去开会的人一眼扫的，
 * 这里是给负责人过目、导出的正式文本：
 * 参会简报：背景、上次说到哪、今天的议题、要问的问题、分寸，五段。
 * 会前 72 小时起写，数据变了隔一小时重写；导出在 brief-export.ts。
 * 报告用 report_state / report_attempts 自己记进度，不和要点的 state 抢。
 */
import { randomUUID } from "node:crypto";
import type { faMeetingBriefs } from "../../infrastructure/database/schema.js";
import { briefHashOf, briefLinesOf, briefSourcesOf, buildBrief, parseBriefReport } from "./brief.js";
import { columnIs, eventsBetween, myMeetings } from "./data.js";
import { errorMessage, FaMeetingError } from "./errors.js";
import { briefReportPrompt } from "./prompt.js";
import type { FaMeetingParts } from "./brief-points.js";
import { briefByEvent, briefsOfEvents, insertBrief, updateBrief, type FaMeetingBriefRow } from "./store.js";
import {
  FA_MEETING_BRIEF_LATE_MS, FA_MEETING_BRIEF_STALE_MS, FA_MEETING_REPORT_BEFORE_MS, FA_MEETING_REPORT_MAX_ATTEMPTS, FA_MEETING_REPORT_RETRY_DELAYS_MS,
} from "./timing.js";
import type { FaMeetingBrief, FaMeetingBriefReport, FaMeetingReport } from "./types.js";
import type { FaRow } from "../fa-data/rows.js";

const EMPTY: FaMeetingBriefReport = { state: "none", report: null, shareable: null, generatedAt: null };

/** 参会简报写失败以后第几次重试隔多久。 */
function reportRetryDelay(attempts: number): number {
  return FA_MEETING_REPORT_RETRY_DELAYS_MS[Math.min(attempts, FA_MEETING_REPORT_RETRY_DELAYS_MS.length) - 1] ?? FA_MEETING_REPORT_RETRY_DELAYS_MS.at(-1)!;
}

/** 行变成接口上的样子。 */
export function reportOf(row: FaMeetingBriefRow | null): FaMeetingBriefReport {
  if (!row) return EMPTY;
  const report = row.report && typeof row.report === "object" && Array.isArray((row.report as FaMeetingReport).blocks)
    ? row.report as FaMeetingReport : null;
  const shareable = typeof row.shareable === "string" && row.shareable.trim() ? row.shareable : null;
  if (!report && !shareable) {
    if (row.reportState === "failed") return { state: "failed", ...(row.error ? { error: row.error } : {}), report: null, shareable: null, generatedAt: null };
    if (row.reportState === "pending") return { state: "pending", report: null, shareable: null, generatedAt: null };
    return EMPTY;
  }
  return {
    state: "ready",
    report,
    shareable,
    generatedAt: row.reportGeneratedAt ? row.reportGeneratedAt.toISOString() : null,
  };
}

export class FaBriefReports {
  constructor(private readonly parts: FaMeetingParts) {}

  private update(id: string, patch: Partial<typeof faMeetingBriefs.$inferInsert>): void {
    updateBrief(this.parts.deps.db, id, patch, this.parts.now());
  }

  private visibleEvent(eventId: string): FaRow | null {
    return myMeetings(this.parts.deps.db, columnIs("id", eventId))[0] ?? null;
  }

  /** 现在该不该写：会前 72 小时内，到会开始后 2 小时为止。 */
  private dueOf(event: FaRow, now: Date): boolean {
    const untilStart = new Date(String(event.start_time)).getTime() - now.getTime();
    return untilStart <= FA_MEETING_REPORT_BEFORE_MS && untilStart >= -FA_MEETING_BRIEF_LATE_MS;
  }

  private ensureRow(event: FaRow): FaMeetingBriefRow {
    return briefByEvent(this.parts.deps.db, String(event.id))
      ?? insertBrief(this.parts.deps.db, {
        id: randomUUID(), eventId: String(event.id), dealId: String(event.deal_id),
        firmId: typeof event.firm_id === "string" ? event.firm_id : null,
        contactId: typeof event.contact_id === "string" ? event.contact_id : null,
        state: "pending", attempts: 0,
      }, this.parts.now());
  }

  /** 打开简报时读：还没写过、但已经到点的，当场写一次。 */
  async read(eventId: string): Promise<FaMeetingBriefReport> {
    const event = this.visibleEvent(eventId);
    if (!event) return EMPTY;
    const row = briefByEvent(this.parts.deps.db, eventId);
    const now = this.parts.now();
    const written = Boolean(row?.report || row?.shareable);
    if (!written && (!row || row.reportState !== "failed") && this.dueOf(event, now)) {
      await this.generate(event, this.ensureRow(event), now);
      return reportOf(briefByEvent(this.parts.deps.db, eventId));
    }
    return reportOf(row);
  }

  /** 重写参会简报和对外版。写不出来的人点了重写的时候用。 */
  async refresh(eventId: string): Promise<FaMeetingBriefReport> {
    const event = this.visibleEvent(eventId);
    if (!event) throw new FaMeetingError("not_found", "这场会不在你的日历里");
    const now = this.parts.now();
    await this.generate(event, this.ensureRow(event), now);
    return reportOf(briefByEvent(this.parts.deps.db, eventId));
  }

  /** 巡检：会前 72 小时内的会，没写的写，写过但底下的数据变了的隔一小时重写。 */
  async due(now: Date): Promise<void> {
    const events = eventsBetween(this.parts.deps.db, new Date(now.getTime() - FA_MEETING_BRIEF_LATE_MS), new Date(now.getTime() + FA_MEETING_REPORT_BEFORE_MS));
    const rows = new Map(briefsOfEvents(this.parts.deps.db, events.map((event) => String(event.id))).map((row) => [row.eventId, row]));
    for (const event of events) {
      const row = rows.get(String(event.id));
      if (!row) {
        await this.generate(event, this.ensureRow(event), now);
        continue;
      }
      const written = Boolean(row.report || row.shareable);
      if (!written) {
        // 还没写过：失败过的按间隔再来，最多 FA_MEETING_REPORT_MAX_ATTEMPTS 次。
        if (row.reportState === "failed") continue;
        if (row.reportNextAt && row.reportNextAt.getTime() > now.getTime()) continue;
        if (row.reportState === "pending" && row.reportAttempts >= FA_MEETING_REPORT_MAX_ATTEMPTS) continue;
        await this.generate(event, row, now);
        continue;
      }
      // 写过：数据变了才重写，一小时以内不管。
      if (row.reportState !== "ready") continue;
      // 已经写好了、概览上还没有这一条（升级以前写的、当时没记上）：补一条，不必等下一次重写。
      if (row.report) {
        const brief = buildBrief({ db: this.parts.deps.db, event, timezone: this.parts.deps.timezone, now, points: { state: "none", items: [] } });
        this.recordInsight(row.eventId, brief, (row.report as unknown as FaMeetingReport).opening ?? "", now);
      }
      if (row.reportGeneratedAt && now.getTime() - row.reportGeneratedAt.getTime() < FA_MEETING_BRIEF_STALE_MS) continue;
      const brief = buildBrief({ db: this.parts.deps.db, event, timezone: this.parts.deps.timezone, now, points: { state: "none", items: [] } });
      if (!row.inputHash || briefHashOf(brief) !== row.inputHash) await this.generate(event, row, now);
    }
  }

  private async generate(event: FaRow, row: FaMeetingBriefRow, now: Date): Promise<void> {
    try {
      if (!this.parts.hasModel() || !this.parts.deps.generate) throw new FaMeetingError("not_ready", "没有配置模型");
      const brief = buildBrief({ db: this.parts.deps.db, event, timezone: this.parts.deps.timezone, now, points: { state: "none", items: [] } });
      const lines = briefLinesOf(brief);
      if (lines.length === 0) {
        this.update(row.id, { reportState: "failed", error: "这场会前没有可用的资料" });
        return;
      }
      const sources = briefSourcesOf(lines);
      const output = await this.parts.deps.generate(briefReportPrompt({
        projectTitle: brief.project?.title ?? "",
        firmTitle: brief.firm?.title ?? null,
        meetingType: brief.meeting.meetingType,
        meetingStart: brief.meeting.startTime,
        timezone: this.parts.deps.timezone,
        lines,
        sources,
      }));
      const parsed = parseBriefReport(output, new Map(sources.map((one) => [one.source, one.title])));
      if (!parsed.report) throw new Error("模型没有写出可以用的内容");
      this.update(row.id, {
        reportState: "ready",
        report: parsed.report,
        shareable: null,
        inputHash: briefHashOf(brief),
        reportGeneratedAt: now,
        reportAttempts: 0,
        reportNextAt: null,
        error: null,
      });
      this.recordInsight(row.eventId, brief, parsed.report?.opening ?? "", now);
    } catch (error) {
      const attempts = row.reportAttempts + 1;
      const stop = attempts >= FA_MEETING_REPORT_MAX_ATTEMPTS || !this.parts.hasModel();
      this.update(row.id, {
        reportState: stop ? "failed" : "pending",
        reportAttempts: attempts,
        error: errorMessage(error),
        reportNextAt: stop ? null : new Date(now.getTime() + reportRetryDelay(attempts)),
      });
      this.parts.logger.warn({ err: errorMessage(error), eventId: row.eventId, attempts }, "fa meeting brief report failed");
    }
  }

  /**
   * 参会简报写成了，在项目的概览页留一条助手成果：本场会一条，重写不叠。
   * 没配模型、写不出来的人那边也看得到一行说明。写不进去不让简报失败：简报已经写成了。
   */
  private recordInsight(eventId: string, brief: FaMeetingBrief, opening: string, now: Date): void {
    const dealId = brief.project?.dealId;
    const roomId = brief.project?.roomId;
    if (!dealId || !roomId) return;
    const firm = brief.firm ? ` · ${brief.firm.title}` : "";
    try {
      const existing = this.parts.deps.faData
        .list("deal_insights", { deal_id: dealId, pageSize: "100" })
        .items.find((item) => item.session_id === insightSessionOf(eventId));
      const fields = {
        kind: "meeting",
        title: `会前简报 · ${brief.meeting.title}${firm}`,
        body: opening,
        document_id: null,
      };
      if (existing) this.parts.deps.faData.update("deal_insights", String(existing.id), fields, { source: "agent" });
      else this.parts.deps.faData.create("deal_insights", { deal_id: dealId, ...fields, session_id: insightSessionOf(eventId) }, { source: "agent" });
    } catch (error) {
      this.parts.logger.warn({ err: errorMessage(error), eventId, dealId, at: now.toISOString() }, "fa meeting brief insight not recorded");
    }
  }
}

/** 会前简报那一行成果挂在哪个“会话”上：一场会一个，重写认得出是同一条。 */
const insightSessionOf = (eventId: string): string => `fa-meeting-brief:${eventId}`;