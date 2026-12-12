import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const renderer = fileURLToPath(new URL('../src/renderer/src/', import.meta.url))

// 这几处样式各自放在自己的文件里，类名一律 fa- 前缀。组件里写了、样式里没有对应规则的类名，
// 页面不会报错，只会悄悄少掉一条规则。2026-11-27 名单一栏就因为容器类名写错，底栏没有贴底。
const COMPONENTS = [
  'fa-workbench/FaSidebar.tsx',
  'fa-workbench/FaSidebarNav.tsx',
  'fa-workbench/dialogs/FaDialog.tsx',
  'components/pages/sources/ConnectDialogBar.tsx',
  'components/pages/sources/ConnectGrid.tsx',
  'components/pages/SourcesPage.tsx',
]
const STYLES = ['fa-workbench/sidebar.css', 'fa-workbench/dialogs/styles.css', 'fa-workbench/styles.css']

const read = (file: string) => readFileSync(join(renderer, file), 'utf8')

/** 组件里写死的类名。只有 fa- 前缀的是这几次新写的，逐个核对。 */
function faClasses(source: string): Set<string> {
  const used = new Set<string>()
  for (const match of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{([^}]*)\})/g)) {
    for (const name of (match[1] ?? match[2] ?? match[3] ?? '').match(/[a-zA-Z][\w-]*/g) ?? []) {
      if (name.startsWith('fa-')) used.add(name)
    }
  }
  return used
}

/** 某个选择器的每条规则体。只看单条选择器的规则，不看注释。 */
function cssBlocks(source: string, selector: string): string[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((match) => match[1]!.trim() === selector).map((match) => match[2]!)
}

/** 样式里某个选择器的 z-index（只看单条选择器的规则，不看注释）。 */
function zIndexOf(source: string, selector: string): number | null {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (match[1]!.trim() !== selector) continue
    const value = match[2]!.match(/(?:^|;)\s*z-index:\s*(\d+)/)
    if (value) return Number(value[1])
  }
  return null
}

describe('名单一栏和两个弹窗的样式', () => {
  it('组件里用到的每个 fa- 类名，样式文件里都有对应的规则', () => {
    const defined = new Set(STYLES.flatMap((file) => [...read(file).matchAll(/\.([a-zA-Z][\w-]*)/g)].map((match) => match[1]!)))
    const missing = COMPONENTS.flatMap((file) => [...faClasses(read(file))].filter((name) => !defined.has(name)).map((name) => `${file}: ${name}`))
    expect(missing).toEqual([])
  })

  it('FA 外壳的列宽变量不互相引用，第三列固定为 0', () => {
    // 2026-12-10：--nav-width 读 --fa-sidebar、--fa-sidebar 又读 --nav-width，浏览器按循环处理，
    // 两个变量都算不出来。网格退回 220 + 360 去分窗口宽度，右边多出一条没有内容的空列，
    // 对话卡离窗口边越来越远。变量只能单向引用；FA 没有右侧面板，第三列恒为 0。
    const sidebarCss = read('fa-workbench/sidebar.css')
    const shellBlock = cssBlocks(sidebarCss, ".app-shell[data-shell='fa']")
      .map((body) => body.match(/(?:^|;)\s*--nav-width:\s*([^;]+)/)?.[1]?.trim())
      .filter(Boolean)
    expect(shellBlock.length).toBeGreaterThan(0)
    for (const value of shellBlock) expect(value).not.toContain('--fa-sidebar')

    const workbenchCss = read('fa-workbench/styles.css')
    expect(workbenchCss).toContain('grid-template-columns: var(--nav-width) minmax(0, 1fr) 0;')
    expect(sidebarCss).not.toMatch(/\[data-shell='fa'\][^{]*\{[^}]*grid-template-columns[^;]*--agent-width/)
  })

  it('弹窗排在遮罩上面；从弹窗里打开、挂在窗口上的几层排在弹窗上面', () => {
    const css = read('fa-workbench/dialogs/styles.css')
    const list = read('fa-workbench/dialogs/FaDialog.tsx').match(/FA_DIALOG_PORTAL_NESTED = \[([^\]]*)\]/)?.[1] ?? ''
    const nested = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]!)
    expect(nested.length).toBeGreaterThan(0)
    const scrim = zIndexOf(css, '.fa-dlg-overlay')
    const dialog = zIndexOf(css, '.fa-dlg')
    // 2026-11-27 之前弹窗没有设层次，被自己的遮罩盖住，整个弹窗发灰；挂在窗口上的里层被遮罩压住，鼠标点不到。
    expect(scrim).not.toBeNull()
    expect(dialog).not.toBeNull()
    expect(dialog!).toBeGreaterThan(scrim!)
    for (const selector of nested) {
      const raised = zIndexOf(css, `body:has(.fa-dlg) ${selector}`)
      expect(raised, selector).not.toBeNull()
      expect(raised!, selector).toBeGreaterThan(dialog!)
    }
  })
})
