import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  faDealTracklog,
  faEngagements,
  faExtDealTracklog,
  faInvestmentFirms,
  faInvestorContacts,
  faProjects,
} from "../src/infrastructure/database/schema.js";
import { ensureFaLocalData } from "../src/modules/fa-data/backfill.js";
import { FaDealService } from "../src/modules/fa-workbench/deals.js";
import { FaInboxService } from "../src/modules/fa-workbench/inbox.js";
import { inboxItemViews } from "../src/modules/fa-workbench/view-items.js";
import { buildInstitutionProfile } from "../src/modules/fa-workbench/view-institution.js";
import { buildProjectWorkbench } from "../src/modules/fa-workbench/view-project.js";
import { buildSidebar } from "../src/modules/fa-workbench/view-sidebar.js";
import { FA_TEST_ENV, FA_TEST_NOW, createFaWorkbenchDb, seedRoom, type FaTestDb } from "./fa-workbench-testkit.js";

/**
 * 照线上备份导入后的样子造数据：对接记录只在新表（fa_deal_tracklog 和扩展表），
 * 旧表 fa_engagements 一行没有。项目页、名单、机构页、待确认条目都要能读到这些记录。
 */
const P = "proj-xingxi";
const I = "inst-lanfeng";
const I2 = "inst-yifeng";
const PERSON = "person-wang";
const DAY = 86_400_000;

let test: FaTestDb;
const dealId = (): string =>
  String(test.db.select({ id: faProjects.id }).from(faProjects).where(eq(faProjects.roomId, P)).get()!.id);

beforeAll(() => {
  test = createFaWorkbenchDb();
  const { db } = test;
  seedRoom(db, P, "星析科技", "项目");
  seedRoom(db, I, "澜峰资本", "机构");
  seedRoom(db, I2, "屹峰投资", "机构");
  seedRoom(db, PERSON, "王珉", "人物");
  new FaDealService(db, () => FA_TEST_NOW).ensureForProject(P);
  ensureFaLocalData(db, FA_TEST_NOW);

  const at = FA_TEST_NOW.toISOString();
  const stamps = { created_at: at, updated_at: at };
  db.insert(faInvestmentFirms).values({ id: "firm-lanfeng", roomId: I, orgName: "澜峰资本", ...stamps }).run();
  db.insert(faInvestmentFirms).values({ id: "firm-yifeng", roomId: I2, orgName: "屹峰投资", ...stamps }).run();
  db.insert(faInvestorContacts).values({ id: "contact-wang", roomId: PERSON, firmId: "firm-lanfeng", name: "王珉", ...stamps }).run();
  db.insert(faDealTracklog).values({
    id: "tl-lanfeng", dealId: dealId(), firmId: "firm-lanfeng", contactId: "contact-wang",
    followStatus: "持续跟进中", investorFeedbacks: [], contactIds: [], ...stamps,
  }).run();
  db.insert(faDealTracklog).values({
    id: "tl-yifeng", dealId: dealId(), firmId: "firm-yifeng",
    followStatus: "Pass", investorFeedbacks: [], contactIds: [], ...stamps,
  }).run();
  db.insert(faExtDealTracklog).values({
    recordId: "tl-lanfeng", disposition: "interest", reasons: [], owed: "数据室清单",
    nextAction: "发数据室清单", step: "二次会议", lastContactAt: "2026-11-24",
  }).run();
});

afterAll(() => {
  test.cleanup();
});

describe("接触记录只在新表：读的时候不看旧表", () => {
  it("项目页：进行中一家、欠对方一项；出局的也在清单里；名称、下一步、欠对方从新表拼出来", () => {
    const view = buildProjectWorkbench(test.db, P, FA_TEST_ENV);
    expect(view.counts.engagements).toBe(1);
    expect(view.counts.owed).toBe(1);
    expect(view.engagements).toHaveLength(2);

    const lanfeng = view.engagements.find((row) => row.id === "tl-lanfeng")!;
    expect(lanfeng).toMatchObject({
      projectRoomId: P, institutionRoomId: I, institutionTitle: "澜峰资本",
      personName: "王珉", step: "二次会议", disposition: "interest", owed: "数据室清单",
      nextAction: "发数据室清单", status: "active",
    });
    expect(view.engagements.find((row) => row.id === "tl-yifeng")).toMatchObject({ status: "out", institutionTitle: "屹峰投资" });
  });

  it("名单：正卡在“还欠对方”上的项目照旧提醒（有超期待办时和还欠对方一起，mood 是 alert）", () => {
    const [xingxi] = buildSidebar(test.db, FA_TEST_ENV).projects;
    expect(xingxi?.presence).toMatchObject({ owed: 1 });
  });

  it("机构页的在谈项目：按机构的行读到项目和项目名；出局的不在里面", () => {
    const profile = buildInstitutionProfile(test.db, I, FA_TEST_ENV);
    const lanfeng = profile.inPlay.filter((item) => item.engagement.id === "tl-lanfeng");
    expect(lanfeng).toHaveLength(1);
    expect(lanfeng[0]).toMatchObject({ projectTitle: "星析科技", engagement: { owed: "数据室清单", status: "active" } });
    expect(profile.inPlay.some((item) => item.engagement.id === "tl-yifeng")).toBe(false);
  });

  it("待确认条目带的是同一对的对接记录，反馈待确认时态度显示 pending", () => {
    const inbox = new FaInboxService(test.db, FA_TEST_ENV);
    inbox.createFromFeedbackDraft({
      roomId: P, institutionRoomId: I, personRoomId: PERSON, meetingAt: "2026-11-25 10:00",
      disposition: "strong_interest", tier: "batch",
    });
    const pending = inbox.list({ projectRoomId: P }).find((row) => row.kind === "feedback" && row.status === "pending")!;
    const [view] = inboxItemViews(test.db, [pending]);
    expect(view?.engagement).toMatchObject({
      id: "tl-lanfeng", owed: "数据室清单", displayDisposition: "pending", personName: "王珉",
    });
  });

  it("旧表里还有同一对的行时不重复：以新表为准", () => {
    const { db } = test;
    db.insert(faEngagements).values({
      id: "eng-legacy", projectRoomId: P, institutionRoomId: I, disposition: "interest", status: "active",
      createdAt: new Date(FA_TEST_NOW.getTime() - DAY), updatedAt: FA_TEST_NOW,
    }).run();
    const view = buildProjectWorkbench(db, P, FA_TEST_ENV);
    expect(view.engagements.filter((row) => row.institutionRoomId === I)).toHaveLength(1);
  });
});