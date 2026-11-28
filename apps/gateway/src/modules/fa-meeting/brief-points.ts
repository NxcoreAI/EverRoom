/**
 * 会前简报的要点。正文每次打开现算（在 brief.ts）；这里只管“要点”那一行的生灭：
 * 会前 24 小时内写一次，数据变了隔一小时重写，写不出来按间隔重试。
 */
import { randomUUID } from "node:crypto";
import type { faMeetingBriefs } from "../../infrastructure/database/schema.js";
import type { FaRow } from "../fa-data/rows.js";
import { briefHashOf, briefLinesOf, buildBrief, parseBriefPoints } from "./brief.js";
import { columnIs, eventsBetween, myMeetings } from "./data.js";
import { errorMessage, FaMeetingError } from "./errors.js";
import { briefPointsPrompt } from "./prompt.js";
import type { FaMeetingLogger, FaMeetingServiceDeps } from "./service.js";
import { briefByEvent, briefsOfEvents, insertBrief, updateBrief, type FaMeetingBriefRow } from "./store.js";
import { FA_MEETING_BRIEF_BEFORE_MS, FA_MEETING_BRIEF_LATE_MS, FA_MEETING_BRIEF_STALE_MS, FA_MEETING_MAX_ATTEMPTS, retryDelay } from "./timing.js";
import type { FaMeetingBrief, FaMeetingBriefPoint } from "./types.js";
import { asText } from "./text.js";

/** 服务里几个部分共用的东西。 */
export interface FaMeetingParts {
  readonly deps: FaMeetingServiceDeps;
  readonly now: () => Date;
  readonly logger: FaMeetingLogger;
  readonly hasModel: () => boolean;
}

const NO_POINTS: FaMeetingBrief["points"] = { state: "none", items: [] };

export class FaBriefPoints {
  constructor(private readonly parts: FaMeetingParts) {}

  /** 改一行简报：时间用巡检的时钟。 */
  private updateBrief(id: string, patch: Partial<typeof faMeetingBriefs.$inferInsert>): void {
    updateBrief(this.parts.deps.db, id, patch, this.parts.now());
  }

  /** 我看得到的那一场会。看不到返回 null。 */
  private visibleEvent(eventId: string): FaRow | null {
    return myMeetings(this.parts.deps.db, columnIs("id", eventId))[0] ?? null;
  }

  private buildBrief(event: FaRow, now: Date, points: FaMeetingBrief["points"]): FaMeetingBrief {
    return buildBrief({ db: this.parts.deps.db, event, timezone: this.parts.deps.timezone, now, points });
  }

  private insertBriefRow(event: FaRow): FaMeetingBriefRow {
    return insertBrief(this.parts.deps.db, {
      id: randomUUID(), eventId: String(event.id), dealId: String(event.deal_id),
      firmId: asText(event.firm_id), contactId: asText(event.contact_id), state: "pending", attempts: 0,
    }, this.parts.now());
  }

  private pointsOf(eventId: string): FaMeetingBrief["points"] {
    const row = briefByEvent(this.parts.deps.db, eventId);
    if (!row) return NO_POINTS;
    if (row.state !== "ready") return { state: row.state, items: [] };
    return { state: "ready", items: (row.points ?? []) as unknown as FaMeetingBriefPoint[] };
  }

  async read(eventId: string): Promise<FaMeetingBrief> {
    const event = this.visibleEvent(eventId);
    if (!event) throw new FaMeetingError("not_found", "这场会不在你的日历里");
    const now = this.parts.now();
    // 不到点的时候打开：只看现算的正文，不去打扰模型，也不建行。到点了（会前 24 小时内）还没试过才当场写一次。
    // 写过的不重复叫：失败的按巡检的间隔重试，要重写用 refreshBrief。
    const untilStart = new Date(String(event.start_time)).getTime() - now.getTime();
    // 和巡检同一个时限：会前 24 小时内，到会开始后 2 小时为止。
    const due = untilStart <= FA_MEETING_BRIEF_BEFORE_MS && untilStart >= -FA_MEETING_BRIEF_LATE_MS;
    let row = briefByEvent(this.parts.deps.db, eventId);
    if (!row) {
      if (!due) return this.buildBrief(event, now, NO_POINTS);
      row = this.insertBriefRow(event);
    }
    if (row.state === "pending" && row.attempts === 0) await this.generateBriefPoints(event, row, now);
    return this.buildBrief(event, now, this.pointsOf(eventId));
  }

  /** 重新写要点。上一次没写出来、或者人想再看一遍的时候用。 */
  async refresh(eventId: string): Promise<FaMeetingBrief> {
    const event = this.visibleEvent(eventId);
    if (!event) throw new FaMeetingError("not_found", "这场会不在你的日历里");
    const now = this.parts.now();
    const row = briefByEvent(this.parts.deps.db, eventId) ?? this.insertBriefRow(event);
    await this.generateBriefPoints(event, { ...row, state: "pending", attempts: 0 }, now);
    return this.buildBrief(event, now, this.pointsOf(eventId));
  }

  /** 会前 24 小时内、会开始后 2 小时内的会：要点还没写的现在写；写过但数据变了的隔一小时重写。 */
  async due(now: Date): Promise<void> {
    const events = eventsBetween(this.parts.deps.db, new Date(now.getTime() - FA_MEETING_BRIEF_LATE_MS), new Date(now.getTime() + FA_MEETING_BRIEF_BEFORE_MS));
    const rows = new Map(briefsOfEvents(this.parts.deps.db, events.map((event) => String(event.id))).map((row) => [row.eventId, row]));
    for (const event of events) {
      const row = rows.get(String(event.id));
      if (!row) {
        await this.generateBriefPoints(event, this.insertBriefRow(event), now);
        continue;
      }
      if (row.state === "pending") {
        if (row.nextAttemptAt && row.nextAttemptAt.getTime() > now.getTime()) continue;
        await this.generateBriefPoints(event, row, now);
        continue;
      }
      // 失败的等到下次启动再试；刚写过的先留着，免得每分钟都把正文算一遍。
      if (row.state !== "ready" || now.getTime() - row.updatedAt.getTime() < FA_MEETING_BRIEF_STALE_MS) continue;
      const hash = briefHashOf(this.buildBrief(event, now, NO_POINTS));
      if (hash === row.inputHash) {
        this.updateBrief(row.id, { updatedAt: now });
        continue;
      }
      await this.generateBriefPoints(event, { ...row, attempts: 0 }, now);
    }
  }

  private async generateBriefPoints(event: FaRow, row: FaMeetingBriefRow, now: Date): Promise<void> {
    try {
      const brief = this.buildBrief(event, now, NO_POINTS);
      const lines = briefLinesOf(brief);
      // 一条带编号的记录都没有，没什么可写的，也不去打扰模型。
      const points: FaMeetingBriefPoint[] = [];
      if (lines.length > 0) {
        if (!this.parts.hasModel() || !this.parts.deps.generate) throw new FaMeetingError("not_ready", "没有配置模型");
        const output = await this.parts.deps.generate(briefPointsPrompt({
          projectTitle: brief.project?.title ?? "", firmTitle: brief.firm?.title ?? null, meetingType: brief.meeting.meetingType, lines,
        }));
        points.push(...parseBriefPoints(output, new Set(lines.map((line) => line.source))));
      }
      this.updateBrief(row.id, {
        state: "ready", points, inputHash: briefHashOf(brief), generatedAt: now, attempts: 0, nextAttemptAt: null, error: null, updatedAt: now,
      });
    } catch (error) {
      const attempts = row.attempts + 1;
      const stop = attempts >= FA_MEETING_MAX_ATTEMPTS || !this.parts.hasModel();
      this.updateBrief(row.id, {
        state: stop ? "failed" : "pending", attempts, error: errorMessage(error),
        nextAttemptAt: stop ? null : new Date(now.getTime() + retryDelay(attempts)), updatedAt: now,
      });
      this.parts.logger.warn({ err: errorMessage(error), eventId: row.eventId, attempts }, "fa meeting brief points failed");
    }
  }
}
