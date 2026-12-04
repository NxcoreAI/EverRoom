import { describe, expect, it } from "vitest";
import { FA_SYNC_RESOURCES, pushOrderOf, pushableOf } from "../src/modules/fa-sync/sync.js";
import { resourceOf } from "../src/modules/fa-data/resources.js";

/**
 * 推送的一行要能过云端的校验。云端每个资源都是严格对象：多一列就整条 422。
 * 下面的列清单照 SaaS 的 fa-columns.ts 抄（2026-12-02 核对）；云端表结构变了要一起更新。
 * 本地加了新列、又忘了加进摘除名单时，这里会先报出来。
 */

/** 服务端维护、客户端不能写的列。 */
const SERVER_OWNED = ["created_at", "updated_at", "created_by", "updated_by", "uploaded_by", "distributed_by", "feedback_updated_by"];

const CLOUD_COLUMNS: Record<string, readonly string[]> = {
  deals: ["id", "short_name", "project_code", "company_full_name", "track", "funding_round", "funding_amount", "status", "highlights", "founder", "founder_contact", "created_by", "created_at", "updated_at", "deal_owner", "internal_source", "external_source_type", "external_source_contact_id", "external_source_text", "team_members", "logo_url", "fa_signing_date", "fa_expiry_date", "is_exclusive", "fa_fee_rate", "estimated_funding_min", "estimated_funding_max", "company_address", "team_member_roles", "founder_team_background", "funding_history", "business_details", "launch_date", "priority", "tracklog_sort_config", "lose_reason", "investment_logic", "rejection_reason"],
  deal_progress: ["id", "deal_id", "phase", "started", "started_at", "ended", "ended_at", "not_applicable", "created_at", "updated_at"],
  deal_tracklog: ["id", "deal_id", "firm_id", "contact_id", "priority", "follow_status", "investor_feedback", "feedback_updated_at", "feedback_updated_by", "teaser_sent", "teaser_sent_at", "bp_sent", "bp_sent_at", "dp_sent", "dp_sent_at", "fm_sent", "fm_sent_at", "dd_materials_sent", "dd_materials_sent_at", "ts_sent", "ts_sent_at", "spa_sha_sent", "spa_sha_sent_at", "created_by", "created_at", "updated_at", "contact_ids", "investor_feedbacks", "payment_sent", "payment_sent_at", "ts_issued", "ts_issued_at", "ts_signed", "ts_signed_at", "spa_sha_issued", "spa_sha_issued_at", "spa_sha_signed", "spa_sha_signed_at", "nda_sent", "nda_sent_at"],
  deal_call_reports: ["id", "deal_id", "meeting_date", "client_attendees", "internal_attendees", "expected_funding_currency", "expected_funding_amount", "expected_valuation_currency", "expected_valuation_amount", "competing_fa", "score_industry", "score_team", "score_competitiveness", "score_financials", "score_valuation", "score_industry_na", "score_team_na", "score_competitiveness_na", "score_financials_na", "score_valuation_na", "meeting_notes", "created_by", "created_at", "updated_at", "team_background", "business_details", "funding_history_expectation", "other_notes", "core_shareholders"],
  deal_closings: ["id", "deal_id", "firm_id", "investor_type", "investment_amount", "chargeable_amount", "fee_rate", "created_by", "created_at", "updated_at"],
  deal_todos: ["id", "deal_id", "title", "description", "deadline", "assignees", "created_by", "calendar_event_id", "created_at", "updated_at", "completed", "completed_at"],
  calendar_events: ["id", "deal_id", "is_custom", "custom_meeting_name", "meeting_type", "meeting_name", "start_time", "end_time", "location_type", "location_address", "attendees", "created_by", "created_at", "updated_at", "firm_id", "contact_id", "notes"],
  deal_documents: ["id", "deal_id", "doc_type", "file_name", "file_url", "uploaded_by", "created_at"],
  watermark_logs: ["id", "document_id", "watermark_text", "recipient_type", "firm_id", "contact_id", "distributed_by", "created_at"],
  deal_roadshow_summaries: ["id", "deal_id", "week_start", "summary", "created_by", "created_at", "updated_at"],
  investment_firms: ["id", "org_name", "org_english_name", "preferred_tracks", "org_description", "ic_mechanism", "created_by", "created_at", "updated_at", "fund_type", "investment_stages", "updated_by", "latest_meeting_notes"],
  investor_contacts: ["id", "firm_id", "name", "english_name", "preferred_tracks", "email", "wechat", "phone", "title", "past_investments", "latest_meeting_notes", "created_by", "created_at", "updated_at", "updated_by", "investment_stages", "education_background", "work_experience", "investment_preference"],
  investment_events: ["id", "short_name", "company_full_name", "primary_track", "secondary_track", "description", "deal_id", "created_by", "created_at", "updated_at"],
  investment_event_rounds: ["id", "event_id", "funding_date", "funding_round", "investor_firms", "investor_contacts", "firm_ids", "contact_ids", "funding_amount", "valuation", "created_by", "created_at", "updated_at", "fa_info"],
  custom_options: ["id", "category", "label", "sort_order", "created_at"],
  track_categories: ["id", "name", "parent_id", "sort_order", "created_at"],
  profiles: ["id", "user_id", "english_name", "joined_at", "created_at", "updated_at", "chinese_name", "phone", "title", "feishu_calendar_id", "feishu_refresh_token", "ical_token", "offboarded_at", "offboard_reason", "rehire_eligibility", "can_view_contacts"],
};

describe("FA 云端同步：推送内容过云端的列校验", () => {
  it("云端的资源都有一份列清单：新加同步的资源没登记会先在这里报出来", () => {
    expect([...FA_SYNC_RESOURCES].sort()).toEqual(Object.keys(CLOUD_COLUMNS).sort());
  });

  for (const resource of FA_SYNC_RESOURCES) {
    it(`${resource}：本地每一列推上去都在云端登记的列里，服务端维护的列不带`, () => {
      const def = resourceOf(resource);
      const row: Record<string, unknown> = {};
      for (const column of def.columns) row[column.name] = column.kind === "strings" ? [] : column.kind === "boolean" ? true : column.kind === "integer" || column.kind === "number" || column.kind === "timestamp" ? 1 : "值";
      const pushed = pushableOf(resource, row);
      const allowed = new Set(CLOUD_COLUMNS[resource]);
      const extra = Object.keys(pushed).filter((key) => !allowed.has(key));
      expect(extra).toEqual([]);
      for (const owned of SERVER_OWNED) expect(pushed).not.toHaveProperty(owned);
    });
  }

  it("推送顺序：人员档案、机构、投资人最前，其余按资源顺序；不认识的资源不推", () => {
    expect(pushOrderOf("profiles")).toBe(0);
    expect(pushOrderOf("investment_firms")).toBe(1);
    expect(pushOrderOf("deals")).toBeLessThan(pushOrderOf("deal_todos"));
    expect(pushOrderOf("nope")).toBe(-1);
  });

  it("金额列推给云端时换回云端存着的记法：预计融资是万元，其余照原数", () => {
    // 接口上的行是元；云端表照旧线上库建，预计融资仍按万元存。
    expect(pushableOf("deals", { id: "x", short_name: "x", estimated_funding_min: 10_000_000 })).toEqual({ id: "x", short_name: "x", estimated_funding_min: 1000 });
    expect(pushableOf("deal_call_reports", { id: "y", expected_funding_amount: 10_000_000 })).toEqual({ id: "y", expected_funding_amount: 10_000_000 });
    expect(pushableOf("deal_closings", { id: "z", investment_amount: 5_000_000, chargeable_amount: 0 })).toEqual({ id: "z", investment_amount: 5_000_000, chargeable_amount: 0 });
  });
});