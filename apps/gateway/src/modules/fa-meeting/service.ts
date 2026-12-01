/**
 * 会议前后自动化的调度和处理。
 *
 * 每分钟巡检一次，做三件事：到点的会前简报该出要点了；到点的平台该搜一遍录制了；对上项目的录制该整理了。
 * 一场会不会做两遍：平台上的一个编号在会议记录里只有一行，每一步做完都把进度记在那一行上，
 * 应用重启、补跑、重复同步都先看它到了哪一步，再从那一步接着做。
 * 人确认以前，不写任何新表。
 *
 * 按职责分在四个文件里：这里管调度、对会、整理的流程和确认；brief-points.ts 管会前简报的要点；
 * drafting.ts 管一场会的背景、默认截止时间和会议记录文档；timing.ts 是时间的默认值。
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faInboxItems, faMeetingRecords } from "../../infrastructure/database/schema.js";
import { FA_ROADSHOW_TYPE } from "../fa-data/options.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectAllWhere, selectWhere } from "../fa-data/rows.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaInboxKindHandler } from "../fa-workbench/inbox-handler.js";
import type { FaInboxRow } from "../fa-workbench/inbox-types.js";
import type { OfficeBridgeClient } from "../documents/capabilities/office-bridge-client.js";
import { FaWorkbenchError } from "../fa-workbench/shared.js";
import { FaBriefPoints } from "./brief-points.js";
import { FaBriefExports } from "./brief-export.js";
import { FaBriefReports } from "./brief-report.js";
import type { BriefExportOutcome } from "./brief-export.js";
import { applyDraft, isDraftEmpty, selectionOf, type FaMeetingApplyDeps, type FaMeetingApplyResult } from "./confirm.js";
import { colleagueNames, columnIn, columnIs, columnRange, dealRoomExists, eventInfos, eventsBetween, myKeyOf, myMeetings, roomOfDeal } from "./data.js";
import { draftContextOf, defaultDeadline, remoteOf, writeMeetingDocument } from "./drafting.js";
import { parseDraft } from "./draft.js";
import { errorMessage, FaMeetingError, FaMeetingProviderError } from "./errors.js";
import { TIME_TOLERANCE_MS, matchMeeting } from "./match.js";
import type { FaMeetingSourceProvider, FaMeetingStatusResult } from "./providers/provider.js";
import { draftPrompt, fitSegments } from "./prompt.js";
import {
  briefsOfEvents, draftedWithoutItem, dueRecords, inboxItemsOf, insertInboxItem, insertRecord,
  metaOf, recordById, recordByRemote, recordsByDeal, recordsByEvents, retryFailed, retryNoTranscript, setMeta, staleDrafting,
  supersedeInbox, updateRecord, type FaMeetingRecord,
} from "./store.js";
import { asRecord, asText, contentHash, namesMatch, strings } from "./text.js";
import { FA_MEETING_UNASSIGNED, FA_MEETING_PROVIDER_LABEL } from "./types.js";
import {
  FA_MEETING_AFTER_MEETING_MS, FA_MEETING_FEISHU_SOON_MS, FA_MEETING_FEISHU_SYNC_MS, FA_MEETING_MAX_ATTEMPTS,
  FA_MEETING_NO_TRANSCRIPT_ITEM_AFTER_READS, FA_MEETING_NO_TRANSCRIPT_MAX_READS, FA_MEETING_NO_TRANSCRIPT_RETRY_MS,
  FA_MEETING_STALE_DRAFTING_MS, FA_MEETING_STATUS_CACHE_MS, FA_MEETING_SYNC_RETRY_MS, FA_MEETING_SYNC_WINDOW_MS,
  FA_MEETING_TENCENT_DAILY_BUDGET, FA_MEETING_TENCENT_SLICES_PER_DAY, FA_MEETING_TICK_MS, dateInTimezone, nextMonthStart, retryDelay, zonedTimeToUtc,
} from "./timing.js";
import { inboxItemViews, inboxViewOf, payloadOf, projectEntriesOf, requirePayload, segmentsOf, stateOfRecord } from "./views.js";
import type {
  FaMeetingBrief, FaMeetingBriefReport, FaMeetingContent, FaMeetingDraft, FaMeetingInboxView, FaMeetingProjectEntry,
  FaMeetingProvider, FaMeetingRemote, FaMeetingState, FaMeetingStatus,
} from "./types.js";

export interface FaMeetingLogger {
  info(obj: unknown, msg: string): void;
  warn(obj: unknown, msg: string): void;
  error(obj: unknown, msg: string): void;
}

/** 本地时间从零点起算的毫秒数。一天切分就从这一刻算。 */
function msSinceMidnight(now: Date, timezone: string): number {
  const midnight = new Date(zonedTimeToUtc(dateInTimezone(now, timezone), "00:00", timezone));
  return Math.max(0, now.getTime() - midnight.getTime());
}

/** 日程里写的腾讯会议会议号（9~12 位数字）。地点里先找，其次备注。 */
function tencentMeetingCodeOf(event: Record<string, unknown>): string | null {
  for (const text of [event.location_address, event.notes]) {
    if (typeof text !== "string") continue;
    if (!/腾讯会议|voovmeeting|meeting\.tencent\.com/i.test(text)) continue;
    const code = /\b(\d{9,12})\b/.exec(text)?.[1];
    if (code) return code;
  }
  return null;
}

export interface FaMeetingServiceDeps {
  db: GatewayDatabase;
  faData: FaDataService;
  /** 项目文档的写入。给会议记录文档用，只要这一个方法。 */
  documents: {
    syncExternalMarkdown(input: { documentId: string; roomId: string; title: string; markdown: string; origin?: "native" | "import" }): Promise<unknown>;
  };
  providers: Readonly<Record<FaMeetingProvider, FaMeetingSourceProvider>>;
  /** 模型：给一段提示，返回一段输出。没有配置模型时是 null。 */
  generate: ((prompt: string) => Promise<string>) | null;
  /** 现在有没有可用的模型。运行时的配置改了以后会变；不给就看 generate 有没有。 */
  modelAvailable?: () => boolean;
  timezone: string;
  /** 腾讯会议一天可以主动搜几次。个人版 10 次，顶配 80 次。缺省按 10 次。 */
  tencentDailyBudget?: number;
  /** 可注入时钟，测试用。 */
  now?: () => Date;
  logger?: FaMeetingLogger;
  /** 导出简报用的 Word 引擎。桌面端注入才有；不给时导出如实报不可用。 */
  officeBridge?: OfficeBridgeClient | null;
}

const PROVIDERS: readonly FaMeetingProvider[] = ["tencent-meeting", "feishu"];
/** 一场会已经有这样的记录时，第二份录制不再整理。 */
const LIVE_STATES: ReadonlySet<FaMeetingRecord["state"]> = new Set(["drafting", "drafted", "confirmed"]);
const silent: FaMeetingLogger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const HOUR_MS = 3_600_000;
const syncKey = (provider: FaMeetingProvider): string => `fa_meeting:sync:${provider}`;
const pausedKey = (provider: FaMeetingProvider): string => `fa_meeting:paused:${provider}`;
/** 今天已经主动搜过腾讯会议的哪几段（一天切成 FA_MEETING_TENCENT_SLICES_PER_DAY 段）。 */
const slicesKey = (provider: FaMeetingProvider): string => `fa_meeting:slices:${provider}`;
/** 今天已经按会议号定向拉过哪几场（日历里的会刚结束时）。 */
const pullsKey = (provider: FaMeetingProvider): string => `fa_meeting:pulls:${provider}`;

export class FaMeetingService {
  /** 会前简报的要点，在 brief-points.ts。 */
  private readonly briefs: FaBriefPoints;
  /** 参会简报和对外版，在 brief-report.ts。 */
  private readonly reports: FaBriefReports;
  /** 导出 Word / PDF，在 brief-export.ts。 */
  private readonly exportBriefs: FaBriefExports;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  /** 正在整理的记录。同一条不并行整理两次。 */
  private readonly busy = new Set<string>();
  /** 人刚归到项目的录制在后台整理。下一次巡检和关停以前先等它们。 */
  private readonly pending = new Set<Promise<unknown>>();
  private readonly now: () => Date;
  private readonly logger: FaMeetingLogger;
  private readonly statuses = new Map<FaMeetingProvider, { at: number; result: FaMeetingStatusResult }>();

  constructor(private readonly deps: FaMeetingServiceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.logger = deps.logger ?? silent;
    this.briefs = new FaBriefPoints({ deps, now: this.now, logger: this.logger, hasModel: () => this.hasModel() });
    this.reports = new FaBriefReports({ deps, now: this.now, logger: this.logger, hasModel: () => this.hasModel() });
    this.exportBriefs = new FaBriefExports({ deps, now: this.now, logger: this.logger, hasModel: () => this.hasModel(), officeBridge: deps.officeBridge ?? null });
  }

  /** 改一行记录：时间一律用巡检的时钟，不用系统时钟。 */
  private updateRecord(id: string, patch: Partial<typeof faMeetingRecords.$inferInsert>): FaMeetingRecord {
    return updateRecord(this.deps.db, id, patch, this.now())!;
  }

  /** 在后台接着做的一件事：巡检和关停会等它。 */
  private track(work: Promise<unknown>): void {
    this.pending.add(work);
    void work.catch(() => undefined).finally(() => { this.pending.delete(work); });
  }

  private hasModel(): boolean {
    return this.deps.modelAvailable ? this.deps.modelAvailable() : this.deps.generate !== null;
  }

  /** 启动：上次失败的再给一轮机会，然后开始巡检。 */
  initialize(): void {
    if (this.timer) return;
    retryFailed(this.deps.db, this.now());
    this.timer = setInterval(() => { void this.tick(); }, FA_MEETING_TICK_MS);
    this.timer.unref();
    void this.tick();
  }

  async dispose(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
    await Promise.allSettled([...this.pending]);
  }

  /** 巡检一次。上一次还没做完就不重复做。接口上也能手动调。 */
  tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        // 人刚归到项目的那几场先整理完，免得巡检读到一半的状态。
        await Promise.allSettled([...this.pending]);
        const now = this.now();
        // 应用在上次整理的中途关过：停着的记录回到“等整理”。
        for (const stale of staleDrafting(this.deps.db, new Date(now.getTime() - FA_MEETING_STALE_DRAFTING_MS))) {
          if (!this.busy.has(stale.id)) this.updateRecord(stale.id, { state: "ready", updatedAt: now });
        }
        // 草稿写好了、条目还没建出来应用就关了：现在补上。
        for (const orphan of draftedWithoutItem(this.deps.db)) {
          this.ensureInbox(orphan, { kind: "draft", recordId: orphan.id }, `会后整理 · ${orphan.title}`, this.projectTitleOf(orphan.dealId ?? ""));
        }
        // 平台上暂时读不到转写的，过一会儿再读一次。
        retryNoTranscript(this.deps.db, new Date(now.getTime() - FA_MEETING_NO_TRANSCRIPT_RETRY_MS), FA_MEETING_NO_TRANSCRIPT_MAX_READS, now);
        await this.briefs.due(now);
        await this.reports.due(now);
        await this.syncDue(now);
        await this.processDue(now);
      } catch (error) {
        // 巡检是 void 调用的。这里不接住，一个坏记录就能杀死网关进程。
        this.logger.error({ err: errorMessage(error) }, "fa meeting tick failed");
      }
    })().finally(() => { this.running = null; });
    return this.running;
  }

  /* ── 状态 ── */

  async status(): Promise<FaMeetingStatus> {
    const providers: FaMeetingStatus["providers"] = [];
    const now = this.now().getTime();
    for (const provider of PROVIDERS) {
      const result = await this.statusOf(provider, true);
      const pausedUntil = metaOf(this.deps.db, pausedKey(provider));
      providers.push({
        provider,
        connected: result.ok,
        reason: result.ok ? null : result.reason ?? null,
        lastSyncAt: metaOf(this.deps.db, syncKey(provider)),
        // 过了那个时候就不算停着了，哪怕记录还没清。
        pausedUntil: pausedUntil && new Date(pausedUntil).getTime() > now ? pausedUntil : null,
      });
    }
    return { providers };
  }

  private async statusOf(provider: FaMeetingProvider, refresh = false): Promise<FaMeetingStatusResult> {
    const cached = this.statuses.get(provider);
    if (!refresh && cached && Date.now() - cached.at < FA_MEETING_STATUS_CACHE_MS) return cached.result;
    const result = await this.deps.providers[provider].status();
    this.statuses.set(provider, { at: Date.now(), result });
    return result;
  }

  /* ── 会前简报（在 brief-points.ts、brief-report.ts、brief-export.ts 里） ── */

  /** 看一场会的简报。正文现算；到点了还没写要点时当场写一次。 */
  async brief(eventId: string): Promise<FaMeetingBrief> {
    const brief = await this.briefs.read(eventId);
    return {
      ...brief,
      report: await this.reports.read(eventId),
      exports: this.exportBriefs.exportsOf(eventId),
    };
  }

  /** 重新写要点。上一次没写出来、或者人想再看一遍的时候用。 */
  async refreshBrief(eventId: string): Promise<FaMeetingBrief> {
    const brief = await this.briefs.refresh(eventId);
    return { ...brief, report: await this.reports.read(eventId), exports: this.exportBriefs.exportsOf(eventId) };
  }

  /** 重写参会简报和对外版。 */
  async refreshBriefReport(eventId: string): Promise<FaMeetingBriefReport> {
    return this.reports.refresh(eventId);
  }

  /** 导出参会简报：Word 一份，可选再加一份 PDF。两份都进文件库，编号记回简报行。 */
  async exportBrief(eventId: string, options: { pdf: boolean }): Promise<BriefExportOutcome> {
    const brief = await this.brief(eventId);
    const day = brief.meeting.startTime.slice(0, 10);
    return this.exportBriefs.export(eventId, {
      pdf: options.pdf,
      title: `${brief.project?.title ?? brief.meeting.title} · 会前简报`,
      projectTitle: brief.project?.title ?? "",
      meetingTitle: brief.meeting.title,
      meetingType: brief.meeting.meetingType,
      whenLabel: brief.meeting.startTime,
      attendees: brief.meeting.attendees,
      day,
    });
  }

  /* ── 自动搜索 ── */

  /** 手动搜一次，不看间隔。返回这一次各平台看到的录制数。 */
  async syncNow(provider?: FaMeetingProvider): Promise<{ synced: FaMeetingProvider[]; seen: number }> {
    const now = this.now();
    let seen = 0;
    const synced: FaMeetingProvider[] = [];
    for (const name of provider ? [provider] : PROVIDERS) {
      const status = await this.statusOf(name, true);
      if (!status.ok) continue;
      seen += await this.syncProvider(name, now);
      synced.push(name);
    }
    await this.processDue(this.now());
    return { synced, seen };
  }

  private async syncDue(now: Date): Promise<void> {
    for (const provider of PROVIDERS) {
      const pausedUntil = metaOf(this.deps.db, pausedKey(provider));
      if (pausedUntil && new Date(pausedUntil).getTime() > now.getTime()) continue;
      const status = await this.statusOf(provider);
      if (!status.ok) continue;
      if (provider === "tencent-meeting") {
        // 腾讯会议一天只有十几次：按切好的时间段搜。段内失败就等下一段，不在同一段里撞额度。
        if (this.tencentSliceDue(now)) await this.syncProvider(provider, now);
        await this.pullEndedMeetings(now);
        continue;
      }
      const last = metaOf(this.deps.db, syncKey(provider));
      const interval = this.syncInterval(provider, now);
      if (last && now.getTime() - new Date(last).getTime() < interval) continue;
      await this.syncProvider(provider, now, interval);
    }
  }

  /**
   * 腾讯会议今天这一次该不该搜。一天切 FA_MEETING_TENCENT_SLICES_PER_DAY 段，
   * 每段的第一个巡检点算一次；`last` 和之前搜过的时刻记在 syncKey 上，同一段里
   * 不再搜，失败也等下一段，不在同一段里撞额度。段从本地零点算，与用户的“今天”
   * 一致；对齐到整点网格，“一小时过几分钟搜一次”不会因为上次的时间抖动。
   */
  private tencentSliceDue(now: Date): boolean {
    const timezone = this.deps.timezone;
    const sliceMs = 86_400_000 / FA_MEETING_TENCENT_SLICES_PER_DAY;
    const today = dateInTimezone(now, timezone);
    const slice = Math.floor(msSinceMidnight(now, timezone) / sliceMs);
    const last = metaOf(this.deps.db, syncKey("tencent-meeting"));
    if (!last || dateInTimezone(new Date(last), timezone) !== today) return true;
    if (Math.floor(msSinceMidnight(new Date(last), timezone) / sliceMs) >= slice) return false;
    // 预算按段均摊：到第 s 段时最多用到 ceil(预算 × (s+1) / 段数)，一天 10 次不会全挤在早上。
    const budget = this.deps.tencentDailyBudget ?? FA_MEETING_TENCENT_DAILY_BUDGET;
    const allowance = Math.ceil((budget * (slice + 1)) / FA_MEETING_TENCENT_SLICES_PER_DAY);
    return this.tencentSearchesToday(now) < allowance;
  }

  /** 今天已经主动搜过几次：每次搜成功或失败都记一个时刻，按落在哪几段数。 */
  private tencentSearchesToday(now: Date): number {
    const timezone = this.deps.timezone;
    const sliceMs = 86_400_000 / FA_MEETING_TENCENT_SLICES_PER_DAY;
    const today = dateInTimezone(now, timezone);
    const marks = (metaOf(this.deps.db, slicesKey("tencent-meeting")) ?? "").split(",").filter(Boolean);
    const slices = new Set(marks
      .map((value) => new Date(value))
      .filter((value) => !Number.isNaN(value.getTime()) && dateInTimezone(value, timezone) === today)
      .map((value) => Math.floor(msSinceMidnight(value, timezone) / sliceMs)));
    return slices.size;
  }

  /** 记一笔“这个时刻主动搜过腾讯会议”。 */
  private markTencentSearch(now: Date): void {
    const marks = (metaOf(this.deps.db, slicesKey("tencent-meeting")) ?? "").split(",").filter(Boolean);
    setMeta(this.deps.db, slicesKey("tencent-meeting"), [...marks, now.toISOString()].slice(-60).join(","));
  }

  /** 飞书有一场会刚结束、又还没对上录制的那几个小时里搜得勤一点；别的时候省着额度。 */
  private syncInterval(provider: FaMeetingProvider, now: Date): number {
    const since = now.getTime() - FA_MEETING_AFTER_MEETING_MS;
    const ended = eventsBetween(this.deps.db, new Date(since), now).filter((event) => new Date(String(event.end_time)).getTime() >= since);
    const linked = new Set(recordsByEvents(this.deps.db, ended.map((event) => String(event.id))).map((record) => record.eventId));
    return ended.some((event) => !linked.has(String(event.id))) ? FA_MEETING_FEISHU_SOON_MS : FA_MEETING_FEISHU_SYNC_MS;
  }

  /**
   * 会后定向：日历里刚结束的会，日程里写着腾讯会议的会议号就按号直接找录制，
   * 不整段搜。每场每天只拉一次，一次巡检最多一场；读内容花的是 record content，
   * 不占 search 的预算。
   */
  private async pullEndedMeetings(now: Date): Promise<void> {
    const provider = this.deps.providers["tencent-meeting"];
    if (!provider.resolveMeeting) return;
    const since = now.getTime() - FA_MEETING_AFTER_MEETING_MS;
    const ended = eventsBetween(this.deps.db, new Date(since), now)
      .filter((event) => new Date(String(event.end_time)).getTime() >= since);
    if (ended.length === 0) return;
    const linked = new Set(recordsByEvents(this.deps.db, ended.map((event) => String(event.id))).map((record) => record.eventId));
    const today = dateInTimezone(now, this.deps.timezone);
    const pulls = (metaOf(this.deps.db, pullsKey("tencent-meeting")) ?? "").split(",").filter(Boolean).slice(-60);
    const target = ended.find((event) => {
      if (linked.has(String(event.id))) return false;
      const code = tencentMeetingCodeOf(event);
      return code !== null && !pulls.includes(`${today}#${code}`);
    });
    if (!target) return;
    const code = tencentMeetingCodeOf(target)!;
    try {
      const remote = await provider.resolveMeeting(code);
      if (remote) await this.ingest(remote, String(target.deal_id ?? "") || null);
    } catch (error) {
      // 失败也算今天拉过：额度有限，不为了让同一场重试而把一天的次数耗在这。
      this.logger.warn({ err: errorMessage(error), meetingCode: code }, "fa meeting targeted pull failed");
    }
    setMeta(this.deps.db, pullsKey("tencent-meeting"), [...pulls, `${today}#${code}`].slice(-60).join(","));
  }

  /** 搜一遍最近几天的录制，逐个收进来。返回看到的条数。 */
  private async syncProvider(provider: FaMeetingProvider, now: Date, interval = 0): Promise<number> {
    // 腾讯会议每搜一次（成败都算）都记一笔，一天的预算按它数。
    if (provider === "tencent-meeting") {
      this.markTencentSearch(now);
      setMeta(this.deps.db, syncKey(provider), now.toISOString());
    }
    try {
      const { items, warnings } = await this.deps.providers[provider].list({
        from: new Date(now.getTime() - FA_MEETING_SYNC_WINDOW_MS), to: now,
      });
      setMeta(this.deps.db, syncKey(provider), now.toISOString());
      // 搜成了，以前记的“停到什么时候”就不作数了。
      setMeta(this.deps.db, pausedKey(provider), null);
      if (warnings.length > 0) this.logger.info({ provider, warnings }, "fa meeting sync notes");
      for (const remote of items) await this.ingest(remote);
      return items.length;
    } catch (error) {
      if (error instanceof FaMeetingProviderError && error.code === "quota") {
        // 额度用完：今天停下，明天零点重来。腾讯会议按天计，飞书的按月计（下个月 1 号）。
        const until = provider === "tencent-meeting"
          ? new Date(zonedTimeToUtc(dateInTimezone(new Date(now.getTime() + 86_400_000), this.deps.timezone), "00:05", this.deps.timezone)).toISOString()
          : nextMonthStart(now, this.deps.timezone);
        setMeta(this.deps.db, pausedKey(provider), until);
        this.logger.warn({ provider, until }, "fa meeting sync paused: quota exceeded");
      } else {
        // 别的失败：隔十分钟再试，不要每分钟都去撞。
        setMeta(this.deps.db, syncKey(provider), new Date(now.getTime() - Math.max(0, interval - FA_MEETING_SYNC_RETRY_MS)).toISOString());
        this.logger.warn({ provider, err: errorMessage(error) }, "fa meeting sync failed");
      }
      return 0;
    }
  }

  /* ── 收进来、对会 ── */

  /**
   * 人贴了一段文字（链接或会议号）。找到的会收进来。dealId 是从哪个项目的“资料”里贴的。
   * background：收进来、对上项目就回话，整理放到后台。界面上贴的用这一种，不让人等模型；
   * 不给就等整理做完再回，测试里用。
   */
  async importText(input: string, dealId: string | null = null, background = false): Promise<{ records: FaMeetingRecord[]; reasons: string[] }> {
    const trimmed = input.trim();
    if (!trimmed) throw new FaMeetingError("invalid_input", "要贴一个链接或会议号");
    if (dealId && !selectWhere(this.deps.db, resourceOf("deals"), columnIs("id", dealId))) throw new FaMeetingError("not_found", "项目不在了");
    const reasons: string[] = [];
    const records: FaMeetingRecord[] = [];
    const order: readonly FaMeetingProvider[] = /larksuite|feishu|\/minutes\//iu.test(trimmed) ? ["feishu"]
      : /^\d{9,12}$/u.test(trimmed) ? ["tencent-meeting", "feishu"] : PROVIDERS;
    for (const provider of order) {
      const status = await this.statusOf(provider, true);
      if (!status.ok) {
        reasons.push(status.reason ?? "这个平台没有连上");
        continue;
      }
      const remotes = await this.deps.providers[provider].resolve(trimmed).catch((error: unknown) => {
        reasons.push(errorMessage(error));
        return [] as FaMeetingRemote[];
      });
      for (const remote of remotes) records.push(await this.ingest(remote, dealId, background));
      if (records.length > 0) break;
    }
    if (records.length === 0) {
      throw new FaMeetingError(reasons.some((reason) => /额度/u.test(reason)) ? "quota_exceeded" : "not_found",
        reasons.length > 0 ? reasons.join("；") : "认不出这个链接或会议号");
    }
    return { records, reasons };
  }

  /** 平台上的一场会或一份录制收进来。已经收过的不重复建；已经对上项目的原样返回。 */
  async ingest(remote: FaMeetingRemote, preferredDealId: string | null = null, background = false): Promise<FaMeetingRecord> {
    const { db } = this.deps;
    const existing = recordByRemote(db, remote.provider, remote.remoteId);
    let record: FaMeetingRecord;
    if (existing) {
      // 对不上的录制每次同步都带着新拿到的信息再对一遍；别的状态不动。
      if (existing.state !== "unmatched") return existing;
      record = this.updateRecord(existing.id, {
        remoteUrl: remote.remoteUrl ?? existing.remoteUrl,
        title: remote.title || existing.title,
        participants: [...new Set([...strings(existing.participants), ...remote.participants])],
      })!;
    } else {
      record = insertRecord(db, {
        id: randomUUID(), provider: remote.provider, remoteId: remote.remoteId, remoteUrl: remote.remoteUrl, title: remote.title,
        startTime: remote.startTime, endTime: remote.endTime, participants: remote.participants, state: "unmatched", attempts: 0,
      }, this.now());
    }
    return this.attach(record, remote, preferredDealId, background);
  }

  /** 把一份录制对到日历里的某一场会。对上了就去整理；对不上就归到人指定的项目，或者进“等你确认”让人选。 */
  private async attach(record: FaMeetingRecord, remote: FaMeetingRemote, preferredDealId: string | null, background = false): Promise<FaMeetingRecord> {
    const { db } = this.deps;
    const start = record.startTime ? record.startTime.getTime() : null;
    const events = start === null ? [] : myMeetings(db, columnRange("start_time", start - TIME_TOLERANCE_MS, start + TIME_TOLERANCE_MS))
      .filter((event) => !preferredDealId || event.deal_id === preferredDealId);
    const colleagues = colleagueNames(db);
    const input = { title: record.title, startTime: record.startTime, endTime: record.endTime, participants: strings(record.participants) };
    let outcome = matchMeeting(input, eventInfos(db, events), colleagues);
    // 腾讯会议的录制列表里没有参会人：有时间对得上的会、又没有证据时，读一次转写，拿发言人再对一遍。
    // 读到的内容留给整理用，不读第二次。
    let prefetched: FaMeetingContent | null = null;
    if (!outcome.event && outcome.candidates.length > 0 && input.participants.length === 0) {
      prefetched = await this.deps.providers[record.provider].read(remote).catch(() => null);
      if (prefetched && prefetched.participants.length > 0) {
        input.participants = prefetched.participants;
        record = this.updateRecord(record.id, { participants: prefetched.participants })!;
        outcome = matchMeeting(input, eventInfos(db, events), colleagues);
      }
    }
    const match = {
      method: outcome.event ? "auto" : "none", score: outcome.score, evidence: outcome.evidence, candidates: outcome.candidates,
      meetingId: remote.meetingId, minuteToken: remote.minuteToken, noteId: remote.noteId,
    };
    if (outcome.event) {
      record = this.updateRecord(record.id, {
        dealId: outcome.event.dealId, firmId: outcome.event.firmId, contactId: outcome.event.contactId, eventId: outcome.event.eventId,
        match, state: "ready", nextAttemptAt: null, error: null,
      })!;
      return background ? this.processLater(record, prefetched) : this.process(record, prefetched);
    }
    // 从项目的“资料”里贴进来的：人已经说了这是哪个项目的会。直接归过去，机构认得出就顺带认上。
    if (preferredDealId) {
      const inferred = this.inferFirm(preferredDealId, input.participants);
      record = this.linkDirect(record, { dealId: preferredDealId, ...inferred }, { kind: "meeting-import" });
      return background ? this.processLater(record) : this.process(record);
    }
    record = this.updateRecord(record.id, { match, state: "unmatched" })!;
    return this.ensureInbox(record, { kind: "link", recordId: record.id }, `对不上项目的录制 · ${record.title}`, FA_MEETING_PROVIDER_LABEL[record.provider]);
  }

  /** 整理放到后台：巡检和关停会等它。交回去的是还没开始整理的记录。 */
  private processLater(record: FaMeetingRecord, prefetched: FaMeetingContent | null = null): FaMeetingRecord {
    this.track(this.process(record, prefetched));
    return record;
  }

  /** 归到一个项目。这场会不在日历里的补一条日程，建成以后对接记录由现有规则自己往前走。 */
  private linkDirect(record: FaMeetingRecord, picks: { dealId: string; firmId?: string | null; contactId?: string | null; eventId?: string | null }, evidence: { kind: string; by?: string }): FaMeetingRecord {
    const { db } = this.deps;
    const deal = selectWhere(db, resourceOf("deals"), columnIs("id", picks.dealId));
    if (!deal) throw new FaMeetingError("not_found", "项目不在了");
    let firmId = picks.firmId ?? null;
    let contact = picks.contactId ? selectWhere(db, resourceOf("investor_contacts"), columnIs("id", picks.contactId)) ?? null : null;
    if (contact?.firm_id && contact.firm_id !== firmId) contact = null;
    let eventId = picks.eventId ?? null;
    if (eventId) {
      // 人挑的是日历里已有的一场：机构、投资人跟那一场走。
      const event = selectWhere(db, resourceOf("calendar_events"), columnIs("id", eventId));
      if (!event || event.deal_id !== picks.dealId) throw new FaMeetingError("invalid_input", "选的那场会不在这个项目里");
      firmId = asText(event.firm_id);
      contact = asText(event.contact_id) ? selectWhere(db, resourceOf("investor_contacts"), columnIs("id", event.contact_id as string)) ?? null : null;
    } else {
      const start = record.startTime ?? this.now();
      const end = record.endTime && record.endTime.getTime() > start.getTime() ? record.endTime : new Date(start.getTime() + HOUR_MS);
      const meetingType = firmId ? FA_ROADSHOW_TYPE : "其他";
      const created = this.deps.faData.create("calendar_events", {
        deal_id: picks.dealId, firm_id: firmId, contact_id: contact ? String(contact.id) : null, is_custom: false,
        meeting_type: meetingType, meeting_name: `${String(deal.short_name)}·${meetingType}`,
        start_time: start.toISOString(), end_time: end.toISOString(), location_type: "线上", location_address: record.remoteUrl ?? "",
        attendees: [myKeyOf(db)].filter(Boolean), notes: "",
      }, { source: "human", evidence: { ...evidence, recordId: record.id } });
      eventId = String(created.id);
    }
    return this.updateRecord(record.id, {
      dealId: picks.dealId, firmId, contactId: contact ? String(contact.id) : null, eventId,
      state: "ready", nextAttemptAt: null, error: null, match: { ...(asRecord(record.match) ?? {}), method: "manual" },
    })!;
  }

  /** 参会人里认得出机构时，顺带把机构认上。只认得出一家才算。 */
  private inferFirm(dealId: string, participants: readonly string[]): { firmId: string | null; contactId: string | null } {
    const { db } = this.deps;
    const firmIds = [...new Set(selectAllWhere(db, resourceOf("deal_tracklog"), columnIs("deal_id", dealId))
      .map((row) => row.firm_id).filter((id): id is string => typeof id === "string"))];
    if (firmIds.length === 0 || participants.length === 0) return { firmId: null, contactId: null };
    const hits = selectAllWhere(db, resourceOf("investor_contacts"), columnIn("firm_id", firmIds))
      .filter((row) => participants.some((name) => namesMatch(name, String(row.name ?? "")) || namesMatch(name, String(row.english_name ?? ""))));
    const firms = [...new Set(hits.map((row) => String(row.firm_id)))];
    if (firms.length !== 1) return { firmId: null, contactId: null };
    const contact = hits.find((row) => String(row.firm_id) === firms[0]);
    return { firmId: firms[0]!, contactId: contact ? String(contact.id) : null };
  }

  /** 这一场会在“等你确认”里有一条在等人的条目。同一种已经有了就不再建。 */
  private ensureInbox(record: FaMeetingRecord, payload: Record<string, unknown>, title: string, meta: string | null): FaMeetingRecord {
    const { db } = this.deps;
    const pending = inboxItemsOf(db, record.id).find((item) => item.status === "pending" && payloadOf(item.payload)?.kind === payload.kind);
    if (pending) return record.inboxItemId === pending.id ? record : this.updateRecord(record.id, { inboxItemId: pending.id })!;
    const item = insertInboxItem(db, record.id, {
      title, meta, occurredAt: record.startTime ?? record.createdAt,
      projectRoomId: record.dealId ? roomOfDeal(db, record.dealId) ?? FA_MEETING_UNASSIGNED : FA_MEETING_UNASSIGNED,
      payload,
    }, this.now());
    return this.updateRecord(record.id, { inboxItemId: item.id })!;
  }

  /* ── 整理 ── */

  private async processDue(now: Date): Promise<void> {
    for (const record of dueRecords(this.deps.db, now)) await this.process(record);
  }

  /** 整理一场会：取转写、存文档、助手写草稿、进“等你确认”。做过的步骤不重做。 */
  async process(record: FaMeetingRecord, prefetched: FaMeetingContent | null = null): Promise<FaMeetingRecord> {
    const { db } = this.deps;
    const dealId = record.dealId;
    if (!dealId || record.state !== "ready" || this.busy.has(record.id)) return record;
    // 同一场会已经有另一份录制在整理、整理好了或者确认过了：这一份是重复的，不再出第二条草稿。
    const sibling = record.eventId
      ? recordsByEvents(db, [record.eventId]).find((other) => other.id !== record.id && LIVE_STATES.has(other.state))
      : undefined;
    if (sibling) {
      this.logger.info({ recordId: record.id, duplicateOf: sibling.id }, "fa meeting duplicate recording skipped");
      return this.updateRecord(record.id, { state: "ignored", match: { ...(asRecord(record.match) ?? {}), method: "auto", duplicateOf: sibling.id } })!;
    }
    this.busy.add(record.id);
    try {
      const provider = this.deps.providers[record.provider];
      // 转写取过了就不再取。整理失败重试时从这里接着做。
      let content: FaMeetingContent;
      if (record.transcript?.length) {
        content = { segments: segmentsOf(record), platformMinutes: record.platformMinutes, platformTodos: strings(record.platformTodos), participants: strings(record.participants), url: record.remoteUrl };
      } else {
        content = prefetched ?? await provider.read(remoteOf(record));
        prefetched = null;
        record = this.updateRecord(record.id, { participants: [...new Set([...strings(record.participants), ...content.participants])] })!;
        if (content.segments.length === 0) {
          // 平台上还没有转写，多半还在生成。前两次只是记一笔，过半小时巡检会再读；读到第三次还没有，才告诉人。
          const reads = record.attempts + 1;
          record = this.updateRecord(record.id, { state: "no_transcript", attempts: reads })!;
          if (reads < FA_MEETING_NO_TRANSCRIPT_ITEM_AFTER_READS) return record;
          return this.ensureInbox(record, { kind: "empty", recordId: record.id, reason: "平台上读不到这场录制的转写" }, `录制没有转写 · ${record.title}`, null);
        }
      }
      const roomId = roomOfDeal(db, dealId);
      if (!roomId || !dealRoomExists(db, roomId)) throw new FaMeetingError("not_found", "项目的房间不在了，转写没地方放");
      const { segments, truncated } = fitSegments(content.segments);
      record = this.updateRecord(record.id, {
        transcript: segments, contentHash: contentHash(segments), segmentCount: segments.length,
        platformMinutes: content.platformMinutes, platformTodos: content.platformTodos, state: "drafting", updatedAt: this.now(),
      })!;
      await this.writeDocument(record, null);
      if (!this.hasModel() || !this.deps.generate) throw new FaMeetingError("not_ready", "没有配置模型");
      const now = this.now();
      const context = draftContextOf(db, record, now, this.deps.timezone);
      const output = await this.deps.generate(draftPrompt(context, segments, content.platformMinutes));
      const draft = parseDraft(output, { segments, context, defaultDeadline: defaultDeadline(record, now, this.deps.timezone), now, truncated });
      if (isDraftEmpty(draft)) throw new Error("整理出来的内容都对不上转写，一条都没留下");
      record = this.updateRecord(record.id, {
        draft: draft as unknown as Record<string, unknown>, state: "drafted", attempts: 0, nextAttemptAt: null, error: null, updatedAt: now,
      })!;
      // 以前说过“没有转写”的那一条用不上了，收走。
      supersedeInbox(db, record.id, "empty", now);
      return this.ensureInbox(record, { kind: "draft", recordId: record.id }, `会后整理 · ${record.title}`, this.projectTitleOf(dealId));
    } catch (error) {
      return this.failRecord(record.id, error);
    } finally {
      this.busy.delete(record.id);
    }
  }

  /** 会议记录文档：转写全文和平台自带的纪要。项目的房间不在了就不写，记一句。 */
  private async writeDocument(record: FaMeetingRecord, minutes: string[] | null): Promise<void> {
    const documentId = await writeMeetingDocument(this.deps, record, minutes, this.now(), this.logger);
    if (documentId && documentId !== record.documentId) this.updateRecord(record.id, { documentId });
  }

  /** 失败了：记下原因，隔一会儿再试。试过三次还不行，或者根本没有模型，就停下。 */
  private failRecord(id: string, error: unknown): FaMeetingRecord {
    const { db } = this.deps;
    const record = recordById(db, id);
    if (!record) throw error;
    const attempts = record.attempts + 1;
    const stop = attempts >= FA_MEETING_MAX_ATTEMPTS || !this.hasModel();
    const now = this.now();
    this.logger.warn({ err: errorMessage(error), recordId: id, attempts }, "fa meeting draft failed");
    return this.updateRecord(id, {
      state: stop ? "failed" : "ready", attempts, error: errorMessage(error), nextAttemptAt: stop ? null : new Date(now.getTime() + retryDelay(attempts)), updatedAt: now,
    })!;
  }

  private projectTitleOf(dealId: string): string | null {
    return asText(selectWhere(this.deps.db, resourceOf("deals"), columnIs("id", dealId))?.short_name);
  }
  /* ── 给界面和“今天的会” ── */

  /**
   * 这几场会各自的会议记录到了哪一步。一场会对上多条记录时取最近动过的那条。
   * 写成箭头函数：工作台的接口拿着它当裸函数用，不能靠调用时的 this。
   */
  readonly statesOf = (eventIds: readonly string[]): Map<string, FaMeetingState> => {
    const { db } = this.deps;
    // 先放出了要点的会：它们可能还没有会议记录。
    const out = new Map<string, FaMeetingState>();
    for (const row of briefsOfEvents(db, eventIds)) {
      if (row.state !== "ready") continue;
      out.set(row.eventId, { recordId: null, provider: null, state: "none", inboxItemId: null, inboxStatus: null, documentId: null, error: null, briefReady: true });
    }
    const latestFirst = (left: FaMeetingRecord, right: FaMeetingRecord): number => right.updatedAt.getTime() - left.updatedAt.getTime() || right.id.localeCompare(left.id);
    for (const record of [...recordsByEvents(db, eventIds)].sort(latestFirst)) {
      if (!record.eventId || out.get(record.eventId)?.recordId || record.state === "ignored") continue;
      out.set(record.eventId, stateOfRecord(record, out.get(record.eventId)?.briefReady ?? false));
    }
    return out;
  };

  /** 项目里和会议有关的东西：导入的会议记录，和出过要点的简报。 */
  projectEntries(dealId: string): FaMeetingProjectEntry[] {
    const { db } = this.deps;
    const eventIds = selectAllWhere(db, resourceOf("calendar_events"), columnIs("deal_id", dealId)).map((event) => String(event.id));
    return projectEntriesOf(db, recordsByDeal(db, dealId), briefsOfEvents(db, eventIds));
  }

  /** 一条会议条目展开时看的全部内容。 */
  inboxView(itemId: string): FaMeetingInboxView {
    const item = this.deps.db.select().from(faInboxItems).where(eq(faInboxItems.id, itemId)).get();
    if (!item || item.kind !== "minutes") throw new FaMeetingError("not_found", "没有这一条");
    const payload = requirePayload(item.payload);
    const record = recordById(this.deps.db, payload.recordId);
    if (!record) throw new FaMeetingError("not_found", "这场会的记录不在了");
    const [view] = inboxItemViews(this.deps.db, [item]);
    return inboxViewOf(this.deps.db, view!, record, payload);
  }

  /* ── 确认和驳回 ── */

  /** 待确认队列的处理器。队列管状态，这里管会议条目确认和驳回时写什么。 */
  inboxHandler(): FaInboxKindHandler {
    return {
      kinds: ["minutes"],
      confirm: (item, confirmedBy, edits) => this.confirmItem(item, confirmedBy, edits),
      reject: (item) => this.rejectItem(item),
      assertConfirmable: (item) => this.assertConfirmable(item),
    };
  }

  private assertConfirmable(item: FaInboxRow): void {
    const payload = requirePayload(item.payload);
    const record = recordById(this.deps.db, payload.recordId);
    if (!record) throw new FaWorkbenchError("meeting_record_not_found");
    // 选项目的条目要先选项目，通用的确认入口带不了这个选择。
    if (payload.kind === "link") throw new FaWorkbenchError("meeting_link_needs_project");
    if (payload.kind === "empty") throw new FaWorkbenchError("meeting_nothing_to_confirm");
    if (record.state !== "drafted" || !record.draft) throw new FaWorkbenchError(`meeting_draft_not_ready:${record.state}`);
  }

  /** 确认一条会议条目。草稿是写进新表；选项目的条目是归到那个项目再去整理。 */
  private confirmItem(item: FaInboxRow, confirmedBy: string, edits: Record<string, unknown>): { writes: Record<string, unknown> | null } {
    const { db } = this.deps;
    const payload = requirePayload(item.payload);
    const record = recordById(db, payload.recordId);
    if (!record) throw new FaMeetingError("not_found", "这场会的记录不在了");
    if (payload.kind === "link") {
      const dealId = asText(edits.dealId);
      if (!dealId) throw new FaMeetingError("invalid_input", "要先选一个项目");
      const picks: { dealId: string; firmId: string | null; contactId: string | null; eventId: string | null } = {
        dealId, firmId: asText(edits.firmId), contactId: asText(edits.contactId), eventId: asText(edits.eventId),
      };
      // 人没选机构，也没挑日历里的一场：参会人里认得出一家机构就顺带认上。
      if (!picks.firmId && !picks.eventId) Object.assign(picks, this.inferFirm(dealId, strings(record.participants)));
      const linked = this.linkDirect(record, picks, { kind: "meeting-link", by: confirmedBy });
      // 归好了就接着整理，不等下一次巡检。
      this.track(this.process(linked));
      return { writes: { kind: "meeting-link", recordId: record.id, dealId, eventId: linked.eventId } };
    }
    const fresh = recordById(db, record.id)!;
    // 上一次确认写到一半应用关了（新表写了、队列的状态没改）：已经写过的不再写第二遍。
    const done = asRecord(fresh.result);
    if (fresh.state === "confirmed" && done) return { writes: done };
    this.assertConfirmable(item);
    const draft = fresh.draft as unknown as FaMeetingDraft;
    const selection = selectionOf(edits);
    const now = this.now();
    // 写新表和记结果在一个事务里。写到一半应用关了，要么都成了，要么都没成。
    const applied = db.transaction((): FaMeetingApplyResult => {
      const result = applyDraft(this.applyDeps(), fresh, draft, selection, item.id);
      this.updateRecord(fresh.id, {
        state: "confirmed", updatedAt: now,
        result: { ...result, minutes: draft.minutes.map((point) => point.text), at: now.toISOString(), by: confirmedBy },
      });
      return result;
    });
    // 文档里加一节确认的纪要。写不成不影响确认本身。
    const saved = recordById(db, fresh.id)!;
    void this.writeDocument(saved, draft.minutes.map((point) => point.text)).catch((error: unknown) => {
      this.logger.warn({ err: errorMessage(error), recordId: fresh.id }, "fa meeting document update after confirm failed");
    });
    return { writes: { kind: "meeting", recordId: fresh.id, ...applied, minutes: draft.minutes.length } };
  }

  private rejectItem(item: FaInboxRow): { writes: Record<string, unknown> | null } {
    const payload = requirePayload(item.payload);
    const record = recordById(this.deps.db, payload.recordId);
    if (!record) throw new FaMeetingError("not_found", "这场会的记录不在了");
    // 驳回什么都不写。原文留在项目里；对不上项目的和没有转写的记成不要了。
    this.updateRecord(record.id, { state: payload.kind === "draft" ? "rejected" : "ignored", error: null });
    return { writes: null };
  }

  private applyDeps(): FaMeetingApplyDeps {
    return { db: this.deps.db, faData: this.deps.faData, timezone: this.deps.timezone, now: this.now };
  }
}
