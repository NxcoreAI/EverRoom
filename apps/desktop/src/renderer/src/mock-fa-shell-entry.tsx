// 临时入口：纯浏览器里挂工作台外壳（名单一栏、设置弹窗、连接应用弹窗），验证旧页面的改版。
// 参数：?dialog=settings|connect|new-project 打开弹窗；?create=fail 让新建项目总是登记失败；?nav=rail 把名单收成窄栏；?bare=0 显示顶栏；?locale=en-US 英文；
// ?projects=2 只列前几个项目（看项目少时的排版）。
import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

import type { AgentAuthEnvironmentStatus } from '../../shared/agent-auth'
import type { FaSidebarView } from '../../shared/fa-workbench'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import { AccountProvider } from './state/AccountContext'
import { LocaleProvider } from './i18n/LocaleContext'
import i18n from './i18n/i18next'
import { withSettingsMocks } from './mock-nxcore-settings'
import zh from './i18n/locales/zh-CN/faWorkbench.json'
import en from './i18n/locales/en-US/faWorkbench.json'
import { FaSidebar, type FaNavMode } from './fa-workbench/FaSidebar'
import { FaWorkbenchProvider } from './fa-workbench/FaWorkbenchContext'
import type { FaWorkbenchClient } from './fa-workbench/api'
import { FaDialogs, openFaDialog } from './fa-workbench/dialogs/FaDialogs'
import './fa-workbench/styles.css'
import '@/styles/tokens.css'
import './styles.css'

const params = new URLSearchParams(window.location.search)
// 英文验证：界面语言存在本地存储里，进页面前先写好。
if (params.get('locale') === 'en-US') window.localStorage.setItem('everroom:locale:v1', 'en-US')
else window.localStorage.setItem('everroom:locale:v1', 'zh-CN')
// 过滤偏好引导每个服务只弹一次，验证页里直接标成已引导，免得盖住弹窗。
window.localStorage.setItem('nxcore:filter-guide:guided', JSON.stringify(['gmail', 'outlook', 'google-calendar', 'google-docs', 'notion', 'feishu', 'tencent-meeting']))

i18n.addResourceBundle('zh-CN', 'faWorkbench', zh, true, true)
i18n.addResourceBundle('en-US', 'faWorkbench', en, true, true)

const DAY = 86_400_000
const at = (daysAgo: number, hour = 9) => new Date(Date.now() - daysAgo * DAY - hour * 3_600_000).toISOString()
const projects: FaSidebarView['projects'] = [
  ['星析科技', '会后反馈与跟进', 11, 38, 'need'], ['澄石储能', '条款与谈判准备', 13, 9, 'live'], ['见山智造', '尽调与问答', 12, 17, 'alert'],
  ['拓行低空', '投资人筛选与匹配', 8, 6, 'live'], ['曜途科技', 'BP 与融资材料制作', 7, 21, 'alert'], ['青芜农业', '材料收集与核验', 5, 12, 'calm'],
  ['衡微传感', '评估与内部立项', 3, 3, 'calm'],
].map(([title, stepName, n, days, mood], index) => ({
  projectRoomId: `proj-${String(index)}`, title: title as string, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
  step: { n: n as number, name: stepName as string, gate: null, enteredAt: at(days as number), days: days as number },
  presence: { mood: mood as 'need' | 'live' | 'alert' | 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
}))

const sidebar: FaSidebarView = {
  pendingCount: 3,
  steps: Array.from({ length: 15 }, (_, index) => ({ n: index + 1, name: `环节 ${String(index + 1)}`, gate: null })),
  projects,
  institutions: [],
}

const seedCount = projects.length

const client: FaWorkbenchClient = {
  // ?projects=N 只裁剪一开始的样例项目；之后新建的项目照常列出来，和真实应用一致。
  sidebar: async () => {
    const limit = Number(params.get('projects'))
    if (!(Number.isFinite(limit) && limit > 0)) return sidebar
    const shown = sidebar.projects.filter((_, index) => index < limit || index >= seedCount)
    return shown.length === sidebar.projects.length ? sidebar : { ...sidebar, projects: shown }
  },
  today: async () => { throw new Error('mock: not mounted') },
  project: async () => { throw new Error('mock: not mounted') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('mock: not mounted') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async ({ id, title }) => {
    // 地址带 create=fail 时登记总是失败：看来出错时弹窗怎么表现。
    if (params.get('create') === 'fail') throw new Error('网关忙')
    const existing = sidebar.projects.find((item) => item.projectRoomId === id)
    if (existing) existing.title = title
    else sidebar.projects.push({
      projectRoomId: id, title, summary: null, dealId: null, dealType: null, round: null, fundingRound: null, askAmount: null, askCurrency: null,
      step: { n: 1, name: '项目获取与登记', gate: null, enteredAt: new Date().toISOString(), days: 1 },
      presence: { mood: 'calm', rank: 3, pendingInbox: 0, overdueTasks: 0, owed: 0, soonTasks: 0 },
    })
    return { id, title, kind: '项目' }
  },
}

// 设置页的 mock 和 mock-settings 共用一份；在这里再补几样：网关就绪、带名字的账号、已授权的飞书、一个 Obsidian 库。
const base = withSettingsMocks((window.nxcore ?? {}) as Record<string, unknown>, 'pro', true) as unknown as Record<string, unknown>
const agentAuth = base.agentAuth as
  | { status: () => Promise<AgentAuthEnvironmentStatus>; onEvent: (cb: (frame: unknown) => void) => () => void }
  | undefined
const vault = {
  id: 'vault-1', name: '工作笔记', path: '/Users/lin/Vaults/工作笔记', status: 'connected', noteCount: 86, attachmentCount: 12,
  updatedAt: at(0, 2), roomId: 'room-vault-1', mountedVaultId: null,
}
window.nxcore = new Proxy(base, {
  get(target, prop) {
    switch (prop) {
      case 'platform':
        return 'darwin'
      case 'gateway':
        return { status: async () => ({ state: 'ready', pid: 4242, baseUrl: 'http://127.0.0.1:8430', version: '0.1.0', message: null }) }
      // 只换 status（带名字和套餐的账号）；其余接口沿用设置页的 mock。
      // 账号信息读到之前设置页会先画登录面板，登录面板要订阅设备准入事件，不能只留 status 一个方法。
      case 'account':
        return new Proxy((target.account ?? {}) as object, {
          get(accountFace, key) {
            if (key !== 'status') return (accountFace as Record<string | symbol, unknown>)[key]
            return async () => ({
              authenticated: true,
              apiBaseUrl: 'https://api.example.com',
              user: { id: 'u1', tenantId: 't1', email: 'lin@example.com', name: '林一' },
              device: { id: 'dev-1', name: '林一的 MacBook Pro', platform: 'darwin' },
              subscription: {
                status: 'active', planCode: 'pro', planName: 'Pro 年付', periodStart: at(-120), periodEnd: at(245),
                quotaSeconds: 3_600_000, usedSeconds: 1_200_000, remainingSeconds: 2_400_000,
              },
            })
          },
        })
      case 'agentAuth':
        return {
          status: async () => {
            const next: Partial<AgentAuthEnvironmentStatus> = agentAuth ? await agentAuth.status() : {}
            return { ...next, feishu: { ...next.feishu, appConfigured: true, userAuthorized: true, userName: '李展萍' } }
          },
          onEvent: (cb: (frame: unknown) => void) => (agentAuth ? agentAuth.onEvent(cb) : () => {}),
        }
      case 'obsidian':
        return {
          list: async () => [vault],
          discover: async () => [],
          onChanged: () => () => {},
          onDiscoveryChanged: () => () => {},
          rescan: async () => {},
          disconnect: async () => {},
        }
      default:
        return target[prop as string]
    }
  },
}) as unknown as typeof window.nxcore

function Shell() {
  const [activePage, setActivePage] = useState<'home' | 'settings'>('home')
  const [navMode, setNavMode] = useState<FaNavMode>(params.get('nav') === 'rail' ? 'rail' : 'full')
  const navigate = (page: string) => {
    if (page === 'settings') { openFaDialog('settings'); return }
    if (page === 'sources') { openFaDialog('connect'); return }
    setActivePage(page === 'home' ? 'home' : 'settings')
  }
  const onToggleNav = () => setNavMode((current) => (current === 'full' ? 'rail' : 'full'))
  return (
    <div
      className="app-shell"
      data-shell="fa"
      data-fa-bare={params.get('bare') === '0' ? 'false' : 'true'}
      data-agent-open="false"
      data-agent-resizing="false"
      data-context-room-focused="false"
      data-mac-desktop="true"
      data-nav-collapsed={String(navMode !== 'full')}
      data-fa-nav={navMode}
    >
      <FaSidebar activePage={activePage} onNavigate={navigate} navMode={navMode} onToggleNav={onToggleNav} onOpenSearch={() => { console.info('mock: open search') }} />
      <main className="workspace-main">
        {params.get('bare') === '0' ? <div className="topbar" style={{ paddingLeft: 'max(var(--nav-width), 80px)' }} /> : null}
        <div style={{ padding: '48px 40px', color: 'var(--fa-ink-3)', font: '500 13px/1.6 var(--fa-mono)' }}>工作区（外壳验证页不放内容）</div>
      </main>
      <FaDialogs />
    </div>
  )
}

// 地址带 ?dialog= 时，页面画完就打开那个弹窗（和点侧栏走同一条路）。
function AutoOpen() {
  const kind = params.get('dialog')
  useEffect(() => { if (kind === 'settings' || kind === 'connect' || kind === 'new-project') openFaDialog(kind) }, [kind])
  return null
}

createRoot(document.getElementById('mock-root')!).render(
  <LocaleProvider>
    <AccountProvider>
      <ContextRoomStateProvider>
        <FaWorkbenchProvider client={client}>
          <AutoOpen />
          <Shell />
        </FaWorkbenchProvider>
      </ContextRoomStateProvider>
    </AccountProvider>
  </LocaleProvider>,
)
