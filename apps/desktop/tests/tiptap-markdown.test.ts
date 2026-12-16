import { describe, expect, it } from 'vitest'
import type { TiptapJsonContent } from '@nxcore/agent-contract'

import { tiptapToMarkdown } from '@/fa-workbench/preview/tiptapMarkdown'

describe('tiptapToMarkdown', () => {
  it('嵌套无序列表按缩进输出，不重复加圆点符号', () => {
    const doc: TiptapJsonContent = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: '投资人对接进展（截至材料记录）：' }] },
                {
                  type: 'bulletList',
                  content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '已路演 3 家机构' }] }] },
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '等待立项结果 1 家' }] }] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }

    const md = tiptapToMarkdown(doc)
    expect(md).toBe(
      '- 投资人对接进展（截至材料记录）：\n'
      + '  - 已路演 3 家机构\n'
      + '  - 等待立项结果 1 家',
    )
    expect(md).not.toContain('- - ')
  })

  it('表格输出为连续的 GFM 表格块', () => {
    const doc: TiptapJsonContent = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '指标' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '数值' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '营收' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '1000 万' }] }] },
              ],
            },
          ],
        },
      ],
    }

    expect(tiptapToMarkdown(doc)).toBe('| 指标 | 数值 |\n| --- | --- |\n| 营收 | 1000 万 |')
  })
})
