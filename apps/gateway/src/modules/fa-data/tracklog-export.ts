/**
 * 把一个项目的对接记录导成 Excel。列照线上版的导出，共 21 列（操作清单“对接记录：宽表的列”一节）：
 * 前八列是序号、机构名称、投资人、优先级、路演时间、管访时间、跟进状态、投资人反馈，后面是各个勾的日期。
 * “TS 发送”“SPA/SHA 发送”是线上版的旧列，只进导出。
 *
 * 这里的行是接口上的形式（FaRow），时间是 ISO 字符串。导出一律写成文字，免得 Excel 自己改格式。
 * 时间按网关所在电脑的时区写。
 */
import ExcelJS from "exceljs";
import { FA_FOLLOW_STATUS_ORDER, FA_MGMT_VISIT_TYPE, FA_ROADSHOW_TYPE } from "./options.js";
import type { FaDataService } from "./service.js";
import type { FaRow } from "./rows.js";

/** 列名和取哪一列的日期。 */
const TICK_DATE_COLUMNS: ReadonlyArray<readonly [header: string, column: string]> = [
  ["Teaser", "teaser_sent_at"],
  ["NDA", "nda_sent_at"],
  ["BP", "bp_sent_at"],
  ["DP", "dp_sent_at"],
  ["FM", "fm_sent_at"],
  ["尽调资料", "dd_materials_sent_at"],
  ["TS 发送", "ts_sent_at"],
  ["TS 机构发出", "ts_issued_at"],
  ["TS 完成签署", "ts_signed_at"],
  ["SPA/SHA 发送", "spa_sha_sent_at"],
  ["SPA/SHA 机构发出", "spa_sha_issued_at"],
  ["SPA/SHA 完成签署", "spa_sha_signed_at"],
  ["打款", "payment_sent_at"],
];

/** 列表一次最多给这么多条，和读写接口的上限一样。 */
const MAX_ROWS = 2000;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const pad = (value: number): string => String(value).padStart(2, "0");

/** 接口上的时间按本地时区写成 YYYY-MM-DD HH:mm。本来就是日期的原样给。空值和认不出的给空文字。 */
function localText(value: unknown, withTime: boolean): string {
  if (!text(value)) return "";
  if (DAY.test(text(value))) return text(value);
  const date = new Date(text(value));
  if (Number.isNaN(date.getTime())) return "";
  const day = `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return withTime ? `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}` : day;
}

/** 机构名和投资人名按编号去查。一次导出里同一个编号只查一次。 */
class Names {
  private readonly firms = new Map<string, string>();
  private readonly people = new Map<string, string>();

  constructor(private readonly service: FaDataService) {}

  firm(id: unknown): string {
    return this.nameOf(this.firms, "investment_firms", "org_name", id);
  }

  person(id: unknown): string {
    return this.nameOf(this.people, "investor_contacts", "name", id);
  }

  private nameOf(cache: Map<string, string>, resource: string, column: string, id: unknown): string {
    const key = text(id);
    if (!key) return "";
    const known = cache.get(key);
    if (known !== undefined) return known;
    const name = text(this.service.list(resource, { id: key }).items[0]?.[column]);
    cache.set(key, name);
    return name;
  }
}

const statusRank = (status: unknown): number => {
  const index = (FA_FOLLOW_STATUS_ORDER as readonly string[]).indexOf(text(status));
  return index < 0 ? FA_FOLLOW_STATUS_ORDER.length : index;
};

/** 要导的对接记录：按跟进状态的固定先后排，再按机构名称。不在那九种里的状态排在最后。 */
export function listTracklogForExport(service: FaDataService, dealId: string, followStatus?: string | null): FaRow[] {
  const names = new Names(service);
  const items = service.list("deal_tracklog", followStatus
    ? { deal_id: dealId, follow_status: followStatus, pageSize: MAX_ROWS }
    : { deal_id: dealId, pageSize: MAX_ROWS }).items;
  return items.sort((a, b) =>
    statusRank(a.follow_status) - statusRank(b.follow_status)
    || names.firm(a.firm_id).localeCompare(names.firm(b.firm_id), "zh"));
}

/** 联系人有几个就写几个，用顿号连。清单是空的时退回用那一个联系人。 */
function contactNames(row: FaRow, names: Names): string {
  const listed = Array.isArray(row.contact_ids) ? row.contact_ids.filter((id) => text(id)) : [];
  const single = text(row.contact_id);
  return [...new Set(listed.length > 0 ? listed : single ? [single] : [])].map((id) => names.person(id)).filter(Boolean).join("、");
}

/** 这个项目对这家机构，这一类会议最早的一场。没有就给空文字。 */
function firstMeeting(service: FaDataService, dealId: string, row: FaRow, meetingType: string): string {
  const firmId = text(row.firm_id);
  if (!firmId) return "";
  const earliest = service.list("calendar_events", { deal_id: dealId, firm_id: firmId, meeting_type: meetingType, sort: "start_time", order: "asc", pageSize: MAX_ROWS }).items[0];
  return localText(earliest?.start_time, true);
}

/** 把对接记录写成 Excel。rows 是接口上形式的行，已经排好序。表头加粗，首行冻结。 */
export async function buildTracklogWorkbook(service: FaDataService, deal: FaRow, rows: readonly FaRow[]): Promise<Buffer> {
  const names = new Names(service);
  const dealId = String(deal.id);
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("机构清单", { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = [
    { header: "序号", key: "seq", width: 6 },
    { header: "机构名称", key: "firm", width: 24 },
    { header: "投资人", key: "contacts", width: 18 },
    { header: "优先级", key: "priority", width: 8 },
    { header: "路演时间", key: "roadshow", width: 16 },
    { header: "管访时间", key: "visit", width: 16 },
    { header: "跟进状态", key: "status", width: 12 },
    { header: "投资人反馈", key: "feedback", width: 40 },
    ...TICK_DATE_COLUMNS.map(([header], index) => ({ header, key: `tick${String(index)}`, width: Math.max(12, header.length * 2 + 2) })),
  ];
  rows.forEach((row, index) => {
    const values: Record<string, string | number> = {
      seq: index + 1,
      firm: names.firm(row.firm_id),
      contacts: contactNames(row, names),
      priority: text(row.priority),
      roadshow: firstMeeting(service, dealId, row, FA_ROADSHOW_TYPE),
      visit: firstMeeting(service, dealId, row, FA_MGMT_VISIT_TYPE),
      status: text(row.follow_status),
      feedback: text(row.investor_feedback),
    };
    TICK_DATE_COLUMNS.forEach(([_header, column], at) => {
      values[`tick${String(at)}`] = localText(row[column], false);
    });
    sheet.addRow(values);
  });
  sheet.getRow(1).font = { bold: true };
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
