import type { FaProjectMatchView } from '../../shared/fa-workbench'

/**
 * 项目「投资人」页匹配抽屉的验证数据：三档都有，带分数依据、资料缺口、联系人和已在清单的样子。
 * 只在浏览器验证页用（mock-fa-workbench），不参与打包。
 */
export function mockMatch(_roomId: string): FaProjectMatchView | null {
  return {
    project: { dealId: 'deal-1', title: '星析科技', round: 'A轮', tracks: ['人工智能', '具身智能'] },
    counts: { recommend: 4, review: 3, excluded: 1, total: 8 },
    comparableSource: 'portfolio',
    excludedSummary: [{ reason: '已 Pass 且无重启信号', count: 1 }],
    candidates: [
      {
        firmId: 'firm-zhenge', firmName: '真格基金', score: 92, tier: 'recommend',
        breakdown: [
          { factor: '赛道', points: 40, basis: '投过同赛道公司 3 家' },
          { factor: '阶段', points: 25, basis: '偏好早期与A轮吻合' },
          { factor: '历史对接', points: 20, basis: '已推荐' },
          { factor: '投资人偏好', points: 7, basis: '2 位联系人偏好命中' },
        ],
        reasons: [], followStatus: '已推荐', lastFeedback: '约了下周看数据室',
        contacts: [{ id: 'contacts-zmy', name: '张明远', title: '投资总监', why: '偏好人工智能' }],
        portfolio: ['可比公司甲', '可比公司乙'], gaps: [], capped: false,
      },
      {
        firmId: 'firm-hongshan', firmName: '红杉中国', score: 88, tier: 'recommend',
        breakdown: [
          { factor: '赛道', points: 40, basis: '偏好人工智能、具身智能（按稀有度计）' },
          { factor: '阶段', points: 25, basis: '偏好成长期，覆盖A轮' },
          { factor: '历史对接', points: 5, basis: '从未接触' },
          { factor: '文字证据', points: 5, basis: '机构资料提到人工智能' },
        ],
        reasons: [], followStatus: null, lastFeedback: null,
        contacts: [{ id: 'contacts-lhr', name: '林浩然', title: '副总裁', why: '偏好具身智能' }, { id: 'contacts-zmy', name: '周子涵', title: '投资经理', why: '偏好人工智能' }],
        portfolio: [], gaps: ['没有投资记录'], capped: false,
      },
      {
        firmId: 'firm-yuanhe', firmName: '元禾璞华', score: 76, tier: 'recommend',
        breakdown: [
          { factor: '赛道', points: 40, basis: '偏好人工智能' },
          { factor: '阶段', points: 25, basis: '偏好成长期' },
          { factor: '历史对接', points: 8, basis: '待推荐' },
        ],
        reasons: [], followStatus: '待推荐', lastFeedback: null,
        contacts: [], portfolio: [], gaps: ['没有联系人'], capped: false,
      },
      {
        firmId: 'firm-lanchi', firmName: '蓝驰创投', score: 71, tier: 'recommend',
        breakdown: [
          { factor: '赛道', points: 28, basis: '同一级赛道' },
          { factor: '阶段', points: 25, basis: '偏好早期' },
          { factor: '历史对接', points: 5, basis: '从未接触' },
          { factor: '投资人偏好', points: 10, basis: '联系人偏好命中' },
        ],
        reasons: [], followStatus: null, lastFeedback: null,
        contacts: [{ id: 'contacts-hwb', name: '何文博', title: '合伙人', why: '偏好具身智能' }],
        portfolio: [], gaps: ['没有投资记录'], capped: false,
      },
      {
        firmId: 'firm-mingshi', firmName: '明势资本', score: 44, tier: 'review',
        breakdown: [{ factor: '历史对接', points: 5, basis: '从未接触' }],
        reasons: [], followStatus: null, lastFeedback: null,
        contacts: [], portfolio: [], gaps: ['没填偏好阶段', '没有联系人'], capped: true,
      },
      {
        firmId: 'firm-wufu', firmName: '沃赋创投', score: 41, tier: 'review',
        breakdown: [{ factor: '阶段', points: 10, basis: '与A轮相邻' }],
        reasons: [], followStatus: '已路演', lastFeedback: '内部再讨论一次', contacts: [], portfolio: [], gaps: ['没填偏好赛道'], capped: false,
      },
      {
        firmId: 'firm-xinlian', firmName: '芯联资本', score: 38, tier: 'review',
        breakdown: [], reasons: [], followStatus: null, lastFeedback: null,
        contacts: [], portfolio: [], gaps: ['没填偏好赛道', '没填偏好阶段', '没有投资记录'], capped: true,
      },
      {
        firmId: 'firm-hongtai', firmName: '洪泰基金', score: 0, tier: 'excluded',
        breakdown: [], reasons: ['已 Pass 且无重启信号'], followStatus: 'Pass', lastFeedback: '赛道不看', contacts: [], portfolio: [], gaps: [], capped: false,
      },
    ],
    notes: [],
  }
}