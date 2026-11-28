import { describe, expect, it } from 'vitest'
import zh from '../../i18n/locales/zh-CN/surface.json'
import en from '../../i18n/locales/en-US/surface.json'

/**
 * 进度卡上的文案都得在两种语言里齐。i18n 测试会扫全部静态引用的键，
 * 这里把卡里用到的那一组列出来，少一个就失败。
 */
describe('SlidesProgressCard 的文案', () => {
  it('中文和英文的 surface 里都有 agentChat 这一组键', () => {
    const keys = Object.keys(zh).filter((key) => key.startsWith('agentChat.'))
    expect(keys.length).toBeGreaterThan(0)
    for (const key of keys) expect(en).toHaveProperty(key)
    for (const key of Object.keys(en).filter((item) => item.startsWith('agentChat.'))) expect(zh).toHaveProperty(key)
  })
})
