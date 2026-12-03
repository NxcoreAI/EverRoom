import type { FaWorkbenchApi } from '../../../shared/fa-workbench'
import { faTimeZone } from './format'

/** registerProject 不走网关的工作台接口：它在知识库登记一个项目，新建和改名都用它。 */
export type FaWorkbenchClient = FaWorkbenchApi & {
  registerProject: (input: { id: string; title: string }) => Promise<unknown>
}

const UNAVAILABLE_MESSAGE = 'FA 工作台数据通道不可用，重启应用后生效'

/** 主进程和预加载层还是旧版本时（开发中改了代码还没重启应用），每个请求都如实报失败。 */
function unavailableClient(): FaWorkbenchClient {
  const fail = async (): Promise<never> => { throw new Error(UNAVAILABLE_MESSAGE) }
  return {
    sidebar: fail,
    today: fail,
    project: fail,
    timeline: fail,
    materials: fail,
    institution: fail,
    summary: fail,
    match: fail,
    registerProject: fail,
  }
}

/** 渲染层取 FA 工作台数据的唯一入口；"今天"按浏览器所在时区划分。 */
export function desktopFaWorkbenchClient(): FaWorkbenchClient {
  const api = window.nxcore?.faWorkbench
  const knowledge = window.nxcore?.knowledge
  if (!api || !knowledge) return unavailableClient()
  const timezone = faTimeZone()
  return {
    sidebar: () => api.sidebar(timezone),
    today: () => api.today(timezone),
    project: (roomId) => api.project(roomId, timezone),
    summary: (roomId) => api.summary(roomId),
    match: (roomId, input) => api.match(roomId, input),
    timeline: (roomId) => api.timeline(roomId, timezone),
    materials: (roomId) => api.materials(roomId),
    institution: (roomId) => api.institution(roomId, timezone),
    registerProject: async ({ id, title }) => {
      // 先在知识库登记房间和类别：名单、资料清单、对话都按这个房间编号找东西，这一步不能省。
      await knowledge.upsertRoom({ id, title, kind: '项目' })
      // 再让网关把这个项目补进内容区的新表（已有的是改简称）。这一步失败不影响登记：
      // 打开这个项目时内容区会自己补一次，网关下次启动也会补。
      const data = window.nxcore?.faData
      if (data && typeof data.registerRoom === 'function') {
        try {
          await data.registerRoom({ id, title })
        } catch {
          // 见上：登记已经成了，这里不报错。
        }
      }
    },
  }
}
