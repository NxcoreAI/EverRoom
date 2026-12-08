import { describe, expect, it } from 'vitest'

import {
  createSystemTagStreamFilter,
  stripLeakedSystemTags,
} from '../src/index.js'
import {
  createReadCallMemoState,
  createRepeatedCallState,
  createSearchThrashState,
  DEFAULT_CONSECUTIVE_SEARCH_LIMIT,
  DEFAULT_MAX_REPEATED_CALLS,
  DEFAULT_TOTAL_SEARCH_LIMIT,
  invalidateReadCallMemoOnMutation,
  lookupReadCallMemo,
  recordReadCallMemo,
  resolveStallAction,
  trackRepeatedCall,
  trackSearchToolThrash,
} from '../src/tool-loop-guard.js'

describe('重复调用守卫', () => {
  it('同一条命令连续重复到上限才触发', () => {
    const state = createRepeatedCallState()
    const command = { command: 'python3 - <<EOF\nprint(1)\nEOF' }
    for (let i = 1; i < DEFAULT_MAX_REPEATED_CALLS; i += 1) {
      expect(trackRepeatedCall(state, 'bash', command)).toBe(false)
    }
    expect(trackRepeatedCall(state, 'bash', command)).toBe(true)
  })

  it('中间插入一次不同调用就清零', () => {
    const state = createRepeatedCallState()
    const loop = { command: 'cat a.xml' }
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', { command: 'ls' })).toBe(false)
    // 重新计数：第 5 次才到上限
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(false)
    expect(trackRepeatedCall(state, 'bash', loop)).toBe(true)
  })

  it('参数相同但工具不同不算重复', () => {
    const state = createRepeatedCallState()
    const args = { fileId: 'f1' }
    for (let i = 0; i < DEFAULT_MAX_REPEATED_CALLS - 1; i += 1) {
      expect(trackRepeatedCall(state, 'file_read', args)).toBe(false)
    }
    expect(trackRepeatedCall(state, 'slides_read', args)).toBe(false)
  })

  it('对象键顺序不同但内容相同视为重复（避免假阴性）', () => {
    const state = createRepeatedCallState()
    expect(trackRepeatedCall(state, 'bash', { command: 'x', timeout: 1 })).toBe(false)
    expect(trackRepeatedCall(state, 'bash', { timeout: 1, command: 'x' })).toBe(false)
    expect(trackRepeatedCall(state, 'bash', { command: 'x', timeout: 1 })).toBe(false)
    expect(trackRepeatedCall(state, 'bash', { timeout: 1, command: 'x' })).toBe(false)
    expect(trackRepeatedCall(state, 'bash', { command: 'x', timeout: 1 })).toBe(true)
  })

  it('上限设为 0 时关闭守卫', () => {
    const state = createRepeatedCallState()
    for (let i = 0; i < 20; i += 1) {
      expect(trackRepeatedCall(state, 'bash', { command: 'x' }, 0)).toBe(false)
    }
  })
})

describe('打转处置：先纠偏，再犯才中止', () => {
  it('没命中什么都不做', () => {
    expect(resolveStallAction(false, false)).toBe('none')
    expect(resolveStallAction(false, true)).toBe('none')
  })

  it('第一次命中只纠偏', () => {
    expect(resolveStallAction(true, false)).toBe('steer')
  })

  it('已经纠偏过还犯就中止', () => {
    expect(resolveStallAction(true, true)).toBe('abort')
  })
})

describe('同轮只读调用去重缓存', () => {
  it('同参二次只读调用返回短路提示（短结果带原文预览，长结果带摘要提示）', () => {
    const memo = createReadCallMemoState()
    expect(lookupReadCallMemo(memo, 'file_search', { query: 'BP' })).toBeNull()

    recordReadCallMemo(memo, 'file_search', { query: 'BP' }, '{"items":[{"fileId":"f1"}]}')
    const shortHit = lookupReadCallMemo(memo, 'file_search', { query: 'BP' })
    expect(shortHit).toContain('本轮已完成相同调用')
    expect(shortHit).toContain('{"items":[{"fileId":"f1"}]}')

    // 不同参数或不同偏移不命中
    expect(lookupReadCallMemo(memo, 'file_search', { query: '财务' })).toBeNull()
    expect(lookupReadCallMemo(memo, 'file_read', { fileId: 'f1', offset: 40000 })).toBeNull()

    // 长结果只给摘要提示，不再把数千字预览重复塞回上下文
    const longBody = 'x'.repeat(2500)
    recordReadCallMemo(memo, 'file_read', { fileId: 'f1', offset: 0 }, longBody)
    const longHit = lookupReadCallMemo(memo, 'file_read', { offset: 0, fileId: 'f1' })
    expect(longHit).toContain('本轮已完成相同调用')
    expect(longHit).toContain('2500 字符')
    expect(longHit).not.toContain('xxxx')
  })

  it('非只读工具写操作后清空只读缓存，确保写后复查读到新数据', () => {
    const memo = createReadCallMemoState()
    recordReadCallMemo(memo, 'project_dossier', {}, '{"deal":{"status":"Leads"}}')
    expect(lookupReadCallMemo(memo, 'project_dossier', {})).not.toBeNull()

    invalidateReadCallMemoOnMutation(memo)
    expect(lookupReadCallMemo(memo, 'project_dossier', {})).toBeNull()
  })
})

describe('同类检索工具刷屏守卫', () => {
  it('连续换词调用达到阈值触发纠偏', () => {
    const state = createSearchThrashState()
    for (let i = 1; i < DEFAULT_CONSECUTIVE_SEARCH_LIMIT; i += 1) {
      expect(trackSearchToolThrash(state, 'file_search', { query: `kw-${i}` })).toBe(false)
    }
    expect(trackSearchToolThrash(state, 'file_search', { query: 'kw-final' })).toBe(true)
  })

  it('中间穿插其他调用但累计检索达上限也触发纠偏', () => {
    const state = createSearchThrashState()
    for (let i = 1; i < DEFAULT_TOTAL_SEARCH_LIMIT; i += 1) {
      expect(trackSearchToolThrash(state, 'wiki_search', { query: `q-${i}` })).toBe(false)
      expect(trackSearchToolThrash(state, 'file_read', { fileId: `f-${i}` })).toBe(false)
    }
    expect(trackSearchToolThrash(state, 'wiki_search', { query: 'q-last' })).toBe(true)
  })

  it('合法分页递增 offset 或 page 不计入盲搜刷屏', () => {
    const state = createSearchThrashState()
    expect(trackSearchToolThrash(state, 'file_search', { query: '报告', offset: 0 })).toBe(false)
    expect(trackSearchToolThrash(state, 'file_search', { query: '报告', offset: 10 })).toBe(false)
    expect(trackSearchToolThrash(state, 'file_search', { query: '报告', offset: 20 })).toBe(false)
    expect(trackSearchToolThrash(state, 'file_search', { query: '报告', offset: 30 })).toBe(false)
    expect(trackSearchToolThrash(state, 'file_search', { query: '报告', offset: 40 })).toBe(false)
  })

  it('按不同 ID 精读文件或登记素材不触发检索刷屏', () => {
    const state = createSearchThrashState()
    for (let i = 0; i < 10; i += 1) {
      expect(trackSearchToolThrash(state, 'file_read', { fileId: `f-${i}` })).toBe(false)
      expect(trackSearchToolThrash(state, 'cloud_drive_material', { fileName: `img/${i}.png` })).toBe(false)
    }
  })
})

describe('内部 <system> 伪标签流式过滤（createSystemTagStreamFilter）', () => {
  it('按分片输入精确剥离 <system>...</system> 且保留正常小于号比较符', () => {
    const filter = createSystemTagStreamFilter()
    const chunks = [
      '<sys',
      'tem>我需要先检查',
      ' 05-现金流 表格</sys',
      'tem>\n\n已完成，现金跑道 < 12 个月，请重点关注<b>融资节点</b>。',
    ]
    const out = chunks.map((c) => filter.push(c)).join('') + filter.flush()
    expect(out).toBe('已完成，现金跑道 < 12 个月，请重点关注<b>融资节点</b>。')
    expect(stripLeakedSystemTags('<system>debug</system>\n正文')).toBe('正文')
  })
})
