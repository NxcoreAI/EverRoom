/**
 * 选项表的预置。选项表在客户端只读，维护在管理端；这里只放第一份，以后从 SaaS 同步。
 *
 * 哪些放进来：线上版写死在前端的那些（跟进状态、会议类型、原因清单等），我们不写死。
 * 预置有三处和线上版不一样，理由见 docs/design/fa-project-content-area-plan.zh-CN.md 的 5.1 节：
 * 1. 状态照用户列的八种放。线上版预置的是旧的八项（拟接触、已接触……），没有 Leads 和 Lose。
 * 2. 会议类型里有两项在线上版带着客户机构的名字。产品里不写客户的名字，统一用“本机构”占位；
 *    同步到 SaaS 时由同步模块换成那边的字面值。自动打勾的规则在本地照常认这两个值。
 * 3. 赛道和竞争 FA 是客户自己的数据，仓库里没有，这里不预置。
 * 另：团队角色里没有“未分配”。线上版没分工时存的是空文字，留一项同步时对不上。
 */
import { sql } from "drizzle-orm";
import type { FaDb } from "./rows.js";
import { FA_PRE_SIGNING_ITEMS, FA_WORK_ITEMS } from "./work-items.js";
import { isUuid } from "./values.js";

/** 用户列的八种项目状态，顺序照用户列的。名单也按这个顺序排。 */
export const FA_PROJECT_STATUSES = ["Leads", "Pitch", "执行中", "Follow", "Hold", "已交割", "Lose", "Pass"] as const;
export type FaProjectStatus = (typeof FA_PROJECT_STATUSES)[number];

/** 九种跟进状态。清单默认按这个先后排，和线上版一样。 */
export const FA_FOLLOW_STATUS_ORDER = [
  "已交割", "三方尽调中", "持续跟进中", "已路演", "待路演", "已推荐", "待推荐", "Hold", "Pass",
] as const;
export type FaFollowStatus = (typeof FA_FOLLOW_STATUS_ORDER)[number];

/** 会议类型。前两种和“管理层访谈”会带动对接记录自动往前走。 */
export const FA_ROADSHOW_TYPE = "投资人约见公司";
export const FA_INTERNAL_MEETING_TYPE = "本机构约见投资人";
export const FA_MGMT_VISIT_TYPE = "管理层访谈";
/** 待办自动建的日程用这个类型，和线上版存的一样。它不在可选的五种里。 */
export const FA_TODO_EVENT_TYPE = "内部会议";

export const FA_PRESETS: ReadonlyArray<readonly [category: string, labels: readonly string[]]> = [
  ["deal_status", FA_PROJECT_STATUSES],
  ["follow_status", FA_FOLLOW_STATUS_ORDER],
  ["meeting_type", ["本机构约见公司", FA_ROADSHOW_TYPE, FA_INTERNAL_MEETING_TYPE, FA_MGMT_VISIT_TYPE, "其他"]],
  ["doc_type", ["pitch_deck", "teaser", "bp", "other"]],
  ["recipient_type", ["company", "firm", "other"]],
  ["funding_round", [
    "种子轮", "天使轮", "天使+轮", "天使++轮", "Pre-A轮", "A轮", "A+轮", "B轮", "B+轮", "C轮", "C+轮", "D轮", "E轮", "并购轮", "Pre-IPO轮",
  ]],
  ["pass_reason", ["阶段不符", "赛道不看", "触到红线", "精力不够", "佣金条件谈不拢", "同类项目已饱和", "其他"]],
  ["lose_reason", [
    "创始人选了别家", "估值谈不拢", "尽调以后投资人不投了", "业务或财务数据达不到投资人的要求",
    "赛道遇冷，市场时机不好", "交易结构谈不拢", "创始人中途不融了", "其他",
  ]],
  ["fund_type", ["人民币", "美元", "政府", "CVC"]],
  ["investment_stage", ["早期", "成长期", "中后期", "并购"]],
  ["team_role", ["PO", "PM", "PA", "Sponsor"]],
  ["investor_type", ["新股东", "老股东"]],
  ["location_type", ["线上", "线下"]],
  // 工作项的名字也放进选项表：签约前三项在先，客户图的十六项在后，顺序就是 sort_order。界面从这里取，不另存一份。
  ["work_item", [...FA_PRE_SIGNING_ITEMS, ...FA_WORK_ITEMS]],
];

/**
 * 补齐缺的预置项。重复执行不会有变化。
 * 已有的值不重写，只把这一类的顺序按产品清单重排：同步从云端整表拉下来以后，表里的顺序是云端的；
 * 产品自己的值（跟进状态、项目状态等）按产品清单排，云端多出来的值留在它们后面，先后照原来的。
 */
export function ensureFaPresets(db: FaDb, now: Date): void {
  for (const [category, labels] of FA_PRESETS) {
    const rows = db.all(sql`select id, label, sort_order from fa_custom_options where category = ${category}`) as Array<{ id: string; label: string; sort_order: number }>;
    const existing = new Set(rows.map((row) => row.label));
    labels.forEach((label, index) => {
      if (existing.has(label)) return;
      db.run(sql`insert into fa_custom_options (id, category, label, sort_order, created_at)
        values (${crypto.randomUUID()}, ${category}, ${label}, ${index}, ${now.getTime()})`);
    });
    const rest = rows.filter((row) => !labels.includes(row.label)).sort((a, b) => a.sort_order - b.sort_order);
    const order = [...labels.filter((label) => existing.has(label)), ...rest.map((row) => row.label)];
    const byLabel = new Map(rows.map((row) => [row.label, row]));
    order.forEach((label, index) => {
      const row = byLabel.get(label);
      if (row && row.sort_order !== index) {
        db.run(sql`update fa_custom_options set sort_order = ${index} where category = ${category} and label = ${label}`);
      }
    });
  }
}

export function optionLabels(db: FaDb, category: string): string[] {
  return (db.all(sql`select label from fa_custom_options where category = ${category} order by sort_order, label`) as Array<{ label: string }>)
    .map((row) => row.label);
}

/** 值是不是这一类选项里的一个。选项表里这一类是空的（比如竞争 FA）时，什么都算不在里面。 */
export function isOption(db: FaDb, category: string, value: string): boolean {
  return optionLabels(db, category).includes(value);
}

export function isValidId(value: unknown): value is string {
  return isUuid(value);
}

/**
 * 是不是产品自己的预置项。同步整表拉取时按云端编号删除本地多出来的行，这些行不能删：
 * 云端选项表还没有这些值时，删完这张表就空了，写入一律报“不在可选的范围里”。
 */
export function isBuiltInOption(category: unknown, label: unknown): boolean {
  if (typeof category !== "string" || typeof label !== "string") return false;
  return FA_PRESETS.some(([name, labels]) => name === category && labels.includes(label));
}
