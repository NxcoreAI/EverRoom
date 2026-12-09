import type { TiptapJsonContent } from '@nxcore/agent-contract'

type JsonNode = {
  type?: string
  text?: string
  content?: JsonNode[]
  attrs?: Record<string, unknown>
  marks?: Array<{ type?: string }>
}

function inlineText(nodes: JsonNode[] | undefined): string {
  if (!nodes) return ''
  return nodes.map((node) => {
    if (node.type === 'text') {
      const marks = new Set((node.marks ?? []).map((mark) => mark.type))
      let text = node.text ?? ''
      if (marks.has('code')) text = `\`${text}\``
      if (marks.has('bold')) text = `**${text}**`
      if (marks.has('italic')) text = `*${text}*`
      if (marks.has('strike')) text = `~~${text}~~`
      return text
    }
    if (node.type === 'hardBreak') return '\n'
    return inlineText(node.content)
  }).join('')
}

function tableRow(nodes: JsonNode[] | undefined): string {
  const cells = (nodes ?? []).map((cell) => inlineText(cell.content?.[0]?.content).replace(/\|/g, '\\|'))
  return `| ${cells.join(' | ')} |`
}

/** 一个节点摊成若干块；每块之间用空行隔开。 */
function blocksOf(node: JsonNode): string[] {
  switch (node.type) {
    case 'heading': {
      const level = typeof node.attrs?.level === 'number' ? node.attrs.level : 2
      return [`${'#'.repeat(Math.min(level, 6))} ${inlineText(node.content)}`]
    }
    case 'paragraph':
      return [inlineText(node.content)]
    case 'codeBlock': {
      const language = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
      return [`\`\`\`${language}\n${inlineText(node.content)}\n\`\`\``]
    }
    case 'blockquote':
      return [(node.content ?? []).flatMap((child) => blocksOf(child)).join('\n\n').split('\n').map((line) => `> ${line}`).join('\n')]
    case 'bulletList':
      return (node.content ?? []).flatMap((item) => blocksOf(item).join(' ').split('\n').map((line) => `- ${line}`))
    case 'orderedList':
      return (node.content ?? []).flatMap((item, index) => blocksOf(item).join(' ').split('\n').map((line) => `${String(index + 1)}. ${line}`))
    case 'taskList':
      return (node.content ?? []).flatMap((item) => {
        const checked = item.attrs?.checked === true
        return [`- [${checked ? 'x' : ' '}] ${blocksOf(item).join(' ')}`]
      })
    case 'listItem':
      return [(node.content ?? []).flatMap((child, index) => blocksOf(child)).join('\n')]
    case 'table': {
      const [head, ...body] = node.content ?? []
      const blocks: string[] = []
      if (head) {
        const columnCount = (head.content ?? []).length
        blocks.push([tableRow(head.content), `| ${Array.from({ length: columnCount }, () => '---').join(' | ')} |`].join('\n'))
      }
      for (const row of body) blocks.push(tableRow(row.content))
      return blocks
    }
    case 'image': {
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : ''
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : ''
      return src ? [`![${alt}](${src})`] : []
    }
    case 'horizontalRule':
      return ['---']
    case 'tableRow':
    case 'tableCell':
    case 'tableHeader':
      return (node.content ?? []).flatMap((child, index) => blocksOf(child))
    default:
      return node.content ? node.content.flatMap((child, index) => blocksOf(child)) : []
  }
}

/**
 * 把文档的内容 JSON 摊成 Markdown 正文。阅读页只展示，不回写。
 * 标题、段落、列表、表格、代码、图片这些常出现的块都覆盖；不认识的节点读它的子节点。
 */
export function tiptapToMarkdown(doc: TiptapJsonContent | null | undefined): string {
  if (!doc) return ''
  const root = doc as unknown as JsonNode
  return (root.content ?? [])
    .flatMap((node, index) => blocksOf(node))
    .map((block) => block.trimEnd())
    .join('\n\n')
}