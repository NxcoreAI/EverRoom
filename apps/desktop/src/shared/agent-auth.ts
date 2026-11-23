/**
 * Agent 授权引导（飞书 lark-cli / 腾讯会议 tmeet / Notion）的桌面端共享类型。
 * 约束（feishu-notion-document-export-plan.md §7）：device code、app secret、
 * access token 只留在主进程与 CLI 自己的系统安全存储，永不过 IPC 进入渲染层。
 */

export type AgentAuthProvider = 'feishu' | 'tencent-meeting' | 'notion'

export type AgentAuthPhase = 'app_setup' | 'user_auth'

export type AgentAuthFlowStatus =
  | 'pending'
  | 'authorized'
  | 'expired'
  | 'failed'
  | 'cancelled'

export interface AgentAuthStepView {
  id: string
  title: string
  description: string | null
  action: 'open_url' | 'show_qr' | 'wait_local_result' | 'run_cli_check' | 'user_confirm' | 'open_connector_console'
  url?: string
  completed: boolean
}

export interface DesktopAgentAuthChallenge {
  id: string
  provider: AgentAuthProvider
  phase: AgentAuthPhase
  status: AgentAuthFlowStatus
  reason: string
  title: string
  verificationUrl: string | null
  steps: AgentAuthStepView[]
  /** 关联的 Agent 导出任务（恢复原操作时重新发起导出）。 */
  exportRunId: string | null
  message: string | null
  startedAt: string
  expiresAt: string | null
}

/** CLI 就绪态（飞书 / 腾讯会议共用）。 */
export interface AgentCliEnvironmentStatus {
  cliState: 'ready' | 'missing' | 'error' | 'unknown'
  cliPath: string
  appConfigured: boolean | null
  userAuthorized: boolean | null
  userName: string | null
  message: string | null
}

export interface AgentAuthEnvironmentStatus {
  feishu: AgentCliEnvironmentStatus
  /** 腾讯会议（tmeet）：OAuth 单阶段，appConfigured 恒与 cliState 同步（无自建应用步骤）。 */
  tencentMeeting: AgentCliEnvironmentStatus
  activeChallenge: DesktopAgentAuthChallenge | null
}

export interface AgentAuthStartInput {
  provider: AgentAuthProvider
  /** 省略时由控制器按授权环境自动选择（飞书：appConfigured ? user_auth : app_setup）。 */
  phase?: AgentAuthPhase
  exportRunId?: string
}

export type AgentAuthEventFrame =
  | { type: 'challenge.updated'; challenge: DesktopAgentAuthChallenge }
  | { type: 'challenge.removed'; challengeId: string }
  | { type: 'environment.changed'; status: AgentAuthEnvironmentStatus }
