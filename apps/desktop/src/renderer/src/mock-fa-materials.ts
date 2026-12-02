/**
 * 验证页用的资料整理假数据：两个项目，星析科技资料多（有冲突、有缺口），曜途科技还没整理过。
 * 只在浏览器 mock 里用；真实应用走主进程的通道。
 */
import type { FaMaterialsSummary } from '../../shared/fa-materials'

const at = (daysAgo: number): string => new Date(Date.now() - daysAgo * 86_400_000).toISOString()

function starSight(): FaMaterialsSummary {
  return {
    roomId: 'proj-xingxi',
    state: 'ready',
    lastRun: {
      id: 'mrun-mock-1', status: 'done', trigger: 'auto',
      stats: { files: 6, parsed: 5, reused: 1, failed: 0, evidences: 84, conflicts: 5, unlabeled: 0 },
      error: null, finishedAt: at(1),
    },
    counts: { files: 6, evidences: 84, conflicts: 4, decisions: 3, gaps: 4, web: 2 },
    items: [
      {
        itemKey: 'finance.revenue', itemName: '营业收入', groupKey: 'finance', groupName: '财务', kind: 'money',
        period: '2024', basis: 'actual', value: 98_700_000, text: null, unit: '元', currency: 'CNY', approx: false,
        decided: true, decidedBy: '本地用户', consensus: true, hasConflict: false,
        sources: [
          { evidenceId: 'ev-r1', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:8', part: 'text', quote: '2024 年公司实现营业收入 9,870 万元', value: 98_700_000, text: null, unit: '元', currency: 'CNY', approx: false },
          { evidenceId: 'ev-r2', fileId: 'file-pack', fileName: '经营数据包.xlsx', place: '经营数据!B2', locator: 'xlsx:sheet:1:B2', part: 'table', quote: '营业收入（万元）｜2024 年｜9870', value: 98_700_000, text: null, unit: '元', currency: 'CNY', approx: false },
        ],
      },
      {
        itemKey: 'finance.revenue', itemName: '营业收入', groupKey: 'finance', groupName: '财务', kind: 'money',
        period: '2025', basis: 'forecast', value: 135_000_000, text: null, unit: '元', currency: 'CNY', approx: false,
        decided: false, decidedBy: null, consensus: false, hasConflict: true,
        sources: [
          { evidenceId: 'ev-r3', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:10', part: 'text', quote: '2025 年预计营业收入 13,500 万元', value: 135_000_000, text: null, unit: '元', currency: 'CNY', approx: false },
          { evidenceId: 'ev-r4', fileId: 'file-deck', fileName: '路演材料.pdf', place: '第 2 页', locator: 'pdf:page:2:line:3', part: 'text', quote: '2025 年营业收入 12,346 万元', value: 123_460_000, text: null, unit: '元', currency: 'CNY', approx: false },
        ],
      },
      {
        itemKey: 'finance.gross_margin', itemName: '毛利率', groupKey: 'finance', groupName: '财务', kind: 'percent',
        period: '2024', basis: 'actual', value: 55, text: null, unit: '%', currency: null, approx: false,
        decided: false, decidedBy: null, consensus: false, hasConflict: true,
        sources: [
          { evidenceId: 'ev-g1', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:8', part: 'text', quote: '毛利率 58.3%', value: 58.3, text: null, unit: '%', currency: null, approx: false },
          { evidenceId: 'ev-g2', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文里的表', locator: 'docx:table:1:r3c3', part: 'table', quote: '毛利率｜2024 年｜55.0%', value: 55, text: null, unit: '%', currency: null, approx: false },
        ],
      },
      {
        itemKey: 'business.paying_customers', itemName: '付费客户数', groupKey: 'business', groupName: '客户与业务', kind: 'count',
        period: '2024', basis: 'actual', value: 142, text: null, unit: '家', currency: null, approx: false,
        decided: false, decidedBy: null, consensus: false, hasConflict: true,
        sources: [
          { evidenceId: 'ev-c1', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:9', part: 'text', quote: '付费客户 87 家', value: 87, text: null, unit: '家', currency: null, approx: false },
          { evidenceId: 'ev-c2', fileId: 'file-pack', fileName: '经营数据包.xlsx', place: '经营数据!C10', locator: 'xlsx:sheet:1:C10', part: 'table', quote: '付费客户数（家）｜2024 年｜142', value: 142, text: null, unit: '家', currency: null, approx: false },
        ],
      },
      {
        itemKey: 'company.employees', itemName: '员工人数', groupKey: 'company', groupName: '公司主体', kind: 'count',
        period: '', basis: 'actual', value: 386, text: null, unit: '人', currency: null, approx: false,
        decided: true, decidedBy: '本地用户', consensus: true, hasConflict: false,
        sources: [
          { evidenceId: 'ev-e1', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:4', part: 'text', quote: '现有员工 386 人', value: 386, text: null, unit: '人', currency: null, approx: false },
        ],
      },
      {
        itemKey: 'financing.round', itemName: '融资轮次', groupKey: 'financing', groupName: '融资与交易', kind: 'text',
        period: '', basis: 'actual', value: null, text: 'B+ 轮', unit: null, currency: null, approx: false,
        decided: false, decidedBy: null, consensus: true, hasConflict: false,
        sources: [
          { evidenceId: 'ev-f1', fileId: 'file-bp', fileName: 'BP V4.docx', place: '正文', locator: 'docx:para:20', part: 'text', quote: '本轮（B+ 轮）拟融资 1.5 亿元', value: null, text: 'B+ 轮', unit: null, currency: null, approx: false },
        ],
      },
    ],
    conflicts: [
      {
        id: 'conf-1', kind: 'text_table', itemKey: 'finance.gross_margin', itemName: '毛利率', period: '2024',
        title: '正文和表格对不上：毛利率（2024）', summary: '58.3%（正文）≠ 55.0%（表格）', status: 'open', inboxItemId: 'inbox-mock-1',
        detail: {}, sides: [
          { fileName: 'BP V4.docx', place: '正文', fileId: 'file-bp', value: 58.3, unit: '%', quote: '毛利率 58.3%' },
          { fileName: 'BP V4.docx', place: '正文里的表', fileId: 'file-bp', value: 55, unit: '%', quote: '毛利率｜2024 年｜55.0%' },
        ],
      },
      {
        id: 'conf-2', kind: 'value', itemKey: 'finance.revenue', itemName: '营业收入', period: '2025',
        title: '营业收入（2025，预测）对不上', summary: '13,500 万元 / 12,346 万元', status: 'open', inboxItemId: 'inbox-mock-2',
        detail: {}, sides: [
          { fileName: 'BP V4.docx', place: '正文', fileId: 'file-bp', value: 135_000_000, unit: '元', quote: '2025 年预计营业收入 13,500 万元' },
          { fileName: '路演材料.pdf', place: '第 2 页', fileId: 'file-deck', value: 123_460_000, unit: '元', quote: '2025 年营业收入 12,346 万元' },
        ],
      },
      {
        id: 'conf-3', kind: 'value', itemKey: 'business.paying_customers', itemName: '付费客户数', period: '2024',
        title: '付费客户数（2024）对不上', summary: '142 家 / 101 家 / 87 家', status: 'open', inboxItemId: 'inbox-mock-3',
        detail: {}, sides: [
          { fileName: '经营数据包.xlsx', place: '经营数据!C10', fileId: 'file-pack', value: 142, unit: '家', quote: '付费客户数（家）｜2024 年｜142' },
          { fileName: 'BP V4.docx', place: '正文', fileId: 'file-bp', value: 87, unit: '家', quote: '付费客户 87 家' },
        ],
      },
      {
        id: 'conf-4', kind: 'arithmetic', itemKey: 'financing.post_money', itemName: '投后估值', period: '',
        title: '投后估值和投前加融资额对不上', summary: '投前 8 亿 + 融资 1.5 亿 = 9.5 亿，写的是 10 亿', status: 'open', inboxItemId: null,
        detail: {}, sides: [
          { fileName: 'BP V4.docx', place: '正文', fileId: 'file-bp', value: 1_000_000_000, unit: '元', quote: '投后估值 10 亿元' },
        ],
      },
      {
        id: 'conf-5', kind: 'value', itemKey: 'company.founded', itemName: '成立时间', period: '2019-03',
        title: '成立时间对不上', summary: '2019 年 3 月 / 2018 年', status: 'resolved', inboxItemId: null,
        detail: {}, sides: [
          { fileName: 'BP V4.docx', place: '正文', fileId: 'file-bp', text: '2019 年 3 月', quote: '成立于 2019 年 3 月' },
          { fileName: '官网介绍.html', place: '正文', fileId: 'file-site', text: '2018 年', quote: '成立于 2018 年' },
        ],
      },
    ],
    gaps: [
      { key: 'material:pitch_deck', kind: 'material', title: 'Pitch Deck 还没有', detail: '对外材料里常用的一份', markedAt: null },
      { key: 'material:teaser', kind: 'material', title: 'Teaser 还没有', detail: '对外材料里常用的一份', markedAt: null },
      { key: 'item:finance.net_profit', kind: 'item', title: '净利润 还没有', detail: '这个阶段该有的数', markedAt: null },
      { key: 'item:business.renewal', kind: 'item', title: '续费率 还没有', detail: '这个阶段该有的数', markedAt: null },
    ],
    web: [
      {
        id: 'web-1', subject: '星析科技', itemKey: 'company.registered_capital', itemName: '注册资本',
        class: 'match', webValue: '5,000 万元', internalValue: '5,000 万元', url: 'https://example.invalid/company', title: '工商信息', siteName: '国家企业信用信息公示系统',
        quote: '注册资本：5,000 万元人民币', publishedAt: null, retrievedAt: at(1),
      },
      {
        id: 'web-2', subject: '星析科技', itemKey: 'financing.round', itemName: '融资轮次',
        class: 'mismatch', webValue: 'B 轮', internalValue: 'B+ 轮', url: 'https://example.invalid/news', title: '某媒体融资报道', siteName: '某媒体',
        quote: '星析科技完成 B 轮融资', publishedAt: '2024-11-02', retrievedAt: at(1),
      },
    ],
  }
}

const EMPTY: FaMaterialsSummary = {
  roomId: 'proj-yaotu',
  state: 'never',
  lastRun: null,
  counts: { files: 0, evidences: 0, conflicts: 0, decisions: 0, gaps: 0, web: 0 },
  items: [], conflicts: [], gaps: [], web: [],
}

/** 验证页上的资料整理：按项目给。星析科技资料齐一些，别的项目还没整理过。 */
export function mockFaMaterials(roomId: string): FaMaterialsSummary {
  return roomId === 'proj-xingxi' ? starSight() : { ...EMPTY, roomId }
}