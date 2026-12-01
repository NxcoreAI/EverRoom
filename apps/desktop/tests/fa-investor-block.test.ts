/**
 * 投资人块的三件小事：旧库导过来的反馈、旧库导过来、选项表里没有的会议类型。
 * 真实库里 714 条对接记录只有旧字段 investor_feedback，条目字段是空的；
 * 会议类型第一项带着那家客户机构的名字，本地的选项表里换成三种中性的叫法。这两处认不出，页面上就是空的、选不到的。
 */
import { describe, expect, it } from 'vitest'
import type { FaDealTracklog } from '../src/shared/fa-data'
import { kindOf } from '../src/renderer/src/fa-workbench/content/model'
import { legacyFeedbackOf, meetingTypesOf } from '../src/renderer/src/fa-workbench/content/investor-shared'

const row = (values: Partial<FaDealTracklog>): FaDealTracklog => ({
  id: 't1', deal_id: 'd1', firm_id: 'f1', contact_id: null, priority: '中', follow_status: '待推荐', investor_feedback: null,
  feedback_updated_at: null, feedback_updated_by: null, teaser_sent: null, teaser_sent_at: null, bp_sent: null, bp_sent_at: null,
  dp_sent: null, dp_sent_at: null, fm_sent: null, fm_sent_at: null, dd_materials_sent: null, dd_materials_sent_at: null,
  ts_sent: null, ts_sent_at: null, spa_sha_sent: null, spa_sha_sent_at: null, payment_sent: null, payment_sent_at: null,
  ts_issued: null, ts_issued_at: null, ts_signed: null, ts_signed_at: null, spa_sha_issued: null, spa_sha_issued_at: null,
  spa_sha_signed: null, spa_sha_signed_at: null, nda_sent: null, nda_sent_at: null, contact_ids: [], investor_feedbacks: [],
  created_by: null, created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', updated_by: null,
  disposition: null, reasons: [], next_action: null, next_due_at: null, owed: null, reopen_condition: null, note: null,
  step: null, last_contact_at: null, ...values,
})

describe('旧库导过来的反馈', () => {
  it('一行“250115：…”拆成一条，日期补成完整的一年', () => {
    expect(legacyFeedbackOf(row({ investor_feedback: '250115：整体有兴趣，可以往下推' }))).toEqual([
      { date: '2025-01-15', text: '整体有兴趣，可以往下推' },
    ])
  })

  it('几行各是一条；认不出日期的行归到上一条', () => {
    expect(legacyFeedbackOf(row({ investor_feedback: '250115：想聊\n补一句：下周一再看\n250113：这轮先不投' }))).toEqual([
      { date: '2025-01-15', text: '想聊\n补一句：下周一再看' },
      { date: '2025-01-13', text: '这轮先不投' },
    ])
  })

  it('一段没有日期的旧文字照线上版整段算一条，日期空着', () => {
    expect(legacyFeedbackOf(row({ investor_feedback: '想聊，但是本轮融资未开启' }))).toEqual([
      { date: '', text: '想聊，但是本轮融资未开启' },
    ])
  })

  it('没有旧字段时什么也不补', () => {
    expect(legacyFeedbackOf(row({}))).toEqual([])
    expect(legacyFeedbackOf(row({ investor_feedback: '   ' }))).toEqual([])
  })
})

describe('会议类型', () => {
  it('带客户机构名字的旧叫法也算路演和本机构的会', () => {
    expect(kindOf('投资人约见公司')).toBe('roadshow')
    expect(kindOf('谦恒约见公司')).toBe('roadshow')
    expect(kindOf('本机构约见投资人')).toBe('internal')
    expect(kindOf('谦恒约见投资人')).toBe('internal')
    expect(kindOf('管理层访谈')).toBe('visit')
    expect(kindOf('其他')).toBe('other')
    expect(kindOf('内部会议')).toBe('other')
  })

  it('开会表单的候选里，中性的三种叫法少了哪一样就补哪一样', () => {
    const listed = ['本机构约见公司', '投资人约见公司', '本机构约见投资人', '管理层访谈', '其他']
    expect(meetingTypesOf(listed)).toEqual(listed)
    const online = ['谦恒约见公司', '谦恒约见投资人', '其他']
    expect(meetingTypesOf(online)).toEqual(['谦恒约见公司', '谦恒约见投资人', '其他', '投资人约见公司', '本机构约见投资人', '管理层访谈'])
  })
})