/**
 * 项目的在场状态（名单头像的眼睛与角标）。
 *
 * 优先级：等你确认 > 任务超期或欠对方材料 > 3 天内有任务到期 > 平静。
 */
export type FaPresenceMood = "need" | "alert" | "live" | "calm";

export interface FaPresenceInput {
  pendingInbox: number;
  overdueTasks: number;
  owed: number;
  soonTasks: number;
}

export interface FaPresence extends FaPresenceInput {
  mood: FaPresenceMood;
  /** 越小越靠前。 */
  rank: number;
}

const MOOD_RANK: Record<FaPresenceMood, number> = { need: 0, alert: 1, live: 2, calm: 3 };

export function faPresence(input: FaPresenceInput): FaPresence {
  const mood: FaPresenceMood = input.pendingInbox > 0
    ? "need"
    : input.overdueTasks > 0 || input.owed > 0
      ? "alert"
      : input.soonTasks > 0
        ? "live"
        : "calm";
  return { ...input, mood, rank: MOOD_RANK[mood] };
}
