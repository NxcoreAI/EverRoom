import { describe, expect, it } from 'vitest'

import { matchesConnectFilter } from '../src/renderer/src/components/pages/sources/connectFilter'

const filter = (query: string, group: 'all' | 'local' | 'cloud' | 'import' = 'all') => ({ query, group })

describe('连接应用弹窗：搜索和分类', () => {
  it('分类是“全部”时不限分类，搜索词为空时不限名称', () => {
    expect(matchesConnectFilter(['Gmail'], 'cloud', filter(''))).toBe(true)
    expect(matchesConnectFilter(['产品笔记'], 'local', filter('  '))).toBe(true)
  })

  it('分类不符就不算匹配，名称里不含搜索词也不算', () => {
    expect(matchesConnectFilter(['Gmail'], 'cloud', filter('', 'local'))).toBe(false)
    expect(matchesConnectFilter(['Gmail'], 'cloud', filter(' Outlook '))).toBe(false)
  })

  it('搜索不分大小写和首尾空格，多个名称里有一个符合就算', () => {
    expect(matchesConnectFilter(['Gmail'], 'cloud', filter(' gMAIL '))).toBe(true)
    expect(matchesConnectFilter(['腾讯会议', 'Tencent Meeting'], 'cloud', filter('meeting'))).toBe(true)
    expect(matchesConnectFilter(['Obsidian'], 'local', filter('obs', 'local'))).toBe(true)
    expect(matchesConnectFilter(['Obsidian'], 'local', filter('obs', 'import'))).toBe(false)
  })
})
