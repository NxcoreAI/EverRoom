/**
 * 字段字典：工具这一侧对每一列的说法。
 *
 * 列从资源登记表里读（fa-data/resources.ts），这里只写三样登记表没有的东西：
 * 每一列的含义、列表里默认带哪几列、哪些列的值是选项或同事。
 * 加了列没写含义，fa-data-mcp 的测试会拦下。
 *
 * 说法照界面上的叫法。金额一律按元记：网关读出时已经按登记表（fa-data/money.ts）把旧库按万元存的列换成了元。
 */
import { FA_PRE_SIGNING_ITEMS, FA_WORK_ITEMS } from "../fa-data/work-items.js";
import type { FaColumnKind, FaResource, FaResourceName } from "../fa-data/resources.js";

/** 这一类记录在工具里叫什么。 */
export const FA_RESOURCE_LABELS: Readonly<Record<FaResourceName, string>> = {
  deals: "项目",
  deal_progress: "工作项",
  deal_tracklog: "对接记录",
  deal_call_reports: "立项评估",
  deal_closings: "交割记录",
  deal_todos: "待办",
  calendar_events: "日程",
  deal_documents: "项目文件",
  watermark_logs: "分发记录",
  deal_roadshow_summaries: "路演小结",
  investment_firms: "机构",
  investor_contacts: "投资人",
  investment_events: "投资事件",
  investment_event_rounds: "融资记录",
  custom_options: "选项",
  track_categories: "赛道分类",
  profiles: "同事",
  deal_state_changes: "状态变更记录",
  activity_log: "动态",
  deal_insights: "助手成果",
};

/** 这一类记录是什么，一句话。 */
const ABOUT: Readonly<Record<FaResourceName, string>> = {
  deals: "一个融资项目",
  deal_progress: "项目里一项工作的进度。一个项目里一项工作只有一行",
  deal_tracklog: "一个项目和一家机构的对接。最多一行",
  deal_call_reports: "一份立项评估。一个项目一份",
  deal_closings: "一家机构的一笔交割",
  deal_todos: "一条待办",
  calendar_events: "一场会议或一条日程",
  deal_documents: "登记进项目的一份文件",
  watermark_logs: "一份打了水印的文件发给了谁",
  deal_roadshow_summaries: "一周一条的路演小结",
  investment_firms: "一家投资机构",
  investor_contacts: "一位投资人",
  investment_events: "市场上一家公司的一起融资事件",
  investment_event_rounds: "一起投资事件里的一轮融资",
  custom_options: "状态、类型、原因清单这类可选项",
  track_categories: "赛道。分一级和二级",
  profiles: "一位同事",
  deal_state_changes: "项目的一次状态变更",
  activity_log: "一次写入留下的记录：谁、何时、改了什么",
  deal_insights: "助手在项目对话里做完一件事，写到概览页上的一段结果",
};

const DEAL = "所属项目的编号（deals 的 id）";
const FIRM = "机构的编号（investment_firms 的 id）";
const CONTACT = "投资人的编号（investor_contacts 的 id）";

/** 各列的含义。登记表里由服务填的列单独给一句。 */
const NOTES: Readonly<Record<FaResourceName, Readonly<Record<string, string>>>> = {
  deals: {
    id: "项目编号",
    room_id: "项目房间的编号。建好以后不能换",
    short_name: "简称。名单和对话里显示的名字",
    project_code: "项目代码",
    company_full_name: "公司全称",
    track: "赛道。写赛道分类里的名字",
    funding_round: "融资轮次",
    funding_amount: "融资金额。照用户给的原样写成文字",
    status: "状态。八种之一",
    highlights: "一句话简介",
    founder: "创始人姓名",
    founder_contact: "创始人手机号",
    deal_owner: "负责人。同事的编号；新建时不给就是创建人",
    internal_source: "内部是谁带来的。同事的编号",
    external_source_type: "来源：投资人、创始人、其他。可以是空文字",
    external_source_contact_id: "来源是投资人时，那位投资人的编号",
    external_source_text: "来源的补充说明",
    team_members: "团队成员。同事编号的数组",
    logo_url: "标志图片的地址",
    fa_signing_date: "签约日",
    fa_expiry_date: "服务截止日",
    is_exclusive: "是否独家",
    fa_fee_rate: "费率，写成百分数，例如 3%",
    estimated_funding_min: "预计融资（最低）。按元记，例如 10000000 表示 1000 万元",
    estimated_funding_max: "预计融资（最高）。按元记，例如 20000000 表示 2000 万元",
    company_address: "公司地址",
    team_member_roles: "团队成员的分工。键是同事编号，值是角色的名字",
    founder_team_background: "团队背景",
    funding_history: "历史融资",
    business_details: "业务与产品",
    launch_date: "启动日",
    priority: "优先级：高、中、低",
    tracklog_sort_config: "对接清单的排序设置",
    lose_reason: "丢失的原因。转丢失时必须给",
    investment_logic: "投资逻辑",
    rejection_reason: "不接的原因。转不接时必须给",
    board_rank: "看板里同一列内的排位。只在本机用，不同步云端",
  },
  deal_progress: {
    id: "编号",
    deal_id: DEAL,
    phase: "工作项的名字",
    started: "开始没有",
    started_at: "开始日",
    ended: "完成没有",
    ended_at: "完成日",
    not_applicable: "是不是不适用",
    planned_date: "计划完成日",
    redo_at: "改回重做的日期",
    redo_reason: "重做的原因",
    not_applicable_reason: "不适用的原因",
  },
  deal_tracklog: {
    id: "对接记录的编号",
    deal_id: DEAL,
    firm_id: FIRM,
    contact_id: "这位对接的投资人的编号",
    priority: "优先级：高、中、低",
    follow_status: "跟进状态。九种之一",
    investor_feedback: "反馈汇总，每条一行。由 fa_record_feedback 维护，不用自己改",
    teaser_sent: "匿名概要发出去了没有",
    teaser_sent_at: "匿名概要发出的时间",
    bp_sent: "BP 发出去了没有",
    bp_sent_at: "BP 发出的时间",
    dp_sent: "数据包发出去了没有",
    dp_sent_at: "数据包发出的时间",
    fm_sent: "财务模型发出去了没有",
    fm_sent_at: "财务模型发出的时间",
    dd_materials_sent: "尽调资料发出去了没有",
    dd_materials_sent_at: "尽调资料发出的时间",
    nda_sent: "保密协议发出去了没有",
    nda_sent_at: "保密协议发出的时间",
    ts_issued: "机构发出 TS 了没有",
    ts_issued_at: "机构发出 TS 的时间",
    ts_signed: "TS 完成签署了没有",
    ts_signed_at: "TS 完成签署的时间",
    spa_sha_issued: "机构发出 SPA/SHA 了没有",
    spa_sha_issued_at: "机构发出 SPA/SHA 的时间",
    spa_sha_signed: "SPA/SHA 完成签署了没有",
    spa_sha_signed_at: "SPA/SHA 完成签署的时间",
    payment_sent: "投资款到账了没有",
    payment_sent_at: "投资款到账的时间",
    ts_sent: "TS 发出去了没有。旧的列",
    ts_sent_at: "TS 发出的时间。旧的列",
    spa_sha_sent: "SPA/SHA 发出去了没有。旧的列",
    spa_sha_sent_at: "SPA/SHA 发出的时间。旧的列",
    contact_ids: "材料发给了哪几位投资人。投资人编号的数组",
    investor_feedbacks: "反馈列表，每条有 date 和 text。由 fa_record_feedback 维护，不用自己改",
    disposition: "态度：strong_interest 强兴趣、interest 有兴趣、watch 观察、pass 拒绝",
    reasons: "原因",
    next_action: "下一步",
    next_due_at: "下一步的截止时间",
    owed: "还欠对方的材料",
    reopen_condition: "重启条件",
    note: "备注",
    step: "接触阶段",
    last_contact_at: "最近一次联系的日期",
  },
  deal_call_reports: {
    id: "编号",
    deal_id: DEAL,
    meeting_date: "会议时间。日期；不给就是当天",
    client_attendees: "客户参会人",
    internal_attendees: "本机构参会人。同事编号的数组",
    expected_funding_currency: "预期融资的币种，例如 CNY",
    expected_funding_amount: "预期融资，单位是元",
    expected_valuation_currency: "预期估值的币种，例如 CNY",
    expected_valuation_amount: "预期估值，单位是元",
    competing_fa: "竞争 FA 的名字；没有就写“没有”。转丢失以前必须填",
    score_industry: "行业评分，0 到 100",
    score_team: "团队评分，0 到 100",
    score_competitiveness: "竞争力评分，0 到 100",
    score_financials: "财务评分，0 到 100",
    score_valuation: "估值评分，0 到 100",
    score_industry_na: "行业这一项是不是不适用",
    score_team_na: "团队这一项是不是不适用",
    score_competitiveness_na: "竞争力这一项是不是不适用",
    score_financials_na: "财务这一项是不是不适用",
    score_valuation_na: "估值这一项是不是不适用",
    meeting_notes: "会议纪要",
    team_background: "团队",
    business_details: "业务与产品",
    funding_history_expectation: "融资计划与风险",
    other_notes: "其他备注",
    core_shareholders: "核心老股东。数组，每项有 name、stake、follow",
  },
  deal_closings: {
    id: "编号",
    deal_id: DEAL,
    firm_id: FIRM,
    investor_type: "类型：新股东、老股东",
    investment_amount: "投资额，单位是元",
    chargeable_amount: "可收费投资额，单位是元",
    fee_rate: "费率。百分数的数字，例如 3 表示 3%",
    fa_fee: "顾问费。自动算出来的，只读",
  },
  deal_todos: {
    id: "编号",
    deal_id: DEAL,
    title: "待办的内容",
    description: "说明",
    deadline: "截止时间。带时区的时间",
    assignees: "负责人。同事编号的数组",
    calendar_event_id: "自动建的日程的编号。不用给",
    completed: "完成没有",
    completed_at: "完成的时间。服务填",
  },
  calendar_events: {
    id: "编号",
    deal_id: "归哪个项目。不归任何项目时是 null",
    is_custom: "名字是不是自己起的",
    custom_meeting_name: "自己起的会议名称",
    meeting_type: "会议类型",
    meeting_name: "会议名称",
    start_time: "开始时间。带时区的时间",
    end_time: "结束时间。带时区的时间，要晚于开始时间",
    location_type: "线上或线下",
    location_address: "地址，或者会议链接",
    attendees: "参会人。同事编号的数组",
    firm_id: FIRM,
    contact_id: CONTACT,
    notes: "备注",
  },
  deal_documents: {
    id: "编号",
    deal_id: DEAL,
    doc_type: "文件种类",
    file_name: "文件名",
    file_url: "文件在文件库里的编号。由 fa_document_add 填",
    local_file_id: "原件在本机文件库里的编号。本地导入过原件才有；云端没有这一列，同步不推也不拉",
    is_current: "是不是当前版。同一项目同一类文件只有一份当前版；本地记，同步不推也不拉",
  },
  watermark_logs: {
    id: "编号",
    document_id: "项目文件的编号（deal_documents 的 id）",
    watermark_text: "水印的文字",
    recipient_type: "发给谁：company 公司、firm 机构、other 其他",
    firm_id: FIRM,
    contact_id: CONTACT,
    distributed_by: "分发人。服务填",
  },
  deal_roadshow_summaries: {
    id: "编号",
    deal_id: DEAL,
    week_start: "这一周周一的日期",
    summary: "这一周的路演小结",
  },
  investment_firms: {
    id: "机构编号",
    room_id: "机构房间的编号。没有就是 null",
    org_name: "机构名称",
    org_english_name: "英文名",
    preferred_tracks: "偏好赛道。赛道名字的数组",
    org_description: "机构简介",
    ic_mechanism: "人员结构和决策机制",
    fund_type: "机构性质",
    investment_stages: "投资阶段",
    latest_meeting_notes: "其他交流信息",
  },
  investor_contacts: {
    id: "投资人编号",
    room_id: "人物房间的编号。没有就是 null",
    firm_id: "所属机构的编号（investment_firms 的 id）",
    name: "姓名",
    english_name: "英文名",
    preferred_tracks: "偏好赛道。赛道名字的数组",
    investment_stages: "投资阶段",
    email: "邮箱",
    wechat: "微信",
    phone: "手机",
    title: "职级",
    past_investments: "过往投资案例",
    latest_meeting_notes: "其他交流信息",
    education_background: "教育背景",
    work_experience: "工作履历",
    investment_preference: "投资偏好",
  },
  investment_events: {
    id: "编号",
    deal_id: "从已交割的项目复制来时，那个项目的编号。一般是 null",
    short_name: "项目简称",
    company_full_name: "公司全称",
    primary_track: "一级赛道",
    secondary_track: "二级赛道",
    description: "项目简介",
  },
  investment_event_rounds: {
    id: "编号",
    event_id: "所属投资事件的编号（investment_events 的 id）",
    funding_date: "融资时间。写成 YYYY-MM；没填是空文字",
    funding_round: "融资轮次",
    investor_firms: "投资机构。数组，每项有 id 和 name",
    investor_contacts: "投资人。数组，每项有 id 和 name",
    firm_ids: "投资机构的编号数组",
    contact_ids: "投资人的编号数组",
    funding_amount: "融资金额。文字",
    valuation: "估值。文字",
    fa_info: "这一轮的 FA。文字数组",
  },
  custom_options: { id: "编号", category: "分类", label: "选项", sort_order: "排序" },
  track_categories: { id: "编号", name: "赛道名字", parent_id: "上级赛道的编号。一级赛道是 null 或 N", sort_order: "排序" },
  profiles: { id: "同事编号", user_id: "登录账号的编号", chinese_name: "中文名", english_name: "英文名", title: "职位", joined_at: "入职日期", in_directory: "在职：在职同事目录里有这一行。离职的人也留行，历史记录还要靠它显示姓名" },
  deal_state_changes: { id: "编号", deal_id: DEAL, from_status: "原来的状态", to_status: "改成的状态", reason: "原因", actor_id: "谁改的。同事的编号" },
  activity_log: {
    id: "编号",
    actor_id: "谁改的。同事的编号",
    source: "来源：human 人工、agent 助手、rule 规则",
    resource: "哪一类记录",
    record_id: "那一条记录的编号",
    action: "动作：create 新建、update 修改、delete 删除",
    deal_id: DEAL,
    changes: "改了哪些字段。数组，每项有 field、before、after",
    evidence: "依据。助手写入时记用户原话",
  },
  deal_insights: {
    id: "编号",
    deal_id: DEAL,
    kind: "做成的是哪一类事：summary 总结、eval 评估、document 文档、file 文件、meeting 会前简报、task 其他",
    title: "一句话说做成了什么",
    body: "结果本身：关键数字、结论、还没做的",
    document_id: "结果所在的文件。项目文件的编号",
    session_id: "哪一次对话做成的",
    actor_id: "谁让它做的。同事的编号",
  },
};

/** 由服务填的列在字典里的说法。登记表里标了 managed 的列都用它。 */
const MANAGED_NOTES: Readonly<Record<string, string>> = {
  created_at: "创建时间。服务填",
  updated_at: "最后修改的时间。服务填",
  created_by: "创建人。服务填",
  updated_by: "最后修改人。服务填",
  completed_at: "完成的时间。服务填",
  feedback_updated_at: "反馈最后修改的时间。服务填",
  feedback_updated_by: "反馈最后修改的人。服务填",
  uploaded_by: "上传人。服务填",
  distributed_by: "分发人。服务填",
};

/** 列表里默认带的列。编号和修改时间另外自动带上。 */
const SUMMARY: Readonly<Partial<Record<FaResourceName, readonly string[]>>> = {
  deals: ["room_id", "short_name", "status", "track", "funding_round", "deal_owner"],
  deal_progress: ["deal_id", "phase", "started", "started_at", "ended", "ended_at", "not_applicable", "planned_date", "redo_at"],
  deal_tracklog: ["deal_id", "firm_id", "contact_id", "follow_status", "priority", "disposition", "next_action", "next_due_at", "last_contact_at"],
  deal_call_reports: ["deal_id", "meeting_date", "competing_fa", "expected_funding_amount", "expected_valuation_amount", "score_industry", "score_team", "score_competitiveness", "score_financials", "score_valuation"],
  deal_closings: ["deal_id", "firm_id", "investor_type", "investment_amount", "chargeable_amount", "fee_rate", "fa_fee"],
  deal_todos: ["deal_id", "title", "deadline", "completed", "completed_at", "assignees"],
  calendar_events: ["deal_id", "firm_id", "contact_id", "meeting_type", "meeting_name", "start_time", "end_time", "location_type"],
  deal_documents: ["deal_id", "doc_type", "file_name"],
  watermark_logs: ["document_id", "watermark_text", "recipient_type", "firm_id", "contact_id"],
  deal_roadshow_summaries: ["deal_id", "week_start", "summary"],
  investment_firms: ["org_name", "org_english_name", "fund_type", "investment_stages", "preferred_tracks", "room_id"],
  investor_contacts: ["name", "firm_id", "title", "investment_stages", "preferred_tracks", "room_id"],
  investment_events: ["short_name", "company_full_name", "primary_track", "secondary_track"],
  investment_event_rounds: ["event_id", "funding_date", "funding_round", "investor_firms", "funding_amount", "valuation"],
  custom_options: ["category", "label", "sort_order"],
  track_categories: ["name", "parent_id", "sort_order"],
  profiles: ["chinese_name", "english_name", "title"],
  deal_state_changes: ["deal_id", "from_status", "to_status", "reason", "actor_id"],
  activity_log: ["source", "resource", "record_id", "action", "deal_id"],
  deal_insights: ["deal_id", "kind", "title", "body"],
};

/** 值是选项的列：列名到选项表的分类。值是写死的几种时直接列出。 */
type OptionSource = { readonly category: string } | { readonly values: readonly string[] };
const OPTION_COLUMNS: Readonly<Partial<Record<FaResourceName, Readonly<Record<string, OptionSource>>>>> = {
  deals: {
    status: { category: "deal_status" },
    funding_round: { category: "funding_round" },
    rejection_reason: { category: "pass_reason" },
    lose_reason: { category: "lose_reason" },
    priority: { values: ["高", "中", "低"] },
    external_source_type: { values: ["投资人", "创始人", "其他"] },
    track: { category: "__tracks__" },
  },
  deal_progress: { phase: { category: "work_item" } },
  deal_tracklog: {
    follow_status: { category: "follow_status" },
    priority: { values: ["高", "中", "低"] },
    disposition: { values: ["strong_interest", "interest", "watch", "pass"] },
  },
  deal_call_reports: { competing_fa: { category: "competing_fa" } },
  deal_closings: { investor_type: { category: "investor_type" } },
  calendar_events: { meeting_type: { category: "meeting_type" }, location_type: { category: "location_type" } },
  deal_documents: { doc_type: { category: "doc_type" } },
  watermark_logs: { recipient_type: { category: "recipient_type" } },
  investment_firms: {
    fund_type: { category: "fund_type" },
    investment_stages: { category: "investment_stage" },
    preferred_tracks: { category: "__tracks__" },
  },
  investor_contacts: {
    investment_stages: { category: "investment_stage" },
    preferred_tracks: { category: "__tracks__" },
  },
  investment_event_rounds: { funding_round: { category: "funding_round" } },
  investment_events: { primary_track: { category: "__tracks__" }, secondary_track: { category: "__tracks__" } },
};

/** 值是同事编号的列。字段说明里附一份同事名单。 */
const PERSON_COLUMNS: Readonly<Partial<Record<FaResourceName, readonly string[]>>> = {
  deals: ["deal_owner", "internal_source", "team_members"],
  deal_call_reports: ["internal_attendees"],
  deal_todos: ["assignees"],
  calendar_events: ["attendees"],
};

/** 外键：这一类记录里哪些列指向别的记录。 */
const REFERENCES: Readonly<Partial<Record<FaResourceName, Readonly<Record<string, FaResourceName | "__room__">>>>> = {
  deals: { room_id: "__room__" },
  deal_progress: { deal_id: "deals" },
  deal_tracklog: { deal_id: "deals", firm_id: "investment_firms", contact_id: "investor_contacts" },
  deal_call_reports: { deal_id: "deals" },
  deal_closings: { deal_id: "deals", firm_id: "investment_firms" },
  deal_todos: { deal_id: "deals" },
  calendar_events: { deal_id: "deals", firm_id: "investment_firms", contact_id: "investor_contacts" },
  deal_documents: { deal_id: "deals" },
  watermark_logs: { document_id: "deal_documents", firm_id: "investment_firms", contact_id: "investor_contacts" },
  deal_roadshow_summaries: { deal_id: "deals" },
  investor_contacts: { firm_id: "investment_firms" },
  investment_events: { deal_id: "deals" },
  investment_event_rounds: { event_id: "investment_events" },
  track_categories: { parent_id: "track_categories" },
  deal_state_changes: { deal_id: "deals" },
  activity_log: { deal_id: "deals" },
  deal_insights: { deal_id: "deals", document_id: "deal_documents" },
};

/**
 * 界面上的 11 个勾。每一样三样：工具里用的短键、表里的列名前缀（日期列是它后面加 _at）、界面上的叫法。
 * 前六个是发出去的文件，勾上会让跟进状态从待推荐变成已推荐。
 */
export const FA_DISCLOSURE_ITEMS: ReadonlyArray<readonly [shortKey: string, column: string, label: string]> = [
  ["teaser", "teaser_sent", "匿名概要"],
  ["nda", "nda_sent", "保密协议"],
  ["bp", "bp_sent", "BP"],
  ["dp", "dp_sent", "数据包"],
  ["fm", "fm_sent", "财务模型"],
  ["dd", "dd_materials_sent", "尽调资料"],
  ["ts_issued", "ts_issued", "机构发出 TS"],
  ["ts_signed", "ts_signed", "TS 完成签署"],
  ["spa_issued", "spa_sha_issued", "机构发出 SPA/SHA"],
  ["spa_signed", "spa_sha_signed", "SPA/SHA 完成签署"],
  ["payment", "payment_sent", "打款"],
];
export const FA_FILE_DISCLOSURES: ReadonlySet<string> = new Set(FA_DISCLOSURE_ITEMS.slice(0, 6).map(([, column]) => column));

/** 投资人对项目的态度。说法照界面。 */
export const FA_DISPOSITIONS: ReadonlyArray<readonly [value: string, label: string]> = [
  ["strong_interest", "强兴趣"],
  ["interest", "有兴趣"],
  ["watch", "观察"],
  ["pass", "拒绝"],
];

/** 全部工作项的名字，按先后。签约前三项来自常量，后面的从选项表里读；这里给一份默认的。 */
export const FA_WORK_ITEM_NAMES: readonly string[] = [...FA_PRE_SIGNING_ITEMS, ...FA_WORK_ITEMS];

export function kindLabel(kind: FaColumnKind): string {
  const labels: Record<FaColumnKind, string> = {
    text: "文字",
    boolean: "真假",
    integer: "整数",
    number: "数字",
    timestamp: "时间",
    date: "日期",
    strings: "文字数组",
    json: "JSON",
  };
  return labels[kind];
}

/** 一列的含义。登记表里由服务填的列（创建时间这些）用共用的说法；没写含义的返回空文字，测试会拦下。 */
export function noteOf(resource: FaResource, name: string): string {
  return NOTES[resource.name][name] ?? MANAGED_NOTES[name] ?? "";
}

/** 列表里默认带的列。没有登记的就是全部列。 */
export function summaryFieldsOf(resource: FaResource): readonly string[] | null {
  const listed = SUMMARY[resource.name];
  if (!listed) return null;
  const hasUpdatedAt = resource.columns.some((column) => column.name === "updated_at");
  return ["id", ...listed, ...(hasUpdatedAt ? ["updated_at"] : [])];
}

export function optionSourceOf(resource: FaResource, name: string): OptionSource | null {
  return OPTION_COLUMNS[resource.name]?.[name] ?? null;
}

export function personColumnsOf(resource: FaResource): readonly string[] {
  return PERSON_COLUMNS[resource.name] ?? [];
}

/** 外键关系里的一行：哪一列指向哪一类记录。target 是 "__room__" 时指向项目的房间。 */
export interface FaReference {
  readonly column: string;
  readonly target: FaResourceName | "__room__";
}

export function referencesOf(resource: FaResource): readonly FaReference[] {
  return Object.entries(REFERENCES[resource.name] ?? {}).map(([column, target]) => ({ column, target }));
}

export function aboutOf(name: FaResourceName): string {
  return ABOUT[name];
}
