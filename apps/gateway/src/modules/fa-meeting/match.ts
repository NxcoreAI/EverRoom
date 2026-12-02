/**
 * 平台上的录制对到日历里的哪一场会。纯函数。
 *
 * 先按时间筛候选，再找证据。证据有两种：参会人对得上，标题里有项目、机构、投资人或会议名。
 * 候选只有一场并且有证据，自动对上。候选多场时，最高分要比第二名至少多 2 分才自动对上。
 * 其余都留给人选。
 */
import { anyNameMatch, normalizeName, squash } from "./text.js";

export const TIME_TOLERANCE_MS = 60 * 60_000;
const MIN_OVERLAP_MS = 5 * 60_000;
const MIN_TITLE_NAME_LENGTH = 2;
const AUTO_LEAD = 2;

/** 日历里的一场会，连同对会要用的名字。 */
export interface FaMeetingEventInfo {
  eventId: string;
  dealId: string;
  dealRoomId: string;
  dealTitle: string;
  /** 项目的简称和全名。 */
  dealNames: string[];
  firmId: string | null;
  /** 机构的中文名和英文名。 */
  firmNames: string[];
  contactId: string | null;
  /** 这场会的投资人。 */
  contactNames: string[];
  /** 这家机构在库里的全部联系人，含上面那一位。 */
  firmContactNames: string[];
  title: string;
  startTime: Date;
  endTime: Date;
}

export interface FaMatchInput {
  title: string;
  startTime: Date | null;
  endTime: Date | null;
  participants: string[];
}

export interface FaMatchOutcome {
  event: FaMeetingEventInfo | null;
  score: number;
  evidence: string[];
  /** 按时间对得上的会和分数，分数高的在前。人选项目时照它预选。 */
  candidates: Array<{ eventId: string; score: number }>;
}

/** 开始时间相差不到一小时，或者两场会在时间上大部分重合。 */
export function timesOverlap(input: Pick<FaMatchInput, "startTime" | "endTime">, event: Pick<FaMeetingEventInfo, "startTime" | "endTime">): boolean {
  if (!input.startTime) return false;
  const startDiff = Math.abs(input.startTime.getTime() - event.startTime.getTime());
  if (startDiff <= TIME_TOLERANCE_MS) return true;
  if (!input.endTime) return false;
  const overlap = Math.min(input.endTime.getTime(), event.endTime.getTime()) - Math.max(input.startTime.getTime(), event.startTime.getTime());
  return overlap >= MIN_OVERLAP_MS;
}

const usable = (name: string): string => {
  const cleaned = normalizeName(name);
  return cleaned.length >= MIN_TITLE_NAME_LENGTH ? cleaned : "";
};

function scoreEvent(input: FaMatchInput, event: FaMeetingEventInfo, colleagueNames: readonly string[]): { score: number; evidence: string[] } {
  let score = 0;
  const evidence: string[] = [];
  for (const participant of input.participants) {
    if (anyNameMatch(participant, event.contactNames)) {
      score += 2;
      evidence.push(`参会人对上会议的投资人：${participant}`);
    } else if (anyNameMatch(participant, event.firmContactNames) || anyNameMatch(participant, colleagueNames)) {
      score += 1;
      evidence.push(`参会人对上这家机构的联系人或我方同事：${participant}`);
    }
  }
  const title = squash(input.title);
  if (title) {
    const has = (names: readonly string[]): boolean => names.some((name) => {
      const cleaned = usable(name);
      return cleaned !== "" && title.includes(cleaned);
    });
    // 会议名要够长才算证据，免得“路演”两个字到处都对得上。
    const meetingName = usable(event.title);
    const titleHits = [
      has(event.dealNames) ? "项目" : null,
      has(event.firmNames) ? "机构" : null,
      has(event.contactNames) ? "投资人" : null,
      meetingName.length >= 4 && title.includes(meetingName) ? "会议名" : null,
    ].filter((hit): hit is string => hit !== null);
    score += titleHits.length;
    for (const hit of titleHits) evidence.push(`标题里有${hit}`);
  }
  return { score, evidence };
}

export function matchMeeting(input: FaMatchInput, events: readonly FaMeetingEventInfo[], colleagueNames: readonly string[]): FaMatchOutcome {
  const timed = events.filter((event) => timesOverlap(input, event));
  if (timed.length === 0) return { event: null, score: 0, evidence: [], candidates: [] };
  const scored = timed
    .map((event) => ({ event, ...scoreEvent(input, event, colleagueNames) }))
    .sort((a, b) => b.score - a.score || a.event.startTime.getTime() - b.event.startTime.getTime());
  const top = scored[0]!;
  const second = scored[1] ?? null;
  const auto = top.score >= 1 && (!second || top.score - second.score >= AUTO_LEAD);
  return {
    event: auto ? top.event : null,
    score: top.score,
    evidence: top.evidence,
    candidates: scored.map(({ event, score }) => ({ eventId: event.eventId, score })),
  };
}
