import { describe, expect, it } from "vitest";
import { faExtDealStateChanges, faProfiles } from "../src/infrastructure/database/schema.js";
import { claimDataFor, setActiveAccount } from "../src/modules/fa-data/ownership.js";
import { WorkingDraftBuilder } from "../src/modules/fa-draft/builder.js";
import { createFaDataDb, createProject } from "./fa-data-testkit.js";

/**
 * 项目工作底稿：把项目档案、进展、对接、日程、动态、待办写成几页 Markdown。
 * 数字来自表；没有的写「未记录」。看的是文字里有没有真实数据、有没有把缺的写清楚。
 */

function makeDb() {
  const test = createFaDataDb();
  setActiveAccount(test.db, "user-owner");
  claimDataFor(test.db, "user-owner");
  return test;
}

describe("项目工作底稿", () => {
  it("按项目资料生成五页，人员显示成名字，缺的写未记录", () => {
    const test = makeDb();
    test.db.insert(faProfiles).values({
      id: "profile-1", userId: "user-owner", chineseName: "王负责", englishName: "", title: "PO", inDirectory: true,
    } as never).run();
    const project = createProject(test, "room-draft-1", "底稿测试项目", {
      funding_round: "A轮",
      track: ["人工智能"],
      deal_owner: "user-owner",
      team_members: ["user-owner"],
      company_full_name: "底稿测试科技有限公司",
    });
    test.service.create("deal_progress", { deal_id: project.id, phase: "初筛与创始人访谈", started: true, started_at: "2026-11-01", ended: true, ended_at: "2026-11-05" });
    test.service.create("deal_todos", { deal_id: project.id, title: "补齐财务模型", deadline: "2026-12-10" });
    const firm = test.service.create("investment_firms", { org_name: "认知资本", preferred_tracks: ["人工智能"] });
    test.service.create("deal_tracklog", { deal_id: project.id, firm_id: firm.id, follow_status: "已推荐", teaser_sent: true, investor_feedback: "对赛道有兴趣，要 BP" });
    test.service.create("calendar_events", { deal_id: project.id, firm_id: firm.id, meeting_name: "首次路演", start_time: "2026-12-05T10:00:00.000Z", end_time: "2026-12-05T11:00:00.000Z", meeting_type: "投资人约见公司" });
    test.db.insert(faExtDealStateChanges).values({ id: "sc-1", dealId: String(project.id), fromStatus: "Leads", toStatus: "Pitch", reason: "立项通过", createdAt: new Date() } as never).run();

    const sources = new WorkingDraftBuilder(test.db, test.service).of(test.service.get("deals", String(project.id)));

    expect(sources.hasMaterial).toBe(true);
    expect(sources.pages.map((page) => page.title)).toEqual(["项目底稿（总览）", "时间线", "投资人接触", "投资人候选", "待办与资料"]);
    const all = sources.pages.map((page) => page.markdown).join("\n");
    expect(all).toContain("底稿测试项目");
    expect(all).toContain("王负责");
    expect(all).toContain("初筛与创始人访谈：已完成");
    expect(all).toContain("认知资本");
    expect(all).toContain("首次路演");
    expect(all).toContain("补齐财务模型（截止 2026-12-10）");
    expect(all).toContain("Leads → Pitch");
    expect(all).toContain("未记录");
    test.cleanup();
  });

  it("只有名字的项目不写底稿；资料变了指纹就变", () => {
    const test = makeDb();
    createProject(test, "room-draft-2", "空项目");
    const builder = new WorkingDraftBuilder(test.db, test.service);
    const empty = builder.of(test.service.list("deals", { q: "空项目" }).items[0]!);
    expect(empty.hasMaterial).toBe(false);

    const project = createProject(test, "room-draft-3", "有进展的项目");
    const before = builder.of(test.service.get("deals", String(project.id))).fingerprint;
    test.service.create("deal_todos", { deal_id: project.id, title: "约下一轮", deadline: "2026-12-20" });
    const after = builder.of(test.service.get("deals", String(project.id))).fingerprint;
    expect(before).not.toBe(after);
    test.cleanup();
  });
});