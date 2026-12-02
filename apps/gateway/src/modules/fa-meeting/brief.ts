/**
 * 会前简报。正文从新表现算，每次打开都是最新的；只有开头的“要点”由助手写，按数据的指纹缓存。
 * 每一行带着它出自哪一条记录（source），要点引的就是这些编号。
 */
import { sql } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { dateInTimezone } from "../diary/utils.js";
import { FA_DISPOSITIONS, FA_DISCLOSURE_ITEMS } from "../fa-data-mcp/dictionary.js";
import { resourceOf } from "../fa-data/resources.js";
import { selectAllWhere, type FaRow } from "../fa-data/rows.js";
import { dealDocuments, eventInfos, meetingTitle, personNames, tracklogOf, tracklogsOfFirm } from "./data.js";
import { asList, asRecord, asText, clip, columnTimeIso, hashOf, parseJsonObject } from "./text.js";
import type { FaBriefFile, FaBriefLine, FaMeetingBrief, FaMeetingBriefPoint, FaMeetingReport, FaMeetingReportBlock, FaMeetingReportClaim } from "./types.js";

const MAX_POINT_CHARS = 120;
const MAX_POINTS = 8;

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const dayOf = (value: unknown): string | null => (value ? asDay(String(value).slice(0, 10)) : null);

/** 接口上的日期（YYYY-MM-DD 的 ISO 字符串）取日期部分。 */
function asDay(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);
  if (!match) return null;
  const time = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return time.toISOString().slice(0, 10);
}

/** “11 月 20 日”。 */
export function dayLabel(value: string | null): string {
  return value ? `${Number(value.slice(5, 7))} 月 ${Number(value.slice(8, 10))} 日` : "";
}

/** 接口上的时间写成“11 月 20 日 14:00”。 */
function whenLabel(value: unknown, timezone: string): string {
  if (!value) return "";
  const time = new Date(String(value));
  if (Number.isNaN(time.getTime())) return "";
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(time);
  return `${dayLabel(dateInTimezone(time, timezone))} ${clock}`;
}

/** 一行的几样：说了什么、出自哪一条、什么时候、涉及哪个文件。空的那一行不画。 */
class Lines {
  readonly items: FaBriefLine[] = [];

  add(body: string, source?: string, at?: string | null, file?: FaBriefFile): void {
    const trimmed = body.trim();
    if (trimmed) {
      this.items.push({ text: trimmed, ...(source ? { source } : {}), ...(at ? { at } : {}), ...(file ? { file } : {}) });
    }
  }
}

export interface FeedbackEntry {
  date: string;
  text: string;
  /** 谁写的这条反馈：同事的编号。 */
  created_by?: string;
  updated_by?: string;
}

/** 对接记录里带日期的勾，按库里的先后。 */
export function sentTicksOf(tracklog: FaRow): Array<{ label: string; date: string | null }> {
  return FA_DISCLOSURE_ITEMS
    .filter(([, column]) => tracklog[column] === true)
    .map(([, column, label]) => ({ label, date: dayOf(tracklog[`${column}_at`]) }));
}

export function feedbackEntriesOf(tracklog: FaRow): FeedbackEntry[] {
  return asList(tracklog.investor_feedbacks)
    .map((item) => ({ date: dayOf(asRecord(item)?.date) ?? "", text: text(asRecord(item)?.text) }))
    .filter((entry) => entry.text !== "");
}

export function dispositionLabel(value: unknown): string {
  return FA_DISPOSITIONS.find(([key]) => key === value)?.[1] ?? (value ? String(value) : "");
}

const source = (prefix: string, id: unknown): string => `${prefix}:${String(id)}`;
const record = (prefix: string, row: FaRow | null): string | undefined => (row ? source(prefix, row.id) : undefined);

/** 这场会以前、同一个项目对同一家机构开过的会，最近几场。 */
function pastMeetings(db: GatewayDatabase, event: FaRow, dealId: string, firmId: string, now: Date): FaRow[] {
  return selectAllWhere(db, resourceOf("calendar_events"), sql`deal_id = ${dealId} and firm_id = ${firmId} and id <> ${String(event.id)} and start_time < ${now.getTime()}`)
    .sort((a, b) => new Date(String(b.start_time)).getTime() - new Date(String(a.start_time)).getTime())
    .slice(0, 6);
}

export interface FaBriefInput {
  db: GatewayDatabase;
  event: FaRow;
  timezone: string;
  now: Date;
  points: FaMeetingBrief["points"];
  report?: FaMeetingBrief["report"];
  exports?: FaMeetingBrief["exports"];
}

export function buildBrief(input: FaBriefInput): FaMeetingBrief {
  const { db, event, timezone, now } = input;
  const dealId = String(event.deal_id);
  const firmId = typeof event.firm_id === "string" ? event.firm_id : null;
  const contactId = typeof event.contact_id === "string" ? event.contact_id : null;
  const one = (name: string, id: string | null): FaRow | null => (id ? selectAllWhere(db, resourceOf(name), sql`id = ${id}`)[0] ?? null : null);
  const deal = one("deals", dealId);
  const firm = one("investment_firms", firmId);
  const contact = one("investor_contacts", contactId);
  const tracklog = tracklogOf(db, dealId, firmId);
  const roomId = eventInfos(db, [event])[0]?.dealRoomId || null;
  const dealSource = record("deal", deal);
  const tracklogSource = record("tracklog", tracklog);
  const entries = tracklog ? feedbackEntriesOf(tracklog) : [];

  /* 对方是谁：机构的性质、偏好、决策链，投资人的职位和偏好。 */
  const firmLines = new Lines();
  if (firm) {
    const firmSource = record("firm", firm);
    firmLines.add(text(firm.org_english_name) ? `${text(firm.org_name)}（${text(firm.org_english_name)}）` : text(firm.org_name), firmSource);
    const traits = [
      list(firm.fund_type).length > 0 ? `机构性质：${list(firm.fund_type).join("、")}` : "",
      list(firm.investment_stages).length > 0 ? `投资阶段：${list(firm.investment_stages).join("、")}` : "",
      list(firm.preferred_tracks).length > 0 ? `偏好赛道：${list(firm.preferred_tracks).join("、")}` : "",
    ].filter(Boolean);
    if (traits.length > 0) firmLines.add(traits.join("；"), firmSource);
    if (text(firm.ic_mechanism)) firmLines.add(`决策机制：${clip(text(firm.ic_mechanism), 200)}`, firmSource);
    if (text(firm.org_description)) firmLines.add(`简介：${clip(text(firm.org_description), 200)}`, firmSource);
    if (text(firm.latest_meeting_notes)) firmLines.add(`最近一次的交流记录：${clip(text(firm.latest_meeting_notes), 200)}`, firmSource);
  } else {
    firmLines.add("这场会没有记对方机构。");
  }
  if (contact) {
    const contactSource = record("contact", contact);
    firmLines.add(`投资人：${[text(contact.name), text(contact.title)].filter(Boolean).join("，")}`, contactSource);
    const preference = [
      list(contact.preferred_tracks).length > 0 ? list(contact.preferred_tracks).join("、") : "",
      list(contact.investment_stages).length > 0 ? list(contact.investment_stages).join("、") : "",
    ].filter(Boolean);
    if (preference.length > 0) firmLines.add(`这位的偏好：${preference.join("；")}`, contactSource);
    if (text(contact.investment_preference)) firmLines.add(`投资偏好：${clip(text(contact.investment_preference), 200)}`, contactSource);
    if (text(contact.past_investments)) firmLines.add(`过往投资案例：${clip(text(contact.past_investments), 200)}`, contactSource);
    if (firmId) {
      for (const other of selectAllWhere(db, resourceOf("investor_contacts"), sql`firm_id = ${firmId} and id <> ${String(contact.id)}`).slice(0, 6)) {
        firmLines.add(`这家机构的其他联系人：${[text(other.name), text(other.title)].filter(Boolean).join("，")}`, record("contact", other));
      }
    }
  }

  /* 这个项目里谈到哪：跟进状态、发过的材料、历次反馈、上次的下一步、以前开过的会。 */
  const historyLines = new Lines();
  if (!tracklog) {
    historyLines.add("这个项目对这家机构还没有对接记录。");
  } else {
    historyLines.add(`跟进状态：${text(tracklog.follow_status)}`, tracklogSource);
    for (const tick of sentTicksOf(tracklog)) historyLines.add(`已经发过：${tick.label}${tick.date ? `（${dayLabel(tick.date)}）` : ""}`, tracklogSource);
    if (text(tracklog.disposition)) historyLines.add(`上次记的态度：${dispositionLabel(tracklog.disposition)}`, tracklogSource);
    // 最多看最近 8 条。序号从最早那条数起，和界面上一样。
    entries.slice(-8).forEach((entry, index) => {
      const n = entries.length - Math.min(entries.length, 8) + index + 1;
      historyLines.add(`${entry.date ? `${dayLabel(entry.date)} ` : ""}反馈：${clip(entry.text, 200)}`, source("feedback", `${String(tracklog.id)}:${String(n)}`), entry.date);
    });
    if (text(tracklog.next_action)) {
      historyLines.add(`上次记的下一步：${clip(text(tracklog.next_action), 200)}${tracklog.next_due_at ? `（期限 ${dayLabel(dayOf(tracklog.next_due_at))}）` : ""}`, tracklogSource);
    }
    if (text(tracklog.reopen_condition)) historyLines.add(`重新联系的条件：${clip(text(tracklog.reopen_condition), 200)}`, tracklogSource);
    if (text(tracklog.step)) historyLines.add(`接触阶段：${text(tracklog.step)}`, tracklogSource);
    if (firmId) {
      for (const past of pastMeetings(db, event, dealId, firmId, now)) {
        historyLines.add(`以前开过的会：${whenLabel(past.start_time, timezone)} ${text(past.meeting_type)} ${meetingTitle(past)}`, record("event", past), String(past.start_time));
      }
    }
  }

  /* 别的项目里的往来：同一家机构在别的项目上谈到哪、说过什么。 */
  const otherLines = new Lines();
  for (const row of (firmId ? tracklogsOfFirm(db, firmId) : [])
    .filter((item) => item.deal_id !== dealId)
    .sort((a, b) => new Date(String(b.updated_at)).getTime() - new Date(String(a.updated_at)).getTime())
    .slice(0, 8)) {
    const other = one("deals", String(row.deal_id));
    const last = feedbackEntriesOf(row).at(-1);
    const who = personNames(db, list(row.contact_ids).slice(0, 3));
    otherLines.add(`别的项目里的往来：${text(other?.short_name) || "（项目已不在）"} · ${text(row.follow_status)}${who ? ` · ${who}` : ""}`, record("tracklog", row));
    if (last) otherLines.add(`${last.date ? `${dayLabel(last.date)} ` : ""}那边的反馈：${clip(last.text, 160)}`, record("tracklog", row), last.date);
  }
  if (otherLines.items.length === 0) otherLines.add("这家机构在别的项目里还没有往来。");

  /* 项目的关键事实和材料。 */
  const projectLines = new Lines();
  if (deal) {
    const headline = [
      text(deal.company_full_name) && text(deal.company_full_name) !== text(deal.short_name) ? `${text(deal.short_name)}（${text(deal.company_full_name)}）` : text(deal.short_name),
      text(deal.status), text(deal.funding_round), text(deal.funding_amount),
    ].filter(Boolean);
    if (headline.length > 0) projectLines.add(headline.join(" · "), dealSource);
    if (list(deal.track).length > 0) projectLines.add(`赛道：${list(deal.track).join("、")}`, dealSource);
    if (text(deal.highlights)) projectLines.add(`一句话亮点：${clip(text(deal.highlights), 300)}`, dealSource);
    if (text(deal.investment_logic)) projectLines.add(`投资逻辑：${clip(text(deal.investment_logic), 300)}`, dealSource);
    projectLines.add(`负责人：${personNames(db, [deal.deal_owner]) || "没有记"}；团队：${personNames(db, list(deal.team_members)) || "没有记"}`, dealSource);
  }
  for (const file of selectAllWhere(db, resourceOf("deal_documents"), sql`deal_id = ${dealId}`).slice(0, 10)) {
    const name = text(file.file_name);
    const fileId = text(file.local_file_id) || text(file.file_url);
    projectLines.add(
      `项目文件：${name}（${text(file.doc_type)}）`,
      record("file", file),
      undefined,
      { fileId, documentId: String(file.id), name } satisfies FaBriefFile,
    );
  }
  if (roomId) {
    for (const doc of dealDocuments(db, roomId, 8)) {
      const name = text(doc.title);
      projectLines.add(
        `项目里的文档：${clip(name, 80)}`,
        source("document", doc.id),
        undefined,
        { fileId: "", cloudDocumentId: String(doc.id), name } satisfies FaBriefFile,
      );
    }
  }

  /* 已承诺事项和待交付事项。 */
  const owedLines = new Lines();
  if (tracklog && text(tracklog.owed)) owedLines.add(`待交付事项：${clip(text(tracklog.owed), 200)}`, tracklogSource);
  if (tracklog && text(tracklog.next_action)) owedLines.add(`答应过的下一步：${clip(text(tracklog.next_action), 200)}`, tracklogSource);
  const todos = selectAllWhere(db, resourceOf("deal_todos"), sql`deal_id = ${dealId} and completed = 0`)
    .sort((a, b) => new Date(String(a.deadline)).getTime() - new Date(String(b.deadline)).getTime());
  for (const todo of todos.slice(0, 10)) {
    owedLines.add(`还没做完的待办：${clip(text(todo.title), 80)}（${whenLabel(todo.deadline, timezone)}，${personNames(db, list(todo.assignees)) || "没有指定人"}）`, record("todo", todo), String(todo.deadline));
  }
  if (owedLines.items.length === 0) owedLines.add("没有记下已承诺事项和待交付事项。");

  const attendeeNames = personNames(db, list(event.attendees));
  return {
    eventId: String(event.id),
    meeting: {
      title: meetingTitle(event),
      meetingType: text(event.meeting_type),
      startTime: columnTimeIso(event.start_time) ?? "",
      endTime: columnTimeIso(event.end_time) ?? "",
      place: [text(event.location_type), text(event.location_address)].filter(Boolean).join(" · "),
      attendees: attendeeNames ? attendeeNames.split("、") : [],
    },
    project: deal && roomId ? { dealId, roomId, title: text(deal.short_name) } : null,
    firm: firm ? { firmId: String(firm.id), title: text(firm.org_name) } : null,
    contact: contact ? { contactId: String(contact.id), name: text(contact.name), title: text(contact.title) } : null,
    sections: [
      { key: "firm", lines: firmLines.items },
      { key: "history", lines: historyLines.items },
      { key: "others", lines: otherLines.items },
      { key: "project", lines: projectLines.items },
      { key: "owed", lines: owedLines.items },
    ],
    points: input.points,
    report: input.report ?? { state: "none", report: null, shareable: null, generatedAt: null },
    exports: input.exports ?? { docx: null, pdf: null },
  };
}

/** 简报里所有带编号的行，给模型写要点用。 */
export function briefLinesOf(brief: FaMeetingBrief): Array<{ text: string; source: string }> {
  return brief.sections.flatMap((section) => section.lines).flatMap((line) => (line.source ? [{ text: line.text, source: line.source }] : []));
}

/** 数据的指纹：正文变了，要点就该重写。 */
export function briefHashOf(brief: FaMeetingBrief): string {
  return hashOf(brief.sections.map((section) => [section.key, section.lines.map((line) => line.text)]));
}

/** 核对模型写的要点：每条至少引一个真出现过的编号，引错的编号去掉，一个都不剩的要点不要。 */
export function parseBriefPoints(output: string, valid: ReadonlySet<string>): FaMeetingBriefPoint[] {
  const points: FaMeetingBriefPoint[] = [];
  for (const item of asList(parseJsonObject(output).points)) {
    const body = clip(asText(asRecord(item)?.text) ?? "", MAX_POINT_CHARS);
    const basis = [...new Set(list(asRecord(item)?.basis).filter((key) => valid.has(key)))];
    if (!body || basis.length === 0) continue;
    points.push({ text: body, sources: basis });
    if (points.length >= MAX_POINTS) break;
  }
  return points;
}

const BLOCK_TITLES = new Set(["背景", "上次说到哪", "今天的议题", "要问的问题", "分寸"]);
const BLOCK_TEXT_MAX = 2000;
const BLOCK_ITEM_MAX = 200;

/**
 * 核对模型写的参会简报：只收五段已知标题，段落至少一句，清单和问答至少一条。
 * 一段都没有就不收。问答的“问”和“答”配不成对的丢掉。
 * 每句的 basis 只留上面真出现过的编号；来源卡按编号写记录名称，编号没法看。
 */
export function parseBriefReport(
  output: string,
  sourceTitles: ReadonlyMap<string, string> = new Map(),
): { report: FaMeetingReport | null; shareable: string | null } {
  const valid = (value: unknown): string[] => [...new Set(list(value).filter((key) => sourceTitles.size === 0 || sourceTitles.has(key)))];
  const root = parseJsonObject(output);
  const opening = clip(asText(root.opening) ?? "", MAX_POINT_CHARS * 2);
  const openingSources = valid(root.opening_basis);
  const blocks: FaMeetingReportBlock[] = [];
  for (const item of asList(root.blocks)) {
    const raw = asRecord(item);
    const title = clip(asText(raw?.title) ?? "", 40);
    if (!title || !BLOCK_TITLES.has(title)) continue;
    const kind: "paragraph" | "list" | "qa" = raw?.kind === "qa" ? "qa" : raw?.kind === "list" ? "list" : "paragraph";
    if (kind === "paragraph") {
      const text = clip(asText(raw?.text) ?? "", BLOCK_TEXT_MAX);
      if (text) blocks.push({ kind, title, text, claims: [{ text, sources: valid(raw?.basis) }] });
      continue;
    }
    if (kind === "list") {
      const claims = asList(raw?.items)
        .map((one) => {
          const row = asRecord(one);
          // 新形状 {text, basis}；老形状直接一串文字。
          const text = clip(asText(row?.text) ?? asText(one) ?? "", BLOCK_ITEM_MAX);
          return { text, sources: valid(row?.basis) };
        })
        .filter((one) => one.text !== "");
      if (claims.length > 0) blocks.push({ kind, title, claims });
      continue;
    }
    // qa：每个 {q, a} 一条；不是这种形状的当一个纯问题。
    const claims: FaMeetingReportClaim[] = [];
    const questions: string[] = [];
    for (const one of asList(raw?.items)) {
      const qa = asRecord(one);
      const q = clip(asText(qa?.q) ?? asText(qa) ?? "", BLOCK_ITEM_MAX);
      const a = clip(asText(qa?.a) ?? "", BLOCK_ITEM_MAX * 2);
      if (!q) continue;
      questions.push(q);
      claims.push({ text: a || "（没有写理由）", sources: valid(qa?.basis) });
    }
    if (questions.length > 0) blocks.push({ kind, title, claims, questions });
  }
  // 对外版已经不用了：模型不再写它，写了也不收。
  const shareable = null;
  if (blocks.length === 0) return { report: null, shareable };
  return { report: { opening, openingSources, audience: "associate", blocks }, shareable };
}

/** 来源编号和记录名称，给来源卡用。来源是简报里出现的记录编号。 */
export function briefSourcesOf(lines: ReadonlyArray<{ text: string; source?: string }>): Array<{ source: string; title: string }> {
  return lines
    .filter((line): line is { text: string; source: string } => typeof line.source === "string")
    .map((line) => ({ source: line.source, title: clip(line.text, 120) }));
}
