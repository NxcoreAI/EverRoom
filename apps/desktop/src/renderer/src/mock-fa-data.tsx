/**
 * 验证页用的假数据接口：内容区的资源放在内存里，和网关接口同形。
 * 数据照原型 demo 的虚构项目；写入只改内存，刷新就还原。只在浏览器验证页里用，不进真实应用。
 */
import type {
  FaActivityEntry,
  FaActor,
  FaCalendarEvent,
  FaCustomOption,
  FaDataApi,
  FaDeal,
  FaDealCallReport,
  FaDealClosing,
  FaDealDocument,
  FaDealInsight,
  FaDealProgress,
  FaDealRoadshowSummary,
  FaDealStateChange,
  FaDealTodo,
  FaDealTracklog,
  FaFields,
  FaInvestmentFirm,
  FaInvestorContact,
  FaInvestmentEvent,
  FaInvestmentEventRound,
  FaListQuery,
  FaPage,
  FaProfile,
  FaResourceName,
  FaRow,
  FaTrackCategory,
  FaWatermarkLog,
} from '../../shared/fa-data'
import { faDataFailureMessage } from '../../shared/fa-data'

const DAY = 86_400_000
const midnight = new Date()
midnight.setHours(0, 0, 0, 0)
/** 今天 daysAgo 天前的 hour 点。用本地时间算，和界面上看到的钟点一致。 */
export const at = (daysAgo: number, hour = 9, minute = 0): string =>
  new Date(midnight.getTime() - daysAgo * DAY + hour * 3_600_000 + minute * 60_000).toISOString()
export const day = (daysAgo: number): string => {
  const date = new Date(midnight.getTime() - daysAgo * DAY)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
const uid = (prefix: string, n: number): string => `${prefix}-${String(n)}`

const NOW = at(0, 9)

const profiles: FaProfile[] = [
  { id: 'p-lizp', user_id: 'p-lizp', chinese_name: '李展萍', english_name: 'Zhanping Li', title: '副总裁', joined_at: '2023-04-10', in_directory: true, created_at: at(400), updated_at: at(400) },
  { id: 'p-zhoul', user_id: 'p-zhoul', chinese_name: '周岚', english_name: 'Lan Zhou', title: '副总裁', joined_at: '2022-11-01', in_directory: true, created_at: at(400), updated_at: at(400) },
  { id: 'p-chenx', user_id: 'p-chenx', chinese_name: '陈曦', english_name: 'Xi Chen', title: '经理', joined_at: '2025-03-17', in_directory: true, created_at: at(400), updated_at: at(400) },
  { id: 'p-wuk', user_id: 'p-wuk', chinese_name: '吴恺', english_name: 'Kai Wu', title: '分析师', joined_at: '2026-07-06', in_directory: true, created_at: at(400), updated_at: at(400) },
  { id: 'p-qianf', user_id: 'p-qianf', chinese_name: '钱锋', english_name: 'Feng Qian', title: '分析师', joined_at: '2021-06-01', in_directory: false, created_at: at(400), updated_at: at(400) },
]

const follow: readonly string[] = ['已交割', '三方尽调中', '持续跟进中', '已路演', '待路演', '已推荐', '待推荐', 'Hold', 'Pass']
const workItems = [
  '项目获取与登记', '初筛与创始人访谈', '评估与内部立项',
  '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理', '路演培训',
  '投资人预沟通', '正式路演', 'TS', '三方尽调', 'SPA/SHA', '投资人打款', 'PR', '交割收款',
]
const presets: Array<[string, readonly string[]]> = [
  ['deal_status', ['Leads', 'Pitch', '执行中', 'Follow', 'Hold', '已交割', 'Lose', 'Pass']],
  ['follow_status', follow],
  ['meeting_type', ['本机构约见公司', '投资人约见公司', '本机构约见投资人', '管理层访谈', '其他']],
  ['doc_type', ['pitch_deck', 'teaser', 'bp', 'other']],
  ['recipient_type', ['company', 'firm', 'other']],
  ['funding_round', ['种子轮', '天使轮', 'Pre-A轮', 'A轮', 'A+轮', 'B轮', 'C轮', 'D轮']],
  ['pass_reason', ['阶段不符', '赛道不看', '触到红线', '精力不够', '佣金条件谈不拢', '同类项目已饱和', '其他']],
  ['lose_reason', ['创始人选了别家', '估值谈不拢', '尽调以后投资人不投了', '业务或财务数据达不到投资人的要求', '赛道遇冷，市场时机不好', '交易结构谈不拢', '创始人中途不融了', '其他']],
  ['fund_type', ['人民币', '美元', '政府', 'CVC']],
  ['investment_stage', ['早期', '成长期', '中后期', '并购']],
  ['team_role', ['PO', 'PM', 'PA', 'Sponsor']],
  ['investor_type', ['新股东', '老股东']],
  ['competing_fa', ['柏屿合创']],
  ['location_type', ['线上', '线下']],
  ['work_item', workItems],
]
const customOptions: FaCustomOption[] = presets.flatMap(([category, labels], c) =>
  labels.map((label, index) => ({ id: `opt-${category}-${String(index)}`, category, label, sort_order: index, created_at: at(400) })))

const trackCategories: FaTrackCategory[] = ['企业服务', '先进制造', '新能源', '消费', '医疗健康', '新材料'].map((name, index) =>
  ({ id: uid('track', index), name, parent_id: null, sort_order: index, created_at: at(400) }))

const dealBase: Omit<FaDeal, 'id' | 'room_id' | 'short_name' | 'status'> = {
  project_code: null, company_full_name: null, track: [], funding_round: null, funding_amount: null,
  highlights: null, founder: null, founder_contact: null, created_by: 'p-lizp', created_at: at(60), updated_at: at(3),
  deal_owner: 'p-lizp', internal_source: null, external_source_type: '其他', external_source_contact_id: null,
  external_source_text: '', team_members: [], logo_url: '', fa_signing_date: null, fa_expiry_date: null,
  is_exclusive: null, fa_fee_rate: '', estimated_funding_min: null, estimated_funding_max: null,
  company_address: '', team_member_roles: {}, founder_team_background: '', funding_history: '',
  business_details: '', launch_date: null, priority: '中', tracklog_sort_config: null, lose_reason: '',
  investment_logic: null, rejection_reason: null, updated_by: 'p-lizp', board_rank: null,
}
const deal = (id: string, roomId: string, title: string, status: string, extra: Partial<FaDeal> = {}): FaDeal =>
  ({ ...dealBase, id, room_id: roomId, short_name: title, status, ...extra })

const deals: FaDeal[] = [
  deal('deal-xingxi', 'proj-xingxi', '星析科技', '执行中', {
    project_code: 'FA-2026-101', company_full_name: '星析智能科技有限公司', track: ['企业服务', '产业 AI'],
    funding_round: 'B轮', funding_amount: '2 亿', highlights: '给工厂做视觉质检，付费客户 87 家', founder: '程叙',
    fa_signing_date: day(52), launch_date: day(52), fa_expiry_date: day(-310), is_exclusive: true, fa_fee_rate: '2%',
    estimated_funding_min: 150_000_000, estimated_funding_max: 200_000_000, company_address: '上海市徐汇区云锦路 188 号',
    team_members: ['p-lizp', 'p-chenx'], team_member_roles: { 'p-lizp': '负责人', 'p-chenx': '团队成员' },
    founder_team_background: '创始人做过 8 年产线自动化，团队 60 人，研发占一半。',
    funding_history: '2024-06 青楝资本领投 A 轮 8,000 万。',
    investment_logic: '质检是产线上少数愿意按产线付费的环节，续费率验证了这一点。',
  }),
  deal('deal-chengshi', 'proj-chengshi', '澄石储能', '执行中', {
    project_code: 'FA-2026-102', company_full_name: '澄石储能技术有限公司', track: ['新能源'], funding_round: 'A+轮',
    funding_amount: '1 亿', highlights: '工商业储能系统，自持运营', founder: '顾岩', fa_fee_rate: '2.5%', is_exclusive: true,
    fa_signing_date: day(40), launch_date: day(40),
  }),
  deal('deal-jianshan', 'proj-jianshan', '见山智造', '执行中', {
    project_code: 'FA-2026-103', company_full_name: '见山智能装备有限公司', track: ['先进制造'], funding_round: 'B轮',
    funding_amount: '1.2 亿', highlights: '协作机器人，主攻 3C 装配', founder: '江砚', deal_owner: 'p-zhoul',
    team_members: ['p-zhoul', 'p-lizp'], team_member_roles: { 'p-zhoul': '负责人', 'p-lizp': '团队成员' },
    fa_fee_rate: '2%', is_exclusive: true, fa_signing_date: day(90), launch_date: day(90),
  }),
  deal('deal-tuoxing', 'proj-tuoxing', '拓行低空', '执行中', {
    project_code: 'FA-2026-104', track: ['先进制造', '低空'], funding_round: 'A轮', funding_amount: '8,000 万',
    highlights: '无人机自动巡检电力线路', founder: '罗行', fa_fee_rate: '3%', is_exclusive: true, launch_date: day(20), fa_signing_date: day(20),
  }),
  deal('deal-yaotu', 'proj-yaotu', '曜途科技', 'Pitch', {
    project_code: 'FA-2026-105', track: ['企业服务'], funding_round: 'A轮', funding_amount: '5,000 万',
    highlights: '面向中型企业的费用管理软件', founder: '江如', fa_fee_rate: '3%', is_exclusive: false,
  }),
  deal('deal-qingwu', 'proj-qingwu', '青芜农业', 'Leads', {
    track: ['消费', '农业'], funding_round: '天使轮', funding_amount: '2,000 万', highlights: '面向家庭农场的种植决策工具',
    founder: '方远', fa_fee_rate: '5%', is_exclusive: false,
  }),
  deal('deal-hengwei', 'proj-hengwei', '衡微传感', 'Pitch', {
    track: ['先进制造', '半导体'], funding_round: 'A轮', funding_amount: '5,000 万', highlights: '车规级 MEMS 压力传感器',
    founder: '王铭', fa_fee_rate: '3%', is_exclusive: false,
  }),
  deal('deal-yunfan', 'proj-yunfan', '沄帆生物', 'Leads', {
    track: ['医疗健康', '合成生物'], funding_round: 'Pre-A轮', funding_amount: '3,000 万', highlights: '用酵母菌株生产稀少糖',
    founder: '柳汀', fa_fee_rate: '3%', is_exclusive: false,
  }),
  deal('deal-chongling', 'proj-chongling', '崇岭导航', 'Follow', {
    track: ['先进制造', '高精定位'], funding_round: 'A轮', funding_amount: '6,000 万', highlights: '不依赖卫星的高精度定位模块',
    founder: '闻叙', fa_fee_rate: '3%', is_exclusive: true, fa_signing_date: day(80), launch_date: day(80),
  }),
  deal('deal-luming', 'proj-luming', '鹿鸣出行', 'Hold', {
    track: ['消费', '出行'], funding_round: 'B轮', funding_amount: '1.2 亿', highlights: '网约车队的调度和结算系统',
    founder: '章回', fa_fee_rate: '2%', is_exclusive: true, fa_signing_date: day(60), launch_date: day(60),
  }),
  deal('deal-nanwan', 'proj-nanwan', '南湾智联', '已交割', {
    track: ['先进制造', '工业网关'], funding_round: '老股转让', funding_amount: '4,000 万', highlights: '工业设备的联网网关',
    founder: '邵棠', fa_fee_rate: '3%', is_exclusive: true, fa_signing_date: day(160), launch_date: day(160),
  }),
  deal('deal-sanjing', 'proj-sanjing', '三径新材料', 'Lose', {
    track: ['新材料'], funding_round: 'A轮', funding_amount: '8,000 万', highlights: '可堆肥的包装材料', founder: '樊川',
    fa_fee_rate: '3%', is_exclusive: false, lose_reason: '其他：没有找到领投', fa_signing_date: day(170), launch_date: day(170),
  }),
  deal('deal-shixing', 'proj-shixing', '拾星教育', 'Pass', {
    track: ['消费', '教育'], funding_round: 'A轮', funding_amount: '5,000 万', highlights: '少儿编程的小班课', founder: '黎昭',
    rejection_reason: '赛道不看', is_exclusive: false,
  }),
]

interface Span { state: 'd' | 'g' | 'n' | 'r' | 't'; start?: number; end?: number; plan?: number }
const progressRow = (dealId: string, phase: string, span: Span, reason?: string): FaDealProgress => ({
  id: `prog-${dealId}-${phase}`, deal_id: dealId, phase,
  started: span.state === 'd' || span.state === 'g' || span.state === 'r', started_at: span.state === 't' || span.state === 'n' ? null : (span.start === undefined ? day(30) : day(span.start)),
  ended: span.state === 'd', ended_at: span.state === 'd' ? (span.end === undefined ? day(20) : day(span.end)) : null,
  not_applicable: span.state === 'n', created_by: 'p-lizp', created_at: at(60), updated_at: at(3), updated_by: 'p-lizp',
  planned_date: span.plan === undefined ? null : day(span.plan), redo_at: span.state === 'r' ? day(5) : null,
  redo_reason: span.state === 'r' ? (reason ?? '方向调整，重做一遍') : null,
  not_applicable_reason: span.state === 'n' ? (reason ?? null) : null,
})

// 星析：签约前的三项和签约后的九项做完，第十项在做、第十一项在做、第十二项排着。
const xingxiSpans: Record<string, Span> = {
  项目获取与登记: { state: 'd', start: 58, end: 58 }, 初筛与创始人访谈: { state: 'd', start: 56, end: 55 },
  评估与内部立项: { state: 'd', start: 55, end: 52 }, 正式启动: { state: 'd', start: 52, end: 52 },
  行业研究: { state: 'd', start: 52, end: 44 }, 管理层访谈: { state: 'd', start: 50, end: 46 },
  BP和Teaser: { state: 'd', start: 46, end: 40 }, 数据包: { state: 'd', start: 44, end: 38 },
  财务模型: { state: 'd', start: 42, end: 34 }, 投资人清单梳理: { state: 'd', start: 38, end: 30 },
  路演培训: { state: 'd', start: 32, end: 31 }, 投资人预沟通: { state: 'd', start: 30, end: 24 },
  正式路演: { state: 'd', start: 24, end: 22 }, TS: { state: 'd', start: 22, end: 20 },
  三方尽调: { state: 'g', start: 20, plan: -8 }, 'SPA/SHA': { state: 'g', start: 18, plan: 6 },
  投资人打款: { state: 't' }, PR: { state: 'n' }, 交割收款: { state: 't' },
}
const progress: FaDealProgress[] = [
  ...Object.entries(xingxiSpans).map(([phase, span]) => progressRow('deal-xingxi', phase, span, phase === 'PR' ? '双方约定不做宣传' : undefined)),
  ...['项目获取与登记', '初筛与创始人访谈', '评估与内部立项'].map((phase) => progressRow('deal-chengshi', phase, { state: 'd', start: 44, end: 40 })),
  ...['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理']
    .map((phase) => progressRow('deal-jianshan', phase, { state: 'd', start: 100, end: 40 })),
  progressRow('deal-jianshan', '路演培训', { state: 'd', start: 30, end: 28 }),
  progressRow('deal-jianshan', '投资人预沟通', { state: 'd', start: 28, end: 22 }),
  progressRow('deal-jianshan', '正式路演', { state: 'g', start: 18, plan: 2 }),
  progressRow('deal-tuoxing', '项目获取与登记', { state: 'd', start: 25, end: 25 }),
  progressRow('deal-tuoxing', '初筛与创始人访谈', { state: 'd', start: 24, end: 22 }),
  progressRow('deal-tuoxing', '评估与内部立项', { state: 'd', start: 21, end: 18 }),
  progressRow('deal-tuoxing', '正式启动', { state: 'd', start: 18, end: 18 }),
  progressRow('deal-tuoxing', '行业研究', { state: 'g', start: 15, plan: 3 }),
  progressRow('deal-yaotu', '项目获取与登记', { state: 'd', start: 30, end: 30 }),
  progressRow('deal-yaotu', '初筛与创始人访谈', { state: 'g', start: 24, plan: 2 }),
  progressRow('deal-hengwei', '项目获取与登记', { state: 'd', start: 10, end: 10 }),
  progressRow('deal-hengwei', '初筛与创始人访谈', { state: 'd', start: 8, end: 5 }),
  progressRow('deal-hengwei', '评估与内部立项', { state: 'g', start: 4, plan: 0 }),
  progressRow('deal-qingwu', '项目获取与登记', { state: 'g', start: 12 }),
  progressRow('deal-yunfan', '项目获取与登记', { state: 'g', start: 2 }),
  ...['项目获取与登记', '初筛与创始人访谈', '评估与内部立项', '正式启动', '行业研究', '管理层访谈', 'BP和Teaser', '数据包', '财务模型', '投资人清单梳理', '路演培训', '投资人预沟通', '正式路演']
    .map((phase) => progressRow('deal-chongling', phase, { state: 'd', start: 85, end: 20 })),
  progressRow('deal-luming', '行业研究', { state: 'g', start: 30, plan: -20 }),
  progressRow('deal-nanwan', '复盘', { state: 't' }),
  progressRow('deal-sanjing', '正式路演', { state: 'g', start: 110, plan: -70 }),
]

const firms: FaInvestmentFirm[] = [
  ['firm-lanfeng', '澜峰资本', ['人民币'], ['成长期'], ['企业服务']],
  ['firm-qingkui', '青楝资本', ['人民币'], ['成长期'], ['企业服务', '新能源']],
  ['firm-fengrui', '峰瑞远帆', ['人民币', '美元'], ['早期', '成长期'], ['企业服务', '先进制造']],
  ['firm-hengyao', '恒曜资本', ['人民币'], ['早期'], ['先进制造']],
  ['firm-qilin', '启林创投', ['人民币'], ['早期'], ['先进制造', '消费']],
  ['firm-hengyue', '衡岳资本', ['人民币'], ['中后期'], ['新能源', '消费']],
  ['firm-yifeng', '屹峰投资', ['人民币'], ['成长期'], ['医疗健康']],
  ['firm-zhenge', '真格基金', ['人民币'], ['早期'], ['人工智能', '具身智能']],
  ['firm-hongshan', '红杉中国', ['人民币', '美元'], ['早期', '成长期'], ['人工智能', '具身智能']],
  ['firm-yuanhe', '元禾璞华', ['人民币'], ['成长期'], ['人工智能']],
  ['firm-lanchi', '蓝驰创投', ['人民币'], ['早期'], ['具身智能']],
  ['firm-mingshi', '明势资本', ['人民币'], ['早期'], ['人工智能']],
  ['firm-wufu', '沃赋创投', ['人民币'], ['成长期'], ['具身智能']],
  ['firm-xinlian', '芯联资本', ['人民币'], ['成长期'], ['半导体']],
  ['firm-hongtai', '洪泰基金', ['人民币'], ['成长期'], ['人工智能']],
].map(([id, name, fundType, stages, tracks], index) => ({
  id: id as string, room_id: null, org_name: name as string, org_english_name: '', preferred_tracks: tracks as string[],
  org_description: '', ic_mechanism: '', fund_type: fundType as string[], investment_stages: stages as string[],
  latest_meeting_notes: '', created_by: 'p-lizp', created_at: at(400 - index * 10), updated_at: at(30), updated_by: 'p-lizp',
}))

// 澜峰资本、峰瑞远帆可以带上机构页（名单里 inst-* 那两间）。默认不带：线上库导进来的机构每家都有房间，但假数据和别的走查都按“没有”写的。
const FIRM_ROOMS: Readonly<Record<string, string>> = { 'firm-lanfeng': 'inst-lanfeng', 'firm-fengrui': 'inst-fengrui' }

const contacts: FaInvestorContact[] = [
  ['contacts-wang', 'firm-lanfeng', '王珉', '合伙人'],
  ['contacts-gu', 'firm-qingkui', '顾言', '合伙人'],
  ['contacts-chen', 'firm-fengrui', '陈砚秋', '合伙人'],
  ['contacts-zhou', 'firm-hengyao', '周叙', '投资总监'],
  ['contacts-lin', 'firm-qilin', '林一舟', '投资总监'],
  ['contacts-han', 'firm-hengyue', '韩沁', '合伙人'],
  ['contacts-sun', 'firm-yifeng', '孙牧', '投资经理'],
  ['contacts-zmy', 'firm-zhenge', '张明远', '投资总监'],
  ['contacts-lhr', 'firm-hongshan', '林浩然', '副总裁'],
  ['contacts-yxb', 'firm-yuanhe', '吴竹松', '副总裁'],
  ['contacts-hwb', 'firm-lanchi', '何文博', '合伙人'],
].map(([id, firmId, name, title]) => ({
  id: id as string, room_id: null, firm_id: firmId as string, name: name as string, english_name: '', preferred_tracks: [],
  investment_stages: [], email: '', wechat: '', phone: '', title: title as string, past_investments: '',
  latest_meeting_notes: '', education_background: '', work_experience: '', investment_preference: '',
  created_by: 'p-lizp', created_at: at(300), updated_at: at(30), updated_by: 'p-lizp',
}))

/** 投资事件库：市场上别的公司融了哪一轮。十家都是虚构的，机构和投资人用上面七家、七位。新的排在前面。 */
const investmentEvents: FaInvestmentEvent[] = [
  ['ie-yanshan', '砚山数据', '砚山数据科技（杭州）有限公司', '企业服务', 'SaaS', '面向零售连锁的门店经营分析平台，付费门店 1.2 万家。'],
  ['ie-muye', '木野食研', '木野食研（上海）食品有限公司', '消费', '食品饮料', '主打低糖烘焙，直营加加盟共 86 家门店。'],
  ['ie-jingheng', '精衡传感', '精衡传感技术（苏州）有限公司', '先进制造', '半导体', '车规级压力传感器，已进两家整车厂的一级供应商名单。'],
  ['ie-lanwan', '岚湾咖啡', '岚湾咖啡（深圳）有限公司', '消费', '连锁', '社区店模型，单店月均营收 18 万。'],
  ['ie-lanshi', '澜石能源', '澜石能源科技有限公司', '新能源', '储能', '工商业储能一体化柜，自有产线年产能 2GWh。'],
  ['ie-qingyu', '青屿医疗', '青屿医疗器械（宁波）有限公司', '医疗健康', '器械', '一次性内窥镜耗材，已拿二类证。'],
  ['ie-weixi', '未晞智能', '未晞智能科技（北京）有限公司', '产业 AI', '视觉', '工业表面缺陷检测，按产线收费。'],
  ['ie-beiqiao', '北桥工业软件', '北桥工业软件有限公司', '先进制造', '工业软件', '面向汽车零部件厂的排产和质量管理软件。'],
  ['ie-chengchuan', '澄川调味', '澄川调味食品有限公司', '消费', '食品饮料', '复合调味料，给连锁餐饮做定制供应。'],
  ['ie-jushi', '矩石机器人', '矩石机器人（上海）有限公司', '先进制造', '机器人', '仓储分拣机器人，单仓已跑通 120 台协同。'],
].map(([id, name, full, t1, t2, desc], index) => ({
  id: id as string, deal_id: null, short_name: name as string, company_full_name: full as string,
  primary_track: t1 as string, secondary_track: t2 as string, description: desc as string,
  created_by: 'p-lizp', created_at: at(30 + index), updated_at: at(5), updated_by: 'p-lizp',
}))

type Who = [id: string, name: string]
const round = (n: number, event: string, date: string, name: string, firms: Who[], people: Who[], amount: string, value: string, fa: string[]): FaInvestmentEventRound => ({
  id: `ie-round-${String(n)}`, event_id: event, funding_date: date, funding_round: name,
  investor_firms: firms.map(([id, firm]) => ({ id, name: firm })), investor_contacts: people.map(([id, person]) => ({ id, name: person })),
  firm_ids: firms.map(([id]) => id), contact_ids: people.map(([id]) => id),
  funding_amount: amount, valuation: value, fa_info: fa,
  created_by: 'p-lizp', created_at: at(n), updated_at: at(n), updated_by: 'p-lizp',
})
const eventRounds: FaInvestmentEventRound[] = [
  round(1, 'ie-yanshan', '2026-09', 'B轮', [['firm-lanfeng', '澜峰资本']], [['contacts-wang', '王珉']], '1.2 亿人民币', '10 亿人民币', ['本机构']),
  round(2, 'ie-yanshan', '2025-03', 'A+', [['firm-qingkui', '青楝资本']], [['contacts-gu', '顾言']], '6,000 万人民币', '4.5 亿人民币', ['无FA']),
  round(3, 'ie-yanshan', '2024-02', 'A轮', [['firm-fengrui', '峰瑞远帆']], [['contacts-chen', '陈砚秋']], '3,000 万人民币', '1.8 亿人民币', []),
  round(4, 'ie-muye', '2026-11', 'Pre-A', [['firm-hengyao', '恒曜资本']], [['contacts-zhou', '周叙']], '3,000 万人民币', '1.6 亿人民币', ['本机构']),
  round(5, 'ie-muye', '2026-06', '天使轮', [['firm-qilin', '启林创投']], [['contacts-lin', '林一舟']], '1,500 万人民币', '8,000 万人民币', ['无FA']),
  round(6, 'ie-jingheng', '2025-10', 'A轮', [['firm-hengyue', '衡岳资本']], [['contacts-han', '韩沁']], '8,000 万人民币', '5 亿人民币', ['柏屿合创']),
  round(7, 'ie-lanwan', '2026-04', 'A轮', [['firm-qilin', '启林创投'], ['firm-hengyao', '恒曜资本']], [['contacts-lin', '林一舟'], ['contacts-zhou', '周叙']], '5,000 万人民币', '3 亿人民币', ['无FA']),
  round(8, 'ie-lanwan', '2025-01', '天使轮', [['firm-qilin', '启林创投']], [['contacts-lin', '林一舟']], '1,000 万人民币', '', []),
  round(9, 'ie-lanshi', '2026-10', 'B轮', [['firm-hengyue', '衡岳资本'], ['firm-yifeng', '屹峰投资']], [['contacts-han', '韩沁'], ['contacts-sun', '孙牧']], '2 亿人民币', '15 亿人民币', ['本机构']),
  round(10, 'ie-lanshi', '2025-06', 'A轮', [['firm-yifeng', '屹峰投资']], [['contacts-sun', '孙牧']], '7,000 万人民币', '6 亿人民币', ['无FA']),
  round(11, 'ie-qingyu', '2026-02', 'Pre-A', [['firm-lanfeng', '澜峰资本']], [['contacts-wang', '王珉']], '4,000 万人民币', '2.2 亿人民币', ['无FA']),
  round(12, 'ie-weixi', '2026-08', 'A轮', [['firm-fengrui', '峰瑞远帆'], ['firm-lanfeng', '澜峰资本']], [['contacts-chen', '陈砚秋'], ['contacts-wang', '王珉']], '9,000 万人民币', '6 亿人民币', ['本机构']),
  round(13, 'ie-weixi', '2024-12', 'Pre-A', [['firm-qingkui', '青楝资本']], [['contacts-gu', '顾言']], '3,000 万人民币', '1.5 亿人民币', []),
  round(14, 'ie-weixi', '2024-03', '天使轮', [['firm-qilin', '启林创投']], [['contacts-lin', '林一舟']], '800 万人民币', '4,000 万人民币', ['无FA']),
  round(15, 'ie-beiqiao', '2025-12', 'A轮', [['firm-qingkui', '青楝资本']], [['contacts-gu', '顾言']], '5,000 万人民币', '3.5 亿人民币', ['柏屿合创']),
  round(16, 'ie-chengchuan', '2026-05', '战略融资', [['firm-hengyao', '恒曜资本']], [['contacts-zhou', '周叙']], '1 亿人民币', '12 亿人民币', ['无FA']),
  round(17, 'ie-chengchuan', '2025-04', 'A轮', [['firm-qilin', '启林创投']], [['contacts-lin', '林一舟']], '4,000 万人民币', '2.8 亿人民币', ['无FA']),
  round(18, 'ie-jushi', '2026-09', 'Pre-A', [['firm-fengrui', '峰瑞远帆']], [['contacts-chen', '陈砚秋']], '6,000 万人民币', '3.6 亿人民币', ['本机构']),
  round(19, 'ie-jushi', '2025-05', '天使轮', [['firm-hengyue', '衡岳资本']], [['contacts-han', '韩沁']], '1,200 万人民币', '8,000 万人民币', ['无FA']),
]

const tick = (value: boolean | null): boolean | null => value
const tracklog = (dealId: string, firmId: string, status: string, extra: Partial<FaDealTracklog> = {}): FaDealTracklog => ({
  id: `track-${dealId}-${firmId}`, deal_id: dealId, firm_id: firmId, contact_id: null, priority: null,
  follow_status: status, investor_feedback: null, feedback_updated_at: null, feedback_updated_by: null,
  teaser_sent: tick(null), teaser_sent_at: null, bp_sent: tick(null), bp_sent_at: null, dp_sent: tick(null), dp_sent_at: null,
  fm_sent: tick(null), fm_sent_at: null, dd_materials_sent: tick(null), dd_materials_sent_at: null,
  ts_sent: tick(null), ts_sent_at: null, spa_sha_sent: tick(null), spa_sha_sent_at: null,
  payment_sent: tick(null), payment_sent_at: null, ts_issued: tick(null), ts_issued_at: null, ts_signed: tick(null),
  ts_signed_at: null, spa_sha_issued: tick(null), spa_sha_issued_at: null, spa_sha_signed: tick(null), spa_sha_signed_at: null,
  nda_sent: tick(null), nda_sent_at: null, contact_ids: [], investor_feedbacks: [],
  created_by: 'p-lizp', created_at: at(40), updated_at: at(2), updated_by: 'p-lizp',
  disposition: 'interest', reasons: [], next_action: null, next_due_at: null, owed: null, reopen_condition: null,
  note: null, step: null, last_contact_at: null,
  ...extra,
})
const fb = (daysAgo: number, text: string): { date: string; text: string; created_by: string } => ({ date: day(daysAgo), text, created_by: 'p-lizp' })
const sent = (daysAgo: number): string => at(daysAgo, 11)

const tracklogs: FaDealTracklog[] = [
  tracklog('deal-xingxi', 'firm-lanfeng', '持续跟进中', {
    contact_id: 'contacts-wang', contact_ids: ['contacts-wang'], next_action: '发数据室清单', next_due_at: sent(-1), step: '二次会议', owed: '数据室清单 · 对方本周内要',
    teaser_sent: true, teaser_sent_at: sent(25), nda_sent: true, nda_sent_at: sent(17), bp_sent: true, bp_sent_at: sent(15),
    investor_feedbacks: [fb(2, '整体有兴趣，可以往下推；这周要数据室清单，12-02 上立项会。'), fb(7, '本期基金优先看企业服务；先看前五大客户的集中度和续约。')],
    investor_feedback: '251125：整体有兴趣，请往下推\n251120：本期基金优先看企业服务',
    last_contact_at: day(0), disposition: 'strong_interest',
  }),
  tracklog('deal-xingxi', 'firm-qingkui', '持续跟进中', {
    contact_id: 'contacts-gu', contact_ids: ['contacts-gu'], next_action: '收跟投意向函', step: '跟投沟通',
    bp_sent: true, bp_sent_at: sent(15), fm_sent: true, fm_sent_at: sent(13),
    investor_feedbacks: [fb(3, '老股东愿意跟投，初步按 5,000 万考虑；12-05 前出跟投意向函。')],
    last_contact_at: day(1), disposition: 'interest',
  }),
  tracklog('deal-xingxi', 'firm-fengrui', 'Hold', {
    contact_id: 'contacts-chen', contact_ids: ['contacts-chen'], next_action: '等 12 月新签名单（重启条件）', step: '初会',
    owed: '前五大客户续约合同', reopen_condition: '12 月底新签名单确认，且前五大客户续约落地',
    teaser_sent: true, teaser_sent_at: sent(23), nda_sent: true, nda_sent_at: sent(16), bp_sent: true, bp_sent_at: sent(15),
    investor_feedbacks: [fb(15, '等 12 月新签名单出来再聊，先把前五大客户的续约合同补给我。'), fb(70, '重点看 AI 在产业端的落地，要能扛住客户复购。')],
    last_contact_at: day(15), disposition: 'watch',
  }),
  tracklog('deal-xingxi', 'firm-hengyao', '待路演', {
    contact_id: 'contacts-zhou', contact_ids: ['contacts-zhou'], next_action: '今天 14:00 初会', step: '初会',
    teaser_sent: true, teaser_sent_at: sent(9), last_contact_at: null, disposition: 'interest',
  }),
  tracklog('deal-xingxi', 'firm-qilin', '已路演', {
    contact_id: 'contacts-lin', contact_ids: ['contacts-lin'], next_action: '补续约材料', step: '电话初筛',
    owed: '前五大客户续约补充材料', teaser_sent: true, teaser_sent_at: sent(8), nda_sent: true, nda_sent_at: sent(7),
    bp_sent: true, bp_sent_at: sent(6), investor_feedbacks: [fb(3, '项目方向可以，先补前五大客户的续约情况。')],
    last_contact_at: day(1), disposition: 'interest',
  }),
  tracklog('deal-xingxi', 'firm-hengyue', 'Pass', {
    contact_id: 'contacts-han', contact_ids: ['contacts-han'], next_action: '估值预期调整后可重启', step: '电话沟通',
    teaser_sent: true, teaser_sent_at: sent(23), bp_sent: true, bp_sent_at: sent(21), reasons: ['valuation_high'],
    investor_feedbacks: [fb(19, '估值偏高，预期调整以后可以再聊。')], last_contact_at: day(17), disposition: 'pass',
  }),
  // 这一行只有旧字段的反馈（线上库导过来的样子），条目是空的：页面上要从旧字段里读出两条。
  tracklog('deal-xingxi', 'firm-yifeng', 'Pass', {
    contact_id: 'contacts-sun', contact_ids: ['contacts-sun'], teaser_sent: true, teaser_sent_at: sent(7),
    investor_feedback: '251126：屹峰二号已经停止新投，这一轮不参与\n251120：明年再看', last_contact_at: day(3), disposition: 'pass',
  }),
  tracklog('deal-chengshi', 'firm-qingkui', '持续跟进中', {
    contact_id: 'contacts-gu', contact_ids: ['contacts-gu'], step: '条款清单', teaser_sent: true, teaser_sent_at: sent(70),
    nda_sent: true, nda_sent_at: sent(66), bp_sent: true, bp_sent_at: sent(64), dp_sent: true, dp_sent_at: sent(62),
    fm_sent: true, fm_sent_at: sent(60), ts_issued: true, ts_issued_at: sent(8),
    investor_feedbacks: [fb(8, '条款清单：投后 6 亿，回购条款要再谈。')], last_contact_at: day(8), disposition: 'interest',
  }),
  tracklog('deal-chengshi', 'firm-hengyue', '持续跟进中', {
    contact_id: 'contacts-han', contact_ids: ['contacts-han'], step: '条款清单', teaser_sent: true, teaser_sent_at: sent(70),
    nda_sent: true, nda_sent_at: sent(66), bp_sent: true, bp_sent_at: sent(64), ts_issued: true, ts_issued_at: sent(6),
    investor_feedbacks: [fb(6, '条款清单：投后 5.5 亿。')], last_contact_at: day(6), disposition: 'interest',
  }),
  tracklog('deal-jianshan', 'firm-qingkui', '三方尽调中', {
    contact_id: 'contacts-gu', contact_ids: ['contacts-gu'], step: '尽调', teaser_sent: true, teaser_sent_at: sent(90),
    nda_sent: true, nda_sent_at: sent(88), bp_sent: true, bp_sent_at: sent(84), dp_sent: true, dp_sent_at: sent(76),
    fm_sent: true, fm_sent_at: sent(74), dd_materials_sent: true, dd_materials_sent_at: sent(9), ts_signed: true, ts_signed_at: sent(40),
    investor_feedbacks: [fb(3, '尽调问题第 3 批 12 条，前两批已回。'), fb(42, '条款清单基本谈定。')], last_contact_at: day(3), disposition: 'strong_interest',
  }),
  tracklog('deal-jianshan', 'firm-qilin', '持续跟进中', {
    contact_id: 'contacts-lin', contact_ids: ['contacts-lin'], step: '等领投条款', teaser_sent: true, teaser_sent_at: sent(86),
    nda_sent: true, nda_sent_at: sent(84), bp_sent: true, bp_sent_at: sent(82),
    investor_feedbacks: [fb(5, '方向认可，等领投的条款出来再定。')], last_contact_at: day(5), disposition: 'interest',
  }),
  tracklog('deal-tuoxing', 'firm-fengrui', '已推荐', { teaser_sent: true, teaser_sent_at: sent(3), last_contact_at: day(3) }),
  tracklog('deal-tuoxing', 'firm-hengyao', '已推荐', { teaser_sent: true, teaser_sent_at: sent(4), last_contact_at: day(4) }),
  tracklog('deal-tuoxing', 'firm-qilin', '已推荐', { teaser_sent: true, teaser_sent_at: sent(4), last_contact_at: day(4) }),
  tracklog('deal-chongling', 'firm-fengrui', '持续跟进中', {
    contact_id: 'contacts-chen', contact_ids: ['contacts-chen'], step: '内部流程', next_action: '12-01 上投委会',
    teaser_sent: true, teaser_sent_at: sent(58), nda_sent: true, nda_sent_at: sent(56), bp_sent: true, bp_sent_at: sent(52),
    dp_sent: true, dp_sent_at: sent(48), fm_sent: true, fm_sent_at: sent(46),
    investor_feedbacks: [fb(9, '项目可以往下走，12 月 1 日上投委会。')], last_contact_at: day(9), disposition: 'interest',
  }),
  tracklog('deal-chongling', 'firm-hengyue', '持续跟进中', {
    contact_id: 'contacts-han', contact_ids: ['contacts-han'], step: '内部流程', next_action: '等投委会排期',
    teaser_sent: true, teaser_sent_at: sent(57), nda_sent: true, nda_sent_at: sent(55), bp_sent: true, bp_sent_at: sent(52),
    investor_feedbacks: [fb(13, '项目可以往下走，投委会排期确认后告诉你。')], last_contact_at: day(13), disposition: 'interest',
  }),
  tracklog('deal-nanwan', 'firm-hengyue', '已交割', {
    contact_id: 'contacts-han', contact_ids: ['contacts-han'], step: '老股受让', teaser_sent: true, teaser_sent_at: sent(130),
    spa_sha_signed: true, spa_sha_signed_at: sent(22), payment_sent: true, payment_sent_at: sent(7),
    investor_feedbacks: [fb(7, '交割完成，等工商变更。')], last_contact_at: day(7), disposition: 'strong_interest',
  }),
]

const todos: FaDealTodo[] = [
  ['todo-t1', 'deal-xingxi', '前五大客户续约合同收齐并转给陈砚秋', day(-3), true],
  ['todo-t3', 'deal-xingxi', '催星析 COO 交前五大客户续约合同', day(0), false],
  ['todo-t2', 'deal-xingxi', '12 月新签客户名单', day(-34), false],
  ['todo-t6', 'deal-jianshan', '尽调问题清单第 3 批回复（12 条）', day(1), false],
  ['todo-t5', 'deal-chengshi', '两份条款清单比较表交合伙人', day(2), false],
  ['todo-t10', 'deal-hengwei', '立项会材料', day(0), false],
].map(([id, dealId, title, deadline, done]) => ({
  id: id as string, deal_id: dealId as string, title: title as string, description: '', deadline: `${deadline as string}T18:00:00.000Z`,
  assignees: ['p-lizp'], created_by: 'p-lizp', calendar_event_id: null, created_at: at(10), updated_at: at(1),
  completed: done as boolean, completed_at: null, updated_by: 'p-lizp',
}))

const events: FaCalendarEvent[] = [
  {
    id: 'event-meet1', deal_id: 'deal-xingxi', is_custom: false, custom_meeting_name: null, meeting_type: '本机构约见投资人',
    meeting_name: '澜峰资本 · 续约材料过一遍', start_time: at(0, 10), end_time: at(0, 10, 45), location_type: '线上',
    location_address: null, attendees: ['p-lizp'], created_by: 'p-lizp', created_at: at(5), updated_at: at(5), firm_id: 'firm-lanfeng',
    contact_id: 'contacts-wang', notes: '', updated_by: 'p-lizp',
  },
  {
    id: 'event-meet2', deal_id: 'deal-xingxi', is_custom: false, custom_meeting_name: null, meeting_type: '投资人约见公司',
    meeting_name: '恒曜资本 · 初会', start_time: at(-1, 14), end_time: at(-1, 15), location_type: '线上',
    location_address: null, attendees: ['p-lizp'], created_by: 'p-lizp', created_at: at(4), updated_at: at(4), firm_id: 'firm-hengyao',
    contact_id: 'contacts-zhou', notes: '', updated_by: 'p-lizp',
  },
  {
    id: 'event-meet3', deal_id: 'deal-xingxi', is_custom: false, custom_meeting_name: null, meeting_type: '本机构约见投资人',
    meeting_name: '青楝资本 · 跟投沟通', start_time: at(-2, 11), end_time: at(-2, 11, 45), location_type: '线上',
    location_address: null, attendees: ['p-lizp'], created_by: 'p-lizp', created_at: at(6), updated_at: at(6), firm_id: 'firm-qingkui',
    contact_id: 'contacts-gu', notes: '老股东愿意跟投', updated_by: 'p-lizp',
  },
  {
    id: 'event-meet4', deal_id: 'deal-jianshan', is_custom: false, custom_meeting_name: null, meeting_type: '管理层访谈',
    meeting_name: '尽调问题第 4 批', start_time: at(-1, 9, 30), end_time: at(-1, 11), location_type: '线下',
    location_address: '见山智造 · 上海办公室', attendees: ['p-zhoul'], created_by: 'p-zhoul', created_at: at(8), updated_at: at(8),
    firm_id: 'firm-qingkui', contact_id: 'contacts-gu', notes: '', updated_by: 'p-zhoul',
  },
]

const documents: FaDealDocument[] = [
  { id: 'doc-bp', deal_id: 'deal-xingxi', doc_type: 'bp', file_name: '星析科技-BP v3.2.pdf', file_url: 'file-bp', local_file_id: 'file-bp', is_current: true, uploaded_by: 'p-lizp', created_at: at(23) },
  { id: 'doc-teaser', deal_id: 'deal-xingxi', doc_type: 'teaser', file_name: '星析科技-匿名概要.pdf', file_url: 'file-teaser', local_file_id: 'file-teaser', is_current: true, uploaded_by: 'p-lizp', created_at: at(25) },
  { id: 'doc-audit', deal_id: 'deal-xingxi', doc_type: 'other', file_name: '审计报告 2025 年度.pdf', file_url: 'file-audit', local_file_id: 'file-audit', is_current: true, uploaded_by: 'p-lizp', created_at: at(210) },
]

const watermarkLogs: FaWatermarkLog[] = [
  { id: 'wm-1', document_id: 'doc-teaser', watermark_text: '仅供澜峰资本参考', recipient_type: 'firm', firm_id: 'firm-lanfeng', contact_id: 'contacts-wang', distributed_by: 'p-lizp', created_at: at(25, 15) },
  { id: 'wm-2', document_id: 'doc-teaser', watermark_text: '仅供青楝资本参考', recipient_type: 'firm', firm_id: 'firm-qingkui', contact_id: 'contacts-gu', distributed_by: 'p-lizp', created_at: at(25, 15) },
]

const summaries: FaDealRoadshowSummary[] = [
  { id: 'sum-1', deal_id: 'deal-xingxi', week_start: day(10 - ((new Date().getDay() + 6) % 7)), summary: '见了澜峰、启林两家，澜峰进了二次会，下周要数据室清单。', created_by: 'p-lizp', created_at: at(4), updated_at: at(4), updated_by: 'p-lizp' },
  { id: 'sum-2', deal_id: 'deal-xingxi', week_start: day(17 - ((new Date().getDay() + 6) % 7)), summary: '发出匿名概要 6 份，峰瑞远帆、屹峰投资两家回了电话。', created_by: 'p-lizp', created_at: at(11), updated_at: at(11), updated_by: 'p-lizp' },
]

const callReports: FaDealCallReport[] = [
  {
    id: 'report-xingxi', deal_id: 'deal-xingxi', meeting_date: day(40), client_attendees: '程叙、许禾', internal_attendees: ['p-lizp', 'p-zhoul'],
    expected_funding_currency: 'CNY', expected_funding_amount: 200_000_000, expected_valuation_currency: 'CNY', expected_valuation_amount: 1_600_000_000,
    competing_fa: '没有', score_industry: 4, score_team: 5, score_competitiveness: 3, score_financials: 2, score_valuation: null,
    score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: true,
    meeting_notes: '创始人希望 2027Q1 关闭；老股东青楝资本愿意跟投。', team_background: '创始人做过 8 年产线自动化，团队 60 人，研发占一半。',
    business_details: '质检是产线上少数愿意按产线付费的环节，付费客户 87 家。', funding_history_expectation: '2024-06 A 轮 8,000 万，这一轮投前 16 亿。',
    other_notes: JSON.stringify({ verdict: 'invest', review_reasons: ['产线质检已到复购阶段，87 家付费客户', '团队做过 8 年产线自动化，研发占一半', '投前 16 亿，这一轮窗口够'], review_risks: '客户集中度偏高，前五大客户占收入一半以上。', review_decided_at: day(38) }),
    core_shareholders: [{ name: '青楝资本', stake: '12%', follow: true }], created_by: 'p-lizp', created_at: at(40), updated_at: at(20), updated_by: 'p-lizp',
  },
  {
    id: 'report-hengwei', deal_id: 'deal-hengwei', meeting_date: day(4), client_attendees: '王铭', internal_attendees: ['p-lizp'],
    expected_funding_currency: 'CNY', expected_funding_amount: 50_000_000, expected_valuation_currency: 'CNY', expected_valuation_amount: 350_000_000,
    competing_fa: '没有', score_industry: 4, score_team: 5, score_competitiveness: 3, score_financials: 2, score_valuation: null,
    score_industry_na: false, score_team_na: false, score_competitiveness_na: false, score_financials_na: false, score_valuation_na: true,
    meeting_notes: '', team_background: '创始团队来自一家传感器大厂，团队 28 人。',
    business_details: '车规认证拿到两家客户的定点，明年一季度供货。', funding_history_expectation: '没有外部融资，这一轮希望投前 3.5 亿。',
    other_notes: '', core_shareholders: [], created_by: 'p-lizp', created_at: at(4), updated_at: at(2), updated_by: 'p-lizp',
  },
]

const closings: FaDealClosing[] = [
  { id: 'close-1', deal_id: 'deal-nanwan', firm_id: 'firm-hengyue', investor_type: '老股东', investment_amount: 4000, chargeable_amount: 4000, fee_rate: 3, created_by: 'p-lizp', created_at: at(20), updated_at: at(20), updated_by: 'p-lizp', fa_fee: 120 },
]

const stateChanges: FaDealStateChange[] = [
  { id: 'sc-1', deal_id: 'deal-xingxi', from_status: 'Pitch', to_status: '执行中', reason: '签约', actor_id: 'p-lizp', created_at: at(52) },
  { id: 'sc-2', deal_id: 'deal-hengwei', from_status: 'Leads', to_status: 'Pitch', reason: '', actor_id: 'p-lizp', created_at: at(2) },
  { id: 'sc-3', deal_id: 'deal-chongling', from_status: '执行中', to_status: 'Follow', reason: '两家在走内部流程', actor_id: 'p-lizp', created_at: at(8) },
  { id: 'sc-4', deal_id: 'deal-luming', from_status: '执行中', to_status: 'Hold', reason: '创始人决定等 2027 Q1 再启动', actor_id: 'p-lizp', created_at: at(15) },
  { id: 'sc-5', deal_id: 'deal-nanwan', from_status: '执行中', to_status: '已交割', reason: '交割完成', actor_id: 'p-lizp', created_at: at(7) },
  { id: 'sc-6', deal_id: 'deal-sanjing', from_status: '执行中', to_status: 'Lose', reason: '其他：没有找到领投', actor_id: 'p-lizp', created_at: at(19) },
  { id: 'sc-7', deal_id: 'deal-shixing', from_status: 'Leads', to_status: 'Pass', reason: '赛道不看', actor_id: 'p-lizp', created_at: at(22) },
]

/** 助手在项目对话里做完的事：概览页只显示这些。会前简报也在这里，一场会一条。 */
const insights: FaDealInsight[] = [
  { id: 'ins-1', deal_id: 'deal-xingxi', kind: 'summary', title: '本周进展总结', body: '两家机构回了反馈，澜峰资本要补数据室清单；路演安排在周四。', document_id: null, session_id: 's-mock', actor_id: 'p-lizp', created_at: at(0, 9) },
  { id: 'ins-2', deal_id: 'deal-xingxi', kind: 'document', title: '起草了给澜峰资本的一页纸', body: '按最新拟融资额 2 亿重写了融资用途，等待你过目。', document_id: null, session_id: 's-mock', actor_id: 'p-lizp', created_at: at(1, 16) },
  { id: 'ins-3', deal_id: 'deal-xingxi', kind: 'meeting', title: '会前简报 · 澜峰资本 · 二次会议', body: '今天这一场接着聊数据包清单，续约口径和毛利率先不定数字。', document_id: null, session_id: 'fa-meeting-brief:meet-1', actor_id: 'p-lizp', created_at: at(0, 8) },
]

const activity: FaActivityEntry[] = [
  { id: 'act-1', actor_id: 'p-lizp', source: 'human', resource: 'deals', record_id: 'deal-xingxi', action: 'update', deal_id: 'deal-xingxi', changes: [{ field: 'status', before: 'Pitch', after: '执行中' }], evidence: null, created_at: at(52) },
  { id: 'act-2', actor_id: 'p-lizp', source: 'rule', resource: 'deal_progress', record_id: 'prog-deal-xingxi-正式路演', action: 'update', deal_id: 'deal-xingxi', changes: [{ field: 'ended', before: false, after: true }], evidence: null, created_at: at(22) },
  { id: 'act-3', actor_id: 'p-lizp', source: 'human', resource: 'calendar_events', record_id: 'event-meet1', action: 'create', deal_id: 'deal-xingxi', changes: null, evidence: null, created_at: at(5) },
  { id: 'act-4', actor_id: 'p-lizp', source: 'rule', resource: 'deal_tracklog', record_id: 'track-deal-xingxi-firm-lanfeng', action: 'update', deal_id: 'deal-xingxi', changes: [{ field: 'follow_status', before: '已推荐', after: '持续跟进中' }], evidence: null, created_at: at(2) },
  { id: 'act-5', actor_id: 'p-lizp', source: 'human', resource: 'watermark_logs', record_id: 'wm-1', action: 'create', deal_id: 'deal-xingxi', changes: null, evidence: null, created_at: at(25, 15) },
  { id: 'act-6', actor_id: 'p-lizp', source: 'human', resource: 'deals', record_id: 'deal-xingxi', action: 'update', deal_id: 'deal-xingxi', changes: [{ field: 'funding_amount', before: '1.8 亿', after: '2 亿' }], evidence: null, created_at: at(0, 8, 30) },
]

const store: { [K in FaResourceName]: FaRow<K>[] } = {
  deals, deal_progress: progress, deal_tracklog: tracklogs, deal_call_reports: callReports, deal_closings: closings,
  deal_todos: todos, calendar_events: events, deal_documents: documents, watermark_logs: watermarkLogs,
  deal_roadshow_summaries: summaries, investment_firms: firms, investor_contacts: contacts, investment_events: investmentEvents,
  investment_event_rounds: eventRounds, custom_options: customOptions,
  track_categories: trackCategories, profiles, deal_state_changes: stateChanges, activity_log: activity,
  deal_insights: insights,
  // 本地当前用户。导过备份的库里才是超级管理员；地址带 ?admin=0 时不是。
  actor: [{ id: 'p-lizp', name: '李展萍', super_admin: true } satisfies FaActor],
}

/** 备注列里的判断卡：和网关的 call-report-note 同口径，拆出四样。 */
function cardOf(notes: string): Record<string, unknown> {
  const empty = { verdict: '', review_reasons: [], review_risks: '', review_decided_at: '' }
  if (!notes.trim()) return empty
  try {
    const parsed: unknown = JSON.parse(notes)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty
    const record = parsed as Record<string, unknown>
    return {
      verdict: typeof record.verdict === 'string' ? record.verdict : '',
      review_reasons: Array.isArray(record.review_reasons) ? record.review_reasons.filter((item): item is string => typeof item === 'string') : [],
      review_risks: typeof record.review_risks === 'string' ? record.review_risks : '',
      review_decided_at: typeof record.review_decided_at === 'string' ? record.review_decided_at : '',
    }
  } catch {
    return empty
  }
}

/** 假接口：数据在内存里，写法照网关的同形接口。用户取消保存时 saved 是空的。
 *  deny 里的资源一写就报“权限不足”，照网关对不是项目成员的人的报法，用来走查被拦下时的界面。
 *  superAdmin 给 false 时本地当前用户不是超级管理员（没导过备份的库），机构和投资人删不了。
 *  firmPages 给 true 时两家机构带着机构页。 */
export function mockFaData(options: { deny?: readonly FaResourceName[]; superAdmin?: boolean; firmPages?: boolean } = {}): FaDataApi {
  const superAdmin = options.superAdmin !== false
  const deny = (resource: FaResourceName): void => {
    if (options.deny?.includes(resource)) throw new Error(faDataFailureMessage({ code: 'forbidden', message: '权限不足', field: null }))
  }
  const forbidden = (message: string): never => { throw new Error(faDataFailureMessage({ code: 'forbidden', message, field: null })) }
  /** 交出去的机构那一行：开了 firmPages 时带着房间编号。库里存的那份不动。 */
  function shown<K extends FaResourceName>(resource: K, row: FaRow<K>): FaRow<K> {
    if (resource === 'investment_firms' && options.firmPages) return { ...row, room_id: FIRM_ROOMS[row.id] ?? null } as FaRow<K>
    // 立项评估的判断卡：和网关一样，从备注列里拆成单独字段。
    if (resource === 'deal_call_reports') return { ...row, ...cardOf(String((row as { other_notes?: unknown }).other_notes ?? '')) } as FaRow<K>
    return row
  }
  /** 写回时把判断卡字段并进备注列，和网关的 call-report-note 一个口径。 */
  function merged<K extends FaResourceName>(resource: K, row: FaRow<K>, fields: Record<string, unknown>): FaRow<K> {
    if (resource !== 'deal_call_reports') return { ...row, ...fields } as FaRow<K>
    const keys = ['verdict', 'review_reasons', 'review_risks', 'review_decided_at']
    const cardKeys = keys.filter((key) => Object.hasOwn(fields, key))
    if (cardKeys.length === 0) return { ...row, ...fields } as FaRow<K>
    const current = cardOf(String((row as { other_notes?: unknown }).other_notes ?? ''))
    const next: Record<string, unknown> = { ...current, ...Object.fromEntries(cardKeys.map((key) => [key, fields[key]])) }
    const notes = JSON.stringify({
      verdict: String(next.verdict ?? ''),
      review_reasons: Array.isArray(next.review_reasons) ? (next.review_reasons as string[]).slice(0, 3) : [],
      review_risks: String(next.review_risks ?? ''),
      review_decided_at: String(next.review_decided_at ?? ''),
    })
    const bare = !String(next.verdict ?? '') && !(Array.isArray(next.review_reasons) && next.review_reasons.length) && !String(next.review_risks ?? '') && !String(next.review_decided_at ?? '')
    return { ...row, ...fields, ...next, other_notes: bare ? '' : notes } as FaRow<K>
  }
  const api: FaDataApi = {
    list: async <K extends FaResourceName>(resource: K, query?: FaListQuery): Promise<FaPage<FaRow<K>>> => {
      let rows = [...((resource === 'actor' && !superAdmin ? [] : store[resource]) as FaRow<K>[])]
      if (resource === 'investment_firms' || resource === 'deal_call_reports') rows = rows.map((row) => shown(resource, row))
      const conditions = query ?? {}
      for (const [key, value] of Object.entries(conditions)) {
        if (['page', 'pageSize', 'q', 'sort', 'order'].includes(key) || value === undefined || value === '') continue
        rows = rows.filter((row) => String((row as unknown as Record<string, unknown>)[key]) === String(value))
      }
      return { items: rows, total: rows.length, page: 1, pageSize: rows.length }
    },
    get: async <K extends FaResourceName>(resource: K, id: string): Promise<FaRow<K>> => {
      const row = (store[resource] as FaRow<K>[]).find((item) => item.id === id)
      if (!row) throw new Error('record_not_found')
      return shown(resource, row)
    },
    create: async <K extends FaResourceName>(resource: K, fields: FaFields<K>): Promise<FaRow<K>> => {
      deny(resource)
      const row = merged(resource, { id: `${resource}-${crypto.randomUUID()}`, created_at: NOW, updated_at: NOW } as unknown as FaRow<K>, { ...fields })
      ;(store[resource] as FaRow<K>[]).unshift(row)
      return shown(resource, row)
    },
    update: async <K extends FaResourceName>(resource: K, id: string, fields: FaFields<K>): Promise<FaRow<K>> => {
      deny(resource)
      const list = store[resource] as FaRow<K>[]
      const at = list.findIndex((item) => item.id === id)
      if (at < 0) throw new Error('record_not_found')
      const row = merged(resource, { ...list[at]!, updated_at: NOW } as FaRow<K>, { ...fields })
      list[at] = row
      return shown(resource, row)
    },
    remove: async (resource: FaResourceName, id: string): Promise<{ id: string }> => {
      deny(resource)
      if (resource === 'investment_events') store.investment_event_rounds = store.investment_event_rounds.filter((row) => row.event_id !== id)
      // 机构和投资人只有超级管理员能删；删掉以后别处指着它的编号照网关的规则处理
      if (resource === 'investment_firms' || resource === 'investor_contacts') {
        if (!superAdmin) forbidden('只有超级管理员能删除投资机构和投资人')
        // 交割记录、分发记录记着的删不掉
        if (resource === 'investment_firms') {
          const closings = store.deal_closings.filter((row) => row.firm_id === id).length
          if (closings > 0) throw new Error(faDataFailureMessage({ code: 'rule_blocked', message: `有 ${String(closings)} 条交割记录记着这家机构，先删掉那些交割记录`, field: 'deal_closings' }))
        }
        const column = resource === 'investment_firms' ? 'firm_id' : 'contact_id'
        const logs = store.watermark_logs.filter((row) => row[column] === id).length
        if (logs > 0) throw new Error(faDataFailureMessage({ code: 'rule_blocked', message: `有 ${String(logs)} 条分发记录发给了${resource === 'investment_firms' ? '这家机构' : '这位投资人'}，不能删除`, field: 'watermark_logs' }))
        if (resource === 'investment_firms') {
          store.deal_tracklog = store.deal_tracklog.filter((row) => row.firm_id !== id)
          store.investor_contacts = store.investor_contacts.map((row) => (row.firm_id === id ? { ...row, firm_id: null } : row))
          store.calendar_events = store.calendar_events.map((row) => (row.firm_id === id ? { ...row, firm_id: null } : row))
          store.investment_event_rounds = store.investment_event_rounds.map((row) => ({
            ...row, firm_ids: row.firm_ids.filter((firm) => firm !== id), investor_firms: row.investor_firms.map((ref) => (ref.id === id ? { ...ref, id: null } : ref)),
          }))
        } else {
          store.deal_tracklog = store.deal_tracklog.map((row) => ({
            ...row, contact_id: row.contact_id === id ? null : row.contact_id, contact_ids: row.contact_ids.filter((contact) => contact !== id),
          }))
          store.calendar_events = store.calendar_events.map((row) => (row.contact_id === id ? { ...row, contact_id: null } : row))
          store.investment_event_rounds = store.investment_event_rounds.map((row) => ({
            ...row, contact_ids: row.contact_ids.filter((contact) => contact !== id), investor_contacts: row.investor_contacts.map((ref) => (ref.id === id ? { ...ref, id: null } : ref)),
          }))
        }
      }
      const list = store[resource] as FaRow<FaResourceName>[]
      const at = list.findIndex((item) => item.id === id)
      if (at >= 0) list.splice(at, 1)
      return { id }
    },
    save: async (requests) => ({ saved: requests.map((request) => ({ name: request.name, path: `/tmp/${request.name}` })) }),
    confirmInbox: async (itemId: string) => ({ id: itemId }),
    confirmWithEdits: async (itemId: string) => ({ id: itemId }),
    pickImportBackup: async () => null,
    runImport: async () => ({ path: '', counts: {}, skipped: [] }),
    lastImport: async () => null,
    registerRoom: async ({ id, title }) => {
      if (!store.deals.some((row) => row.room_id === id)) {
        store.deals.unshift(deal(`deal-${id}`, id, title, 'Leads', { created_at: NOW, updated_at: NOW }))
      }
      return { id, title, created: 1 }
    },
    // 看板拖拽：只改状态和排位，不做网关那一套规则检查（规则在真实网关上测）。
    moveOnBoard: async (dealId, move) => {
      const status = ['Leads', 'Pitch', '执行中', 'Follow', 'Hold', '已交割', 'Lose', 'Pass'][move.column] ?? 'Leads'
      const row = store.deals.find((item) => item.id === dealId)
      if (!row) throw new Error('记录不存在')
      const patch: Partial<FaDeal> = { status, board_rank: move.rank }
      if (status === 'Lose') patch.lose_reason = move.reason ?? '创始人选了别家'
      if (status === 'Pass') patch.rejection_reason = move.reason ?? '赛道不看'
      const updated = { ...row, ...patch }
      store.deals = store.deals.map((item) => (item.id === dealId ? updated : item))
      return updated
    },
  }
  return api
}


/** 验证页上的自动总结：星析科技有、其他项目没有。 */
export function mockSummary(roomId: string) {
  if (roomId !== 'proj-xingxi') return null
  return {
    overview: '做工业视觉检测，客户是锂电和光伏产线。正在融 B 轮。',
    status: '在跟澜峰资本等几家机构，还没有拿到 TS；数据室清单还欠澜峰资本。',
    nextSteps: ['补齐数据室清单，发给澜峰资本', '周四路演前更新一页纸'],
    // 后台已经按这两步建了待办：验证页上显示“已自动建成待办”。
    stepTodos: [
      { id: 'mock-todo-step-1', title: '补齐数据室清单，发给澜峰资本' },
      { id: 'mock-todo-step-2', title: '周四路演前更新一页纸' },
    ],
    note: '',
    generatedAt: at(0, 8),
    stale: false,
    todoMissing: false,
  }
}
