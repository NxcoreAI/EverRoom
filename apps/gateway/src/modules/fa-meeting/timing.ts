/**
 * 会议模块的时间默认值。方案文档第 5 节说的就是这一份，改了这里要回去改文档。
 */
import { dateInTimezone, zonedTimeToUtc } from "../diary/utils.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** 巡检间隔。 */
export const FA_MEETING_TICK_MS = MINUTE_MS;
/** 自动搜索最近几天的录制。 */
export const FA_MEETING_SYNC_WINDOW_MS = 3 * DAY_MS;
/**
 * 腾讯会议：命令行按天限次（个人版 10 次/天，顶配 80 次/天，额度用完报
 * 500246）。额度是账号共享的：自动搜索用掉多少，人手动导入时就能用多少。
 * 整理一场会要读 4 次内容（纪要、待办、发言人、转写），这笔省不掉。所以
 * 自动搜索一天只花 5 次：个人版 10 次里，正好够查一场会的内容再留一点给
 * 人手动操作；一天开两场以上会的人，额度本来就该靠会员补。
 */
export const FA_MEETING_TENCENT_DAILY_BUDGET = 5;
/** 一天切几段。多切一段是为了让每次落在什么时刻、都被切成固定网格，不受上次调用时间影响。 */
export const FA_MEETING_TENCENT_SLICES_PER_DAY = 12;
/** 飞书平时多久搜一次。 */
export const FA_MEETING_FEISHU_SYNC_MS = 6 * HOUR_MS;
/** 我有一场会刚结束的那几个小时里，飞书多久搜一次。 */
export const FA_MEETING_FEISHU_SOON_MS = 30 * MINUTE_MS;
/** 会结束以后多久之内算“刚结束”。 */
export const FA_MEETING_AFTER_MEETING_MS = 3 * HOUR_MS;
/** 搜失败了一次，隔多久再试。 */
export const FA_MEETING_SYNC_RETRY_MS = 10 * MINUTE_MS;
/** 会前多久开始出简报的要点；会开始以后多久之内还补。 */
export const FA_MEETING_BRIEF_BEFORE_MS = 24 * HOUR_MS;
export const FA_MEETING_BRIEF_LATE_MS = 2 * HOUR_MS;
/**
 * 会前多久把“参会简报”写出来。比要点早得多：要留给负责人过目、导出成 Word 或 PDF。
 * 实测一场路演的简报要在会前两天左右送到人手里。
 */
export const FA_MEETING_REPORT_BEFORE_MS = 48 * HOUR_MS;
/** 参会简报写失败后的两次重试隔多久，单独一份，免得和要点抢重试次数。 */
export const FA_MEETING_REPORT_RETRY_DELAYS_MS: readonly number[] = [10 * MINUTE_MS, HOUR_MS];
export const FA_MEETING_REPORT_MAX_ATTEMPTS = FA_MEETING_REPORT_RETRY_DELAYS_MS.length + 1;
/** 要点写完多久以后，数据变了才重写。 */
export const FA_MEETING_BRIEF_STALE_MS = HOUR_MS;
/** 整理失败后的两次重试隔多久。第三次还失败就停下。 */
export const FA_MEETING_RETRY_DELAYS_MS: readonly number[] = [5 * MINUTE_MS, 30 * MINUTE_MS];
export const FA_MEETING_MAX_ATTEMPTS = FA_MEETING_RETRY_DELAYS_MS.length + 1;
/** 停在“正在整理”超过这么久，当作应用中途关过。 */
export const FA_MEETING_STALE_DRAFTING_MS = 10 * MINUTE_MS;
/** 平台上暂时读不到转写的录制，隔多久再读一次；读过这么多次就不再读。 */
export const FA_MEETING_NO_TRANSCRIPT_RETRY_MS = 30 * MINUTE_MS;
export const FA_MEETING_NO_TRANSCRIPT_MAX_READS = 8;
/** 读到第几次还没有转写，才在“等你确认”里告诉人。 */
export const FA_MEETING_NO_TRANSCRIPT_ITEM_AFTER_READS = 3;
/** 平台状态查过以后缓存多久。 */
export const FA_MEETING_STATUS_CACHE_MS = MINUTE_MS;

/** 整理失败以后第几次重试隔多久；超过次数上限返回最后一次的间隔。 */
export function retryDelay(attempts: number): number {
  return FA_MEETING_RETRY_DELAYS_MS[Math.min(attempts, FA_MEETING_RETRY_DELAYS_MS.length) - 1] ?? FA_MEETING_RETRY_DELAYS_MS.at(-1)!;
}

export { dateInTimezone, zonedTimeToUtc };

/** 下个月 1 号零点过十分，本地时间。飞书的额度那时候恢复。 */
export function nextMonthStart(now: Date, timezone: string): string {
  const day = dateInTimezone(now, timezone);
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const first = month === 12 ? `${String(year + 1)}-01-01` : `${String(year)}-${String(month + 1).padStart(2, "0")}-01`;
  return zonedTimeToUtc(first, "00:10", timezone).toISOString();
}
