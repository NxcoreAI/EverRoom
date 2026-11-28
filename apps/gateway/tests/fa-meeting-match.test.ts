import { describe, expect, it } from "vitest";
import { matchMeeting, timesOverlap, type FaMeetingEventInfo } from "../src/modules/fa-meeting/match.js";
import { MEETING_END, MEETING_START, shanghai } from "./fa-meeting-testkit.js";

/** 一场会的底子：星析科技对澜峰资本，今天 9:30。名字都是编的。 */
const meeting = (overrides: Partial<FaMeetingEventInfo> = {}): FaMeetingEventInfo => ({
  eventId: "event-1",
  dealId: "deal-1",
  dealRoomId: "proj-xingxi",
  dealTitle: "星析科技",
  dealNames: ["星析科技", "星析科技有限公司"],
  firmId: "firm-1",
  firmNames: ["澜峰资本", "Lanfeng Capital"],
  contactId: "contact-1",
  contactNames: ["李岸"],
  firmContactNames: ["李岸", "周舟"],
  title: "澜峰资本 · 二次会议",
  startTime: MEETING_START,
  endTime: MEETING_END,
  ...overrides,
});

/** 同一时间、另一家机构的会。 */
const hengyao = meeting({
  eventId: "event-2", firmId: "firm-2", firmNames: ["恒曜资本"], contactId: "contact-2",
  contactNames: ["周舟"], firmContactNames: ["周舟"], title: "恒曜资本 · 初会",
});

const COLLEAGUES = ["沈禾"];
const input = (overrides: Partial<Parameters<typeof matchMeeting>[0]> = {}) => ({
  title: "澜峰资本 · 二次会议", startTime: MEETING_START, endTime: MEETING_END, participants: ["李岸"], ...overrides,
});

describe("会议模块：平台上的录制对到日历里的哪一场会", () => {
  it("开始时间相差不到一小时才算候选；差得远的、没有时间的都不算", () => {
    expect(timesOverlap({ startTime: MEETING_START, endTime: null }, meeting())).toBe(true);
    expect(timesOverlap({ startTime: shanghai("2026-11-27", "10:25"), endTime: null }, meeting())).toBe(true);
    expect(timesOverlap({ startTime: shanghai("2026-11-27", "10:35"), endTime: null }, meeting())).toBe(false);
    // 开始得晚，但和会议大半重合。
    expect(timesOverlap({ startTime: shanghai("2026-11-27", "10:20"), endTime: shanghai("2026-11-27", "11:10") }, meeting())).toBe(true);
    expect(timesOverlap({ startTime: null, endTime: MEETING_END }, meeting())).toBe(false);
    const outcome = matchMeeting(input({ startTime: shanghai("2026-11-27", "15:00") }), [meeting()], COLLEAGUES);
    expect(outcome).toMatchObject({ event: null, score: 0, candidates: [] });
  });

  it("只有一场时间对得上，参会人里有会议的投资人：自动对上", () => {
    const outcome = matchMeeting(input(), [meeting()], COLLEAGUES);
    expect(outcome.event?.eventId).toBe("event-1");
    expect(outcome.score).toBe(4);
    expect(outcome.evidence).toEqual(["参会人对上会议的投资人：李岸", "标题里有机构", "标题里有会议名"]);
  });

  it("参会人只对得上我方同事，也算证据", () => {
    const outcome = matchMeeting(input({ title: "沈禾的会议", participants: ["沈禾"] }), [meeting()], COLLEAGUES);
    expect(outcome.event?.eventId).toBe("event-1");
    expect(outcome.evidence).toEqual(["参会人对上这家机构的联系人或我方同事：沈禾"]);
  });

  it("只有一场对得上时间，但没有任何证据：不自动对，留给人选", () => {
    const outcome = matchMeeting(input({ title: "沈禾的快速会议", participants: [] }), [meeting()], COLLEAGUES);
    expect(outcome.event).toBeNull();
    expect(outcome.candidates).toEqual([{ eventId: "event-1", score: 0 }]);
  });

  it("标题里只有“会议”两个字到处都对得上，不算证据", () => {
    const outcome = matchMeeting(input({ title: "快速会议", participants: [] }), [meeting({ title: "会议" })], COLLEAGUES);
    expect(outcome.score).toBe(0);
    expect(outcome.event).toBeNull();
  });

  it("同一时间两场会，参会人对得上其中一家机构的人：分数高的一场自动对上", () => {
    const outcome = matchMeeting(input(), [meeting(), hengyao], COLLEAGUES);
    expect(outcome.event?.eventId).toBe("event-1");
    expect(outcome.candidates[0]).toMatchObject({ eventId: "event-1" });
  });

  it("同一时间两场会，证据分不出高下：不自动对", () => {
    const outcome = matchMeeting(input({ title: "沈禾的会议", participants: ["沈禾"] }), [meeting(), hengyao], COLLEAGUES);
    expect(outcome.event).toBeNull();
    expect(outcome.candidates.map((candidate) => candidate.score)).toEqual([1, 1]);
  });

  it("标题里有项目简称、投资人姓名都算证据；证据多的一项一项加分", () => {
    const byProject = matchMeeting(input({ title: "星析科技 路演", participants: [] }), [meeting()], COLLEAGUES);
    expect(byProject.event?.eventId).toBe("event-1");
    expect(byProject.evidence).toEqual(["标题里有项目"]);
    const byContact = matchMeeting(input({ title: "和李岸聊星析科技", participants: [] }), [meeting()], COLLEAGUES);
    expect(byContact.evidence).toEqual(["标题里有项目", "标题里有投资人"]);
  });

  it("名字比以前去掉标点和空白、不分大小写", () => {
    const outcome = matchMeeting(input({ participants: ["李 岸", "LANFENG CAPITAL"] }), [meeting()], COLLEAGUES);
    // “LANFENG CAPITAL”对上的是机构名，不是人；李岸对上会议的投资人。
    expect(outcome.evidence).toContain("参会人对上会议的投资人：李 岸");
  });
});
