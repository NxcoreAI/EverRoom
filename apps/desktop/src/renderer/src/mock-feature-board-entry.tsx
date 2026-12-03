// 临时入口：纯浏览器里只挂项目看板这一块，数据是 mock-fa-data 的虚构数据。
// 用来在不动外壳的情况下验证拖拽（侧栏和别的内容可能正被别的改动带着）。验证完删除。
import { createRoot } from 'react-dom/client'
import { useMemo } from 'react'
import '@/styles/tokens.css'
import '@/styles.css'
import './fa-workbench/styles.css'
import './fa-workbench/content/content-extra.css'

import { LocaleProvider, useLocale } from './i18n/LocaleContext'
import { ContextRoomStateProvider } from './components/context-room/ContextRoomStateProvider'
import { AccountProvider } from './state/AccountContext'
import { FaOwnershipProvider } from './fa-workbench/ownership/FaOwnershipContext'
import type { FaWorkbenchClient } from './fa-workbench/api'
import { FaWorkbenchProvider } from './fa-workbench/FaWorkbenchContext'
import { useFaLibrary, optionsOf } from './fa-workbench/content/FaLibrary'
import { listProjects, pendingByRoomOf } from './fa-workbench/content/FaProjectList'
import { ProjectsBoard } from './fa-workbench/content/general/ProjectsBoard'
import { mockFaData } from './mock-fa-data'
import type { FaSidebarView } from '../../shared/fa-workbench'

const data = mockFaData()

/** 看板只用侧栏里的“第几天”，名单给一份空的；别的接口看板不碰。 */
const sidebar: FaSidebarView = { pendingCount: 0, steps: [], projects: [], institutions: [] }
const client: FaWorkbenchClient = {
  sidebar: async () => sidebar,
  today: async () => ({ date: new Date().toISOString().slice(0, 10), timezone: 'Asia/Shanghai', single: [], batch: [], meetings: [], dueTasks: [], autoWrites: [], handled: [] }),
  project: async () => { throw new Error('看板验证页不用项目详情') },
  timeline: async () => ({ items: [] }),
  materials: async () => ({ items: [] }),
  institution: async () => { throw new Error('看板验证页不用机构档案') },
  summary: async () => ({ summary: null }),
  match: async () => ({ match: null }),
  registerProject: async () => ({}),
}

function Board() {
  const { t } = useLocale()
  const { rows } = useFaLibrary()
  const listed = useMemo(() => (rows ? listProjects(rows, optionsOf(rows), pendingByRoomOf([]), t) : []), [rows, t])
  return <ProjectsBoard projects={listed} onOpenProject={() => undefined} />
}

createRoot(document.getElementById('root')!).render(
  <LocaleProvider>
    <AccountProvider>
      <ContextRoomStateProvider>
        <FaOwnershipProvider>
          <FaWorkbenchProvider client={client} data={data}>
            <Board />
          </FaWorkbenchProvider>
        </FaOwnershipProvider>
      </ContextRoomStateProvider>
    </AccountProvider>
  </LocaleProvider>,
)