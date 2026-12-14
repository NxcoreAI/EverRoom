/**
 * 操作指南：分级加载的第一层。工具说明只说做什么，这里讲怎么配合、有哪些规则。
 * 每篇一个主题。会变的规则不写死，生成时从代码和选项表里读。
 */
import { FA_PROJECT_STATUSES } from "../fa-data/options.js";
import { FA_RESOURCES, type FaResourceName } from "../fa-data/resources.js";
import { FA_DISCLOSURE_ITEMS, FA_RESOURCE_LABELS } from "./dictionary.js";

export const FA_GUIDE_TOPICS = [
  "start", "project", "work_items", "tracklog", "todos", "meetings", "documents", "investors", "match", "writing", "sync",
] as const;
export type FaGuideTopic = (typeof FA_GUIDE_TOPICS)[number];

const TOPIC_LABELS: Readonly<Record<FaGuideTopic, string>> = {
  start: "数据地图和通用做法",
  project: "项目、状态怎么转、立项评估、交割",
  work_items: "工作项",
  tracklog: "对接记录、跟进状态、勾、反馈",
  todos: "待办和它的日程",
  meetings: "日程",
  documents: "项目文件和分发",
  investors: "机构、投资人、投资事件",
  match: "给项目找投资人候选",
  writing: "写入规则、被拦下怎么办、删除确认",
  sync: "数据在哪里、和云端的关系",
};

/** 生成指南时要读的当时数据：选项表里的值。 */
export interface FaGuideData {
  readonly optionLabels: (category: string) => string[];
}

/**
 * 状态之间允许怎么转，键是现在的状态。和 fa-data/rules.ts 里的规则是同一张表：
 * 那边是规则用的，这边是说给模型听的。测试里对着服务的真实做法核一遍，两边不一样会拦下。
 * （规则那个文件上有别的进行中的改动，所以不从那里导出。）
 */
export const FA_STATUS_MOVES: Readonly<Record<string, readonly string[]>> = {
  Leads: ["Pitch", "Pass"],
  Pitch: ["执行中", "Lose"],
  执行中: ["Hold", "Follow", "已交割", "Lose"],
  Follow: ["执行中", "已交割", "Lose"],
  Hold: ["执行中"],
  已交割: [],
  // 标错了可以撤回：退回到改成 Lose 以前的那一种（争取中、执行中、等进展）。
  Lose: ["Pitch", "执行中", "Follow"],
  Pass: [],
};

/** 八种状态在界面上叫什么。值的写法照客户的：有的用英文。 */
export const FA_STATUS_LABELS: Readonly<Record<string, string>> = {
  Leads: "线索", Pitch: "争取中", 执行中: "执行中", Follow: "等进展", Hold: "暂停", 已交割: "已交割", Lose: "丢失", Pass: "不接",
};

export function isGuideTopic(value: unknown): value is FaGuideTopic {
  return typeof value === "string" && (FA_GUIDE_TOPICS as readonly string[]).includes(value);
}

/** 不带主题时的目录。 */
export function guideCatalog(): string {
  const lines = ["操作指南的目录。用 fa_guide 读其中一篇："];
  for (const topic of FA_GUIDE_TOPICS) lines.push(`- ${topic}：${TOPIC_LABELS[topic]}`);
  lines.push("每一类记录有哪些字段，用 fa_schema 查。");
  return lines.join("\n");
}

/** 状态值和叫法不一样时两个都写，一样时只写一个：Leads 线索、执行中。 */
const statusName = (status: string): string => {
  const label = FA_STATUS_LABELS[status];
  return label && label !== status ? `${status} ${label}` : status;
};

function movesText(): string {
  const lines: string[] = [];
  for (const status of FA_PROJECT_STATUSES) {
    const moves = FA_STATUS_MOVES[status] ?? [];
    if (moves.length > 0) lines.push(`- ${statusName(status)} → ${moves.map(statusName).join("、")}`);
  }
  const ends = FA_PROJECT_STATUSES.filter((status) => (FA_STATUS_MOVES[status] ?? []).length === 0);
  return `${lines.join("\n")}\n${ends.map(statusName).join("、")} 是终点，不能再转。`;
}

function joinNames(names: readonly string[]): string {
  return names.join("、");
}

function start(): string {
  const projectGroup = ["deals", "deal_progress", "deal_tracklog", "deal_call_reports", "deal_closings", "deal_todos", "deal_roadshow_summaries", "deal_documents", "watermark_logs"] as const;
  const library = ["investment_firms", "investor_contacts", "investment_events", "investment_event_rounds"] as const;
  const readOnly = ["custom_options", "track_categories", "profiles", "deal_state_changes", "activity_log"] as const;
  const line = (names: readonly FaResourceName[]): string => names.map((name) => `${FA_RESOURCE_LABELS[name]} ${name}`).join("、");
  return [
    `【数据地图】共 ${String(Object.keys(FA_RESOURCES).length)} 类记录，分四组。`,
    `项目这一组：${line(projectGroup)}、日程 calendar_events。`,
    `库：${line(library)}。`,
    `只读：${line(readOnly)}。`,
    "怎么连：项目下的记录用 deal_id 指向项目；对接记录用 firm_id 指向机构、contact_id 指向投资人；分发记录用 document_id 指向项目文件。",
    "编号怎么找：用 fa_list 加 search 按名称搜，从结果里取 id。不要自己编编号。",
    "【通用做法】",
    "1. 第一次写某一类记录，先用 fa_schema 查字段。",
    "2. 改以前先看现状：fa_list 或 fa_get。",
    "3. 只在用户要求时写入。拿不准用户的意思就先问。",
    "4. 一次要改好几处，就分几步做，每一步看清结果再做下一步。",
    "5. 做完用一两句话告诉用户改了什么。被拦下就照原话告诉用户原因。",
    "【范围】",
    "项目对话里：工具自动限定在当前项目。属于项目的记录不用给 deal_id。",
    "首页里：能看全部。改某个项目的档案要去那个项目的对话里做。",
  ].join("\n");
}

function project(data: FaGuideData): string {
  const passReasons = data.optionLabels("pass_reason");
  const loseReasons = data.optionLabels("lose_reason");
  return [
    "【新建项目】用 fa_project_create，给 title。可以一起给赛道、轮次、创始人（键是 deals 的列名）。",
    "【改资料】用 fa_update 改 deals。改简称（short_name）时，名单和房间里的名字一起改。",
    "【八种状态】用 fa_transition_deal 改，给 to。能怎么转：",
    movesText(),
    "转以前要先有的：",
    `- 不接：原因可以不填；填的时候${passReasons.length > 0 ? `选项是 ${joinNames(passReasons)}，` : ""}都不合适就写“其他：说明”。`,
    `- 丢失：原因可以不填${loseReasons.length > 0 ? `；原因的选项是 ${joinNames(loseReasons)}` : ""}。竞争 FA 不是必填，知道就记在立项评估里（competing_fa）。标错了可以撤回：用 fa_update 把 deals 的 status 给成能转的几种之一，网关按改成 Lose 以前的状态退回。`,
    "- 暂停：原因可以不填。",
    "- 争取中转执行中：“评估与内部立项”这一项要先记完成，就是立项通过。",
    "- 线索转争取中：立项评估要先填完。会议时间、客户参会人、本机构参会人、五项评分；不适用的评分把对应的 _na 记为 true。",
    // 下面三行跟着 rules.ts 的 applyStatusMove 走，那边的规则改了这里要同步改。
    "转了以后跟着变的：",
    "- 转争取中：项目获取与登记记完成，初筛与创始人访谈开始。",
    "- 争取中转执行中：正式启动开始；签约日和启动日没填的记当天。",
    "- 转已交割：没完成的工作项都记完成，另起一项“复盘”。",
    "【立项评估】一个项目一份（deal_call_reports）。没有就用 fa_create 新增，只给 deal_id 和要记的字段。五项评分是 0 到 100。",
    "【交割】已交割的项目记交割记录（deal_closings），一家机构一行。顾问费自动算。",
    "【概览页】项目的概览页只放助手做完的事。在项目对话里做完一件事（总结、起草、整理、登记文件）以后，用 fa_project_summary 把结果写成一段：kind、title、body。同一件事只写一条，改写过的不要重复写。它不替代回复。",
  ].join("\n");
}

function workItems(data: FaGuideData): string {
  const names = data.optionLabels("work_item");
  return [
    "【工作项】一个项目里一项工作一行（deal_progress）。没建过行的，记的时候自动建。",
    `名字按先后：${joinNames(names)}。`,
    "【记进度】用 fa_set_work_item，给 phase 和 state：",
    "- doing 开始。开始日记当天。",
    "- done 完成。开始日和完成日记当天。",
    "- todo 改回未开始。",
    "- redo 重做。必须写 reason。",
    "- not_applicable 不适用。必须写 reason。",
    "计划完成日用 fa_set_work_item 的 planned_date。",
    "【规则】",
    "- 已完成和不适用不能同时成立。",
    "- “评估与内部立项”记完成就是立项通过。立项评估要先填完，见 project 篇。",
  ].join("\n");
}

function tracklog(): string {
  return [
    "【对接记录】一个项目和一家机构最多一行（deal_tracklog）。",
    "【加机构】先在机构库里找到这家机构：fa_list 给 resource investment_firms 和 search。再用 fa_create 新增 deal_tracklog，给 deal_id 和 firm_id；有联系人再给 contact_id。一次加多家用 fa_batch。",
    "【机构库里没有的】先用 fa_create 新增 investment_firms，必须给 org_name。加之前先搜一下，同名的不重复建。",
    "【跟进状态】用 fa_update 改 follow_status。可选的值见 fa_schema。",
    `【勾】用 fa_set_disclosure，给 item 和 date。取消勾时 date 给 null。勾有 ${String(FA_DISCLOSURE_ITEMS.length)} 个：${FA_DISCLOSURE_ITEMS.map(([, , label]) => label).join("、")}。`,
    "勾上前六个里的一个（都是发出去的文件），跟进状态是待推荐时会自动变成已推荐。",
    "【反馈】用 fa_record_feedback：action 是 add 时给 text；edit 和 delete 要给 position，从 1 数起。可以同时给 disposition 记态度。",
    "【下一步】next_action、next_due_at、owed、reopen_condition、note，用 fa_update 改。",
    "【自动往前走】排会和分发文件都会让对接记录自动建行或往前走，见 meetings 篇和 documents 篇。",
  ].join("\n");
}

function todos(): string {
  return [
    "【待办】deal_todos，属于项目。",
    "【新建】用 fa_create，给 deal_id、title、deadline。deadline 是带时区的时间。用户没说截止时间，先问清楚。",
    "【改】用 fa_update：title、deadline、description、assignees。",
    "【完成、改回未完成】用 fa_update 给 completed，true 是完成。",
    "【删除】用 fa_delete。",
    "【联动】新建待办会自动建一条日程，从截止前一小时到截止。改待办的截止时间，日程跟着改。删待办，日程一起删。这条日程不用自己建，也不要直接改它。",
    "【查逾期的】fa_list 给 filters {\"completed\": false, \"deadline_lte\": \"现在的时间\"}。",
  ].join("\n");
}

function meetings(): string {
  return [
    "【日程】calendar_events。deal_id 是 null 时不归任何项目。",
    "【新建】用 fa_create，必须给 meeting_type、meeting_name、start_time、end_time。结束要晚于开始。",
    "- 归某个项目：给 deal_id。",
    "- 和某家机构、某位投资人的会：再给 firm_id、contact_id。",
    "- 地点：location_type 是线上或线下。线下给 location_address。",
    "【自动打勾】归项目、带机构的会，meeting_type 是下面三种之一时，这家机构的对接记录会自动建行或往前走：",
    "- 投资人约见公司：对接记录是待推荐、已推荐或待路演时，变成待路演（会还没开）或已路演（会开过了）。",
    "- 本机构约见投资人：不改状态。",
    "- 管理层访谈：不改状态。",
    "三种会在没有对接记录时都会自动建一行。日程带 contact_id 时，这位投资人记进对接记录。",
    "【查某一天的会】fa_list 给 filters {\"start_time_gte\": \"这一天的开始\", \"start_time_lte\": \"这一天的结束\"}。",
    "【待办的日程】待办自动建的那条日程，类型是内部会议，名字以 DDL- 开头。不要直接改它，改待办。",
  ].join("\n");
}

function documents(): string {
  return [
    "【项目文件】deal_documents。file_url 是文件在文件库里的编号。",
    "【登记文件】用 fa_document_add，给 PDF 在用户电脑上的 path。doc_type 不给时按文件名认：带 teaser 或匿名概要的是 Teaser，带 bp 的是 BP，带 deck 或 pitch 的是 Pitch Deck，其余是其他。",
    "【改名、改种类、删除】用 fa_update、fa_delete，resource 给 deal_documents。",
    "【分发】用 fa_distribute，给一份 Teaser 或 BP 的 document_id，和要发的对接记录 tracklog_ids。每家机构存一份带“仅供某机构参考”水印的 PDF，并记一条分发记录。",
    "分发以后对接记录上对应的勾自动打上，待推荐变成已推荐。",
    "【查发给过谁】fa_list 给 resource watermark_logs，filters 给 document_id。",
  ].join("\n");
}

function match(): string {
  return [
    "【什么时候用】用户问「给这个项目找投资人」「还有哪些机构适合推」「谁还没接触过」，一律用 fa_investor_match，一次调用出整个项目的名单。",
    "【不要怎么做】不要用 fa_list 逐页翻 investment_firms 或 investor_contacts 再自己筛。机构库有七百多家，逐条查又慢又不统一，名单口径会和上次对不上。fa_list 只用来看某一家机构或某一位投资人的详情。",
    "【结果怎么读】三档：推荐（分数到线、排在硬筛通过者前列）、待核（分数不够或资料缺，要人判断）、出局（已是股东、已 Pass 或暂停且没有重启信号、阶段差得太远）。每条带分数依据、最匹配的联系人和资料缺口。出局默认只给汇总，要看具体某几家用 tier=excluded。",
    "【可比公司】用户给了可比公司就传 comparables；没给时按项目赛道自动从投资记录里找同赛道被投公司当认知依据。想让某些机构加分，就传用户点的公司名。",
    "【改权重】用户对档位或分数有意见时，用 weights 改对应几项，并写清楚改了什么；不要改代码。用户要看某一档用 tier，要重算用 refresh=true。",
    "【回答口径】回复里说清各档几家、推荐里最值得先推的几家、各自的依据；出局的说一句为什么。不要编造库里没有的机构或投资记录。",
  ].join("\n");
}

function investors(): string {
  return [
    "【机构】investment_firms。新增用 fa_create，必须给 org_name。改用 fa_update。",
    "【投资人】investor_contacts。新增必须给 name，用 firm_id 挂到机构上。",
    "加以前先查重：fa_list 给 search 搜名字。已经有同名的，用已有的那一条。",
    "【联系方式】邮箱、微信、手机在 fa_get 的全部字段里，列表里不带。",
    "【投资事件】investment_events 是市场上别的公司的融资事件。新增必须给 short_name。",
    "【融资记录】investment_event_rounds 挂在投资事件下面，必须给 event_id。funding_date 写成 YYYY-MM。",
    "对接记录和交割记录里的 firm_id、contact_id，用的是机构和投资人的编号。",
  ].join("\n");
}

function writing(): string {
  return [
    "【规则在哪】谁能改、值合不合规，都由服务检查，和界面上一样。被拦下是正常的，按提示处理。",
    "【被拦下以后】返回的 status 说明是哪一种：",
    "- invalid_input：参数或字段不对。先用 fa_schema 查这类记录的字段。列名照 schema 写，不要翻译。",
    "- rule_blocked：message 是规则的原话。多半要先用别的工具补一项（见 project 篇、work_items 篇）。补不了就把原话告诉用户，不要绕过。",
    "- scope_blocked：不在这次能改的范围里。告诉用户去哪里做。",
    "- conflict：记录在你读过以后被别人改过。用 fa_get 重新读，看还要不要改。",
    "- needs_confirm：删除要先确认。用户明确同意以后再调一次，带 confirm 是 true。",
    "- duplicate：已经有了同一条记录。data 里是已有的那条，直接用它。",
    "- not_found：编号不对，或者这条记录不属于当前项目。用 fa_list 重新找。",
    "【删除】删了不能恢复。只在用户明确要求时删。删项目会连带删它下面的全部记录。",
    "【写入以后】每次写入在项目的“动态”里记一条，来源是“助手”。",
  ].join("\n");
}

function sync(): string {
  return [
    "【数据在哪里】都在这台电脑的本地库里。界面和工具改的是同一份数据。",
    "【和云端的关系】团队以后靠云端同步数据，以云端为准。云端还没有接上 FA 的接口，现在没有同步。",
    "【对工具的影响】",
    "- 写入只落在本地。不要对用户说已经同步，或者别的同事已经能看到。",
    "- 结果里的 sync 现在都是 local。接上云端以后会多出 pending（等同步）、synced（已同步）、overridden（被云端的数据覆盖）。",
    "- 改以前带上 expected_updated_at，就是读到这条记录时的 updated_at。记录被别人改过时会返回 conflict，不会盖掉新的内容。",
    "【接上云端时的约定】规则由云端跑。选项、同事、赛道分类由管理端维护，这里只能看。",
  ].join("\n");
}

/** 一篇指南的正文。 */
export function guideText(topic: FaGuideTopic, data: FaGuideData): string {
  switch (topic) {
    case "start": return start();
    case "project": return project(data);
    case "work_items": return workItems(data);
    case "tracklog": return tracklog();
    case "todos": return todos();
    case "meetings": return meetings();
    case "documents": return documents();
    case "investors": return investors();
    case "match": return match();
    case "writing": return writing();
    case "sync": return sync();
  }
}
