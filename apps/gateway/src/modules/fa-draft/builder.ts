/**
 * FA 项目的工作底稿：把项目自己的资料（档案、进展、对接、会议、状态变化、动态、待办、交割、资料）
 * 按固定章节写成几页 Markdown。
 *
 * 为什么需要：项目 wiki 以前只吃「导入的源文件」，FA 的表格数据从来没进过 wiki。
 * 团队最有价值的信息都在表里：什么时候约了什么会、谁负责、进展到哪、跟哪些机构接触过。
 * 这里是确定性模板（不走 LLM）：数字和日期都来自表，没有的一律写「未记录」，不猜。
 *
 * 由调度器在网关启动后扫描、资料指纹变了才重写；写进项目 Room 的 wiki（知识库）。
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import type { FaDataService } from "../fa-data/service.js";
import type { FaRow } from "../fa-data/rows.js";
import { matchProject } from "../fa-data/project-match.js";

/** 底稿文件的统一前缀：清理时靠它认出哪些是底稿自己写的。 */
export const DRAFT_FILE_PREFIX = "deal-summary__";
const MAX_ROSTER = 40;

export interface DraftPage {
  filename: string;
  title: string;
  markdown: string;
}

export interface DraftSources {
  fingerprint: string;
  pages: DraftPage[];
  /** 有没有可写的东西：只有名字的项目不写底稿。 */
  hasMaterial: boolean;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function day(value: unknown): string {
  const raw = text(value);
  return raw ? raw.slice(0, 10) : "";
}

function strings(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === "string" && item.trim() ? [item.trim()] : []));
  return [];
}

/** 只画有内容的节。 */
function section(title: string, lines: string[]): string {
  return lines.some((line) => line.trim()) ? `## ${title}\n\n${lines.join("\n")}\n` : "";
}

function or(value: string, fallback = "未记录"): string {
  return value || fallback;
}

export class WorkingDraftBuilder {
  private readonly people = new Map<string, string>();
  private readonly firms = new Map<string, string>();

  constructor(
    private readonly db: GatewayDatabase,
    private readonly service: FaDataService,
  ) {
    const profiles = db.all(sql`select user_id, chinese_name from fa_profiles`) as Array<{ user_id: string | null; chinese_name: string | null }>;
    for (const row of profiles) {
      const name = text(row.chinese_name);
      if (name && row.user_id) this.people.set(row.user_id, name);
    }
  }

  /** 人员编号换成同事的中文名；查不到就原样写编号。 */
  private person(id: unknown): string {
    const key = text(id);
    return key ? this.people.get(key) ?? key : "";
  }

  private peopleText(ids: readonly string[]): string {
    return ids.map((id) => this.person(id)).filter(Boolean).join("、");
  }

  private firmName(id: unknown): string {
    const key = text(id);
    if (!key) return "未关联机构";
    const known = this.firms.get(key);
    if (known) return known;
    const name = text(this.service.list("investment_firms", { id: key, pageSize: 1 }).items[0]?.org_name) || key;
    this.firms.set(key, name);
    return name;
  }

  of(deal: FaRow): DraftSources {
    const dealId = String(deal.id);
    const rows = (resource: string): FaRow[] => this.service.list(resource, { deal_id: dealId, pageSize: 2000 }).items;
    const progress = rows("deal_progress");
    const tracklog = rows("deal_tracklog");
    const todos = rows("deal_todos");
    const events = rows("calendar_events");
    const documents = rows("deal_documents");
    const closings = rows("deal_closings");
    const report = this.service.list("deal_call_reports", { deal_id: dealId, pageSize: 10 }).items[0] ?? null;
    const stateChanges = rows("deal_state_changes").slice(0, 20);
    const activity = rows("activity_log").slice(0, 40);
    const insights = rows("deal_insights");
    const title = or(text(deal.short_name), "未命名项目");

    // ── 第一页：项目速览与进展 ──
    const team = this.peopleText(strings(deal.team_members));
    const owner = this.person(deal.deal_owner);
    const basis = report ? `立项评估（${day(report.meeting_date) || "日期未记录"}）` : "立项评估（未记录）";
    const progressLines = progress.length > 0
      ? progress.map((row) => {
        const state = row.ended ? "已完成" : row.not_applicable ? "不适用" : row.started ? "进行中" : "未开始";
        return `- ${text(row.phase)}：${state}`;
      })
      : ["- 工作项表还没铺开。"];
    const closingLines = closings.length > 0
      ? closings.map((row) => `- ${this.firmName(row.firm_id)}：${or(text(row.investment_amount), "金额未记录")}${text(row.investor_type) ? `（${text(row.investor_type)}）` : ""}`)
      : ["- 没有交割记录。"];

    const page1 = [
      `# ${title}：项目速览`,
      "",
      "> 本页由系统按项目资料生成。数字和日期来自项目档案与各类记录；没有的一律写「未记录」，不推断。",
      "",
      section("基本信息", [
        `- 状态：${or(text(deal.status))}`,
        `- 公司全称：${or(text(deal.company_full_name))}`,
        `- 赛道：${strings(deal.track).join("、") || "未记录"}`,
        `- 轮次：${or(text(deal.funding_round))}`,
        `- 拟融资金额：${or(text(deal.funding_amount))}`,
        `- 创始人：${or(text(deal.founder))}`,
        `- 项目负责人：${owner || "未记录"}`,
        team ? `- 项目团队：${team}` : "",
        `- 优先级：${or(text(deal.priority))}`,
        text(deal.highlights) ? `- 简介：${text(deal.highlights)}` : "",
        text(deal.investment_logic) ? `- 投资逻辑：${text(deal.investment_logic)}` : "",
      ]),
      section("当前进展", [`- 资料依据：${basis}`, ...progressLines]),
      section("交割", closingLines),
    ].filter(Boolean).join("\n");

    // ── 第二页：时间线 ──
    const statusMoves = stateChanges.map((row) => {
      const from = text(row.from_status) || "（新）";
      const reason = text(row.reason);
      return `- ${day(row.created_at) || "日期未记录"}：状态 ${from} → ${text(row.to_status)}${reason ? `。原因：${reason}` : ""}`;
    });
    const meetings = events
      .filter((row) => text(row.start_time))
      .sort((a, b) => text(b.start_time).localeCompare(text(a.start_time)))
      .slice(0, 30)
      .map((row) => {
        const name = text(row.meeting_name) || text(row.meeting_type) || "会议";
        const firm = text(row.firm_id) ? ` · ${this.firmName(row.firm_id)}` : "";
        const notes = text(row.notes);
        return `- ${day(row.start_time)}：${name}${firm}${notes ? `。${notes.slice(0, 120)}` : ""}`;
      });
    const activityLines = activity.map((row) => {
      const source = text(row.source);
      const who = source === "agent" ? "助手" : source === "rule" ? "规则" : this.person(row.actor_id) || "手工";
      const action = text(row.action) === "create" ? "新增" : text(row.action) === "delete" ? "删除" : "修改";
      return `- ${day(row.created_at)}：${who}${action}了 ${text(row.resource)}`;
    });

    const page2 = [
      `# ${title}：时间线`,
      "",
      "> 按时间倒序。状态变化来自状态变更记录；日程来自会议日程；其余是系统记下的操作。",
      "",
      section("状态变化", statusMoves.length > 0 ? statusMoves : ["- 没有状态变更记录。"]),
      section("会议与日程", meetings.length > 0 ? meetings : ["- 没有日程记录。"]),
      section("动态", activityLines.length > 0 ? activityLines : ["- 还没有操作记录。"]),
    ].filter(Boolean).join("\n");

    // ── 第三页：投资人接触 ──
    const tickKeys: ReadonlyArray<[string, string]> = [
      ["teaser_sent", "Teaser"], ["bp_sent", "BP"], ["dp_sent", "DP"], ["fm_sent", "FM"],
      ["dd_materials_sent", "尽调材料"], ["ts_sent", "TS"], ["spa_sha_sent", "SPA/SHA"],
      ["nda_sent", "NDA"], ["payment_sent", "付款"], ["ts_issued", "拿到 TS"], ["ts_signed", "TS 签署"],
      ["spa_sha_issued", "SPA/SHA 已发"], ["spa_sha_signed", "SPA/SHA 已签"],
    ];
    const tracklogLines = tracklog.length > 0
      ? tracklog.map((row) => {
        const ticks = tickKeys.filter(([key]) => row[key] === true).map(([, label]) => label);
        const contacts = strings(row.contact_ids).flatMap((id) => {
          const name = text(this.service.list("investor_contacts", { id, pageSize: 1 }).items[0]?.name);
          return name ? [name] : [];
        });
        const feedback = text(row.investor_feedback);
        return [
          `- ${this.firmName(row.firm_id)}：${or(text(row.follow_status))}${text(row.priority) ? `（优先级 ${text(row.priority)}）` : ""}`,
          contacts.length > 0 ? `  联系人：${contacts.join("、")}` : "",
          ticks.length > 0 ? `  已发出：${ticks.join("、")}` : "",
          feedback ? `  最近反馈：${feedback.slice(0, 200)}` : "",
        ].filter(Boolean).join("\n");
      })
      : ["- 还没有对接记录。"];

    const page3 = [
      `# ${title}：投资人接触`,
      "",
      "> 本项目已经有对接记录的机构。跟进状态和勾来自对接记录；反馈是最近一次的原话摘要。",
      "",
      section("对接过的机构", tracklogLines),
    ].filter(Boolean).join("\n");

    // ── 第四页：投资人候选 ──
    let rosterLines: string[];
    try {
      const result = matchProject({ db: this.db, service: this.service }, deal);
      rosterLines = result.candidates
        .filter((c) => c.tier !== "excluded")
        .slice(0, MAX_ROSTER)
        .map((c) => {
          const basis = c.breakdown.map((b) => `${b.factor}：${b.basis}`).join("；");
          const gaps = c.gaps.length > 0 ? `。资料缺：${c.gaps.slice(0, 3).join("、")}` : "";
          return `- ${c.firmName}（${String(c.score)} 分）：${basis}${gaps}`;
        });
      if (result.notes.length > 0) rosterLines.push("", ...result.notes.map((note) => `> ${note}`));
    } catch {
      rosterLines = ["- 候选人算不出来（资料不足）。"];
    }
    const page4 = [
      `# ${title}：投资人候选`,
      "",
      "> 按团队机构库和本项目资料算出的候选名单，分数与依据来自同一算法。缺资料的机构分偏低，名单要人复核。",
      "",
      section("候选名单", rosterLines.length > 0 ? rosterLines : ["- 机构库为空，或者本项目资料不足。"]),
    ].filter(Boolean).join("\n");

    // ── 第五页：待办与资料 ──
    const openTodos = todos.filter((row) => !row.completed);
    const todoLines = openTodos.map((row) => {
      const due = day(row.deadline);
      return `- ${or(text(row.title), "未写标题")}${due ? `（截止 ${due}）` : "（没有截止日）"}`;
    });
    const evalLines = report ? [
      `- 会议日期：${or(day(report.meeting_date))}`,
      text(report.client_attendees) ? `- 客户参会人：${text(report.client_attendees)}` : "",
      text(report.competing_fa) ? `- 竞争 FA：${text(report.competing_fa)}` : "",
      text(report.meeting_notes) ? `- 纪要：${text(report.meeting_notes).replace(/<[^>]+>/gu, " ").slice(0, 600)}` : "",
    ].filter(Boolean) : ["- 还没有立项评估。"];
    const documentLines = documents.map((row) => `- ${or(text(row.file_name), "未命名文件")}（${or(text(row.doc_type), "类型未记录")}）`);
    const insightLines = insights.slice(0, 10).map((row) => `- ${day(row.created_at)}：${or(text(row.title), "未写标题")}`);
    const extraLines = [
      text(deal.funding_history) ? `- 历史融资：${text(deal.funding_history)}` : "",
      text(deal.founder_team_background) ? `- 创始团队背景：${text(deal.founder_team_background)}` : "",
      text(deal.business_details) ? `- 业务情况：${text(deal.business_details)}` : "",
      text(deal.company_address) ? `- 公司地址：${text(deal.company_address)}` : "",
      text(deal.fa_signing_date) ? `- FA 签约日：${day(deal.fa_signing_date)}` : "",
      text(deal.fa_expiry_date) ? `- FA 约定期限：到 ${day(deal.fa_expiry_date)}` : "",
      text(deal.fa_fee_rate) ? `- 顾问费率：${text(deal.fa_fee_rate)}` : "",
    ].filter(Boolean);

    const page5 = [
      `# ${title}：待办与资料`,
      "",
      section("待办", todoLines.length > 0 ? todoLines : ["- 没有未完成的待办。"]),
      section("立项评估", evalLines),
      section("资料与文件", documentLines.length > 0 ? documentLines : ["- 还没有登记项目文件。"]),
      section("助手成果", insightLines.length > 0 ? insightLines : ["- 还没有助手成果。"]),
      section("补充资料", extraLines.length > 0 ? extraLines : ["- 补充资料未记录。"]),
    ].filter(Boolean).join("\n");

    const pages: DraftPage[] = [
      { filename: `${DRAFT_FILE_PREFIX}项目底稿.md`, title: "项目底稿（总览）", markdown: page1 },
      { filename: `${DRAFT_FILE_PREFIX}时间线.md`, title: "时间线", markdown: page2 },
      { filename: `${DRAFT_FILE_PREFIX}投资人接触.md`, title: "投资人接触", markdown: page3 },
      { filename: `${DRAFT_FILE_PREFIX}投资人候选.md`, title: "投资人候选", markdown: page4 },
      { filename: `${DRAFT_FILE_PREFIX}待办与资料.md`, title: "待办与资料", markdown: page5 },
    ];

    // 建项目时规则会自动铺一份工作项表：「项目获取与登记」记成开始，是那条规则干的，不算资料。
    // 除它以外有开始、结束或不适用的工作项才算。
    const materialCount = progress.filter((row) => (row.started || row.ended || row.notApplicable) && text(row.phase) !== "项目获取与登记").length
      + tracklog.length + events.length + documents.length + closings.length
      + todos.length + (report ? 1 : 0);
    const fingerprint = createHash("sha1").update(pages.map((p) => p.markdown).join("\u0000")).digest("hex");
    return { fingerprint, pages, hasMaterial: materialCount > 0 };
  }
}