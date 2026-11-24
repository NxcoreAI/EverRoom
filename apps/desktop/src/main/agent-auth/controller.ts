import { randomUUID } from 'node:crypto'
import type {
  AgentAuthEnvironmentStatus,
  AgentAuthEventFrame,
  AgentAuthStartInput,
  AgentCliEnvironmentStatus,
  DesktopAgentAuthChallenge,
} from '../../shared/agent-auth'
import { extractVerificationUrl, LarkAuthRunner } from './lark-auth-runner'
import { NtnAuthRunner } from './ntn-auth-runner'
import { TmeetAuthRunner } from './tmeet-auth-runner'

/**
 * Agent 授权引导控制器（本地、内存态）。飞书两阶段（应用初始化 → 用户 OAuth）
 * 由本控制器驱动 CLI 子进程并在本地完成 device code 轮询；腾讯会议单阶段
 * （tmeet auth login 流式出 URL → 阻塞等扫码）；Notion 走 ntn 两步登录。
 * 应用重启后未完成的 challenge 过期作废，不复用旧 verification URL / device code（方案 §7.4）。
 * challenge 状态不落 Gateway 数据库；device code 不过 IPC。
 */

const CHALLENGE_TTL_MS = 30 * 60_000

/** 走 CLI 本地授权的 provider（飞书 / 腾讯会议）。 */
type CliAuthProvider = 'feishu' | 'tencent-meeting'

export interface AgentAuthEnvironment {
  environment?: NodeJS.ProcessEnv
  onEvent?: (frame: AgentAuthEventFrame) => void
  /** verificationUrl 首次出现时自动打开系统浏览器（数据源卡片点击后直达授权页）。 */
  onVerificationUrl?: (url: string) => void
  /** 非 token 状态的加密持久化（B-8）：重启后恢复为过期卡片，可一键重新发起。 */
  persist?: {
    save(state: string): void
    load(): string | null
    clear(): void
  }
}

export class AgentAuthController {
  private readonly listeners = new Set<(frame: AgentAuthEventFrame) => void>()
  private challenge: DesktopAgentAuthChallenge | null = null
  private deviceCode: string | null = null
  private activeRequestId: string | null = null
  private activeTmeetRequestId: string | null = null
  private activeNtnRequestId: string | null = null
  private environmentCache: AgentAuthEnvironmentStatus['feishu'] | null = null

  constructor(
    private readonly runner: LarkAuthRunner,
    private readonly options: AgentAuthEnvironment = {},
    private readonly ntn?: NtnAuthRunner | null,
    private readonly tmeet?: TmeetAuthRunner | null,
  ) {
    this.restorePersistedChallenge()
  }

  /** 重启恢复（§7.4）：只恢复未完成的过期卡片；已完成的授权在钥匙串里，不弹卡。 */
  private restorePersistedChallenge(): void {
    const raw = this.options.persist?.load()
    if (!raw) return
    try {
      const saved = JSON.parse(raw) as Partial<DesktopAgentAuthChallenge>
      if (!saved.id || !saved.provider) {
        this.options.persist?.clear()
        return
      }
      // 历史遗留：授权成功/取消的记录没有恢复价值，直接清掉。
      if (saved.status === 'authorized' || saved.status === 'cancelled') {
        this.options.persist?.clear()
        return
      }
      this.challenge = {
        id: saved.id,
        provider: saved.provider,
        phase: saved.phase === 'app_setup' ? 'app_setup' : 'user_auth',
        status: 'expired',
        reason: typeof saved.reason === 'string' ? saved.reason : 'not_connected',
        title: typeof saved.title === 'string' ? saved.title : '重新发起授权',
        verificationUrl: null,
        steps: Array.isArray(saved.steps) ? saved.steps : [],
        exportRunId: typeof saved.exportRunId === 'string' ? saved.exportRunId : null,
        message: '应用重启，授权流程未完成；点击重新发起授权继续',
        startedAt: typeof saved.startedAt === 'string' ? saved.startedAt : new Date().toISOString(),
        expiresAt: null,
      }
      // 恢复后立即核对钥匙串真实状态：凭据其实已可用（如上次授权成功但状态
      // 未写回、或用户在应用外完成授权）→ 静默撤掉过期卡，不打扰用户。
      void this.dismissRestoredChallengeIfAuthorized(this.challenge.id, this.challenge.provider)
    } catch {
      this.options.persist?.clear()
    }
  }

  private async dismissRestoredChallengeIfAuthorized(challengeId: string, provider: CliAuthProvider | 'notion'): Promise<void> {
    try {
      let authorized = false
      if (provider === 'feishu') {
        const status = await this.runner.authStatus()
        authorized = status.userAuthorized === true
      } else if (provider === 'tencent-meeting') {
        const status = await this.tmeet?.authStatus()
        authorized = status?.userAuthorized === true
      } else if (this.ntn) {
        const status = await this.ntn.whoami()
        authorized = status.authenticated
      }
      if (!authorized) return
      // 仅当这张卡未被用户新发起的流程替换时才撤。
      if (this.challenge?.id !== challengeId || this.challenge.status !== 'expired') return
      this.challenge = null
      this.options.persist?.clear()
      this.emit({ type: 'challenge.removed', challengeId })
    } catch {
      // 真实状态检查失败时保留过期卡（用户可手动重新发起或关闭）。
    }
  }

  private persistChallenge(): void {
    const persist = this.options.persist
    if (!persist) return
    if (!this.challenge) {
      persist.clear()
      return
    }
    // 授权成功/已取消不再落盘：凭据在系统钥匙串，重启后不该再弹任何引导卡。
    if (this.challenge.status === 'authorized' || this.challenge.status === 'cancelled') {
      persist.clear()
      return
    }
    // 只持久化非 token 状态：verificationUrl 与 device code 不落盘。
    const { verificationUrl: _url, ...rest } = this.challenge
    persist.save(JSON.stringify(rest))
  }

  onEvent(listener: (frame: AgentAuthEventFrame) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  gatewayEnvironment(): Record<string, string> {
    return {
      ...this.runner.gatewayEnvironment(),
      ...(this.ntn ? this.ntn.gatewayEnvironment() : {}),
      ...(this.tmeet ? this.tmeet.gatewayEnvironment() : {}),
    }
  }

  async status(): Promise<AgentAuthEnvironmentStatus> {
    const feishu = await this.feishuEnvironment()
    this.environmentCache = feishu
    return { feishu, tencentMeeting: await this.tencentMeetingEnvironment(), activeChallenge: this.currentChallenge() }
  }

  async start(input: AgentAuthStartInput): Promise<DesktopAgentAuthChallenge> {
    if (this.challenge && this.challenge.status === 'pending') {
      throw new Error('已有进行中的授权流程，请先完成或取消。')
    }
    if (input.provider === 'feishu') {
      const version = await this.runner.version()
      if (!version) throw new Error('lark-cli 不可用，请先通过产品更新修复导出环境。')
      const phase = input.phase ?? (await this.detectFeishuPhase())
      return phase === 'app_setup'
        ? this.startFeishuAppSetup(input.exportRunId ?? null)
        : this.startFeishuUserAuth(input.exportRunId ?? null)
    }
    // 腾讯会议（tmeet）：单阶段 OAuth 扫码，CLI 流式输出授权链接后阻塞等待。
    if (input.provider === 'tencent-meeting') {
      if (!this.tmeet) throw new Error('当前平台不支持腾讯会议接入（tmeet 未随发行包预装）。')
      const version = await this.tmeet.version()
      if (!version) throw new Error('tmeet 不可用，请先通过产品更新修复接入环境。')
      // tmeet 已登录时再调 auth login 会直接报错（user has been login）：
      // 先查状态短路，直接给一张"已授权"卡，不再发起登录。
      const status = await this.tmeet.authStatus().catch(() => null)
      if (status?.userAuthorized) {
        const challenge = this.beginChallenge({
          provider: 'tencent-meeting',
          phase: 'user_auth',
          reason: 'not_connected',
          title: '授权腾讯会议账号',
          exportRunId: input.exportRunId ?? null,
          steps: [
            {
              id: 'open-browser',
              title: '打开授权页面，扫码登录腾讯会议并同意授权',
              description: '仅申请读取会议录制、纪要与参会记录所需权限',
              action: 'open_url',
              completed: true,
            },
            {
              id: 'wait-local',
              title: '本地等待授权完成',
              description: '凭据由 tmeet 加密保存在本机，不经过 EverRoom 服务端',
              action: 'wait_local_result',
              completed: true,
            },
          ],
        })
        this.updateChallenge({
          status: 'authorized',
          message: `${status.userName ? `以授权账号：${status.userName}，` : ''}腾讯会议数据源已连接`,
        })
        void this.status().then(() => undefined)
        return this.currentChallenge() ?? challenge
      }
      return this.startTencentMeetingLogin(input.exportRunId ?? null)
    }
    // Notion（macOS）：走官方 ntn CLI 两步登录（--no-browser 出 URL+校验码 → poll 等待）。
    if (!this.ntn) throw new Error('当前平台不支持 Notion 导出（ntn 仅随 macOS 发行）。')
    return this.startNotionLogin(input.exportRunId ?? null)
  }

  cancel(challengeId?: string): DesktopAgentAuthChallenge | null {
    if (!this.challenge) return null
    if (challengeId && this.challenge.id !== challengeId) return this.currentChallenge()
    if (this.activeRequestId) this.runner.cancel(this.activeRequestId)
    if (this.activeTmeetRequestId && this.tmeet) this.tmeet.cancel(this.activeTmeetRequestId)
    if (this.activeNtnRequestId && this.ntn) this.ntn.cancel(this.activeNtnRequestId)
    this.updateChallenge({ status: 'cancelled', message: '用户取消了授权' })
    const removed = this.challenge
    this.challenge = null
    this.deviceCode = null
    this.activeRequestId = null
    this.activeTmeetRequestId = null
    this.activeNtnRequestId = null
    this.options.persist?.clear()
    this.emit({ type: 'challenge.removed', challengeId: removed.id })
    return null
  }

  /** phase 省略时的阶段自动选择：应用已配置直接进用户授权，否则先走应用初始化。 */
  private async detectFeishuPhase(): Promise<'app_setup' | 'user_auth'> {
    try {
      const status = await this.runner.authStatus()
      return status.appConfigured ? 'user_auth' : 'app_setup'
    } catch {
      // 状态探测失败按未配置走两阶段引导，用户可在卡片上重试。
      return 'app_setup'
    }
  }

  /** 断开 CLI 本地授权的连接（飞书 / 腾讯会议）：清除本机凭据，撤掉关联授权卡，返回最新环境状态。 */
  async disconnect(provider: CliAuthProvider): Promise<AgentAuthEnvironmentStatus> {
    if (this.challenge?.provider === provider) this.cancel(this.challenge.id)
    if (provider === 'feishu') {
      const outcome = await this.runner.authLogout()
      if (outcome.code !== 0) {
        throw new Error(outcome.stderr.trim() || `lark-cli auth logout 退出码 ${String(outcome.code)}`)
      }
      return this.status()
    }
    if (!this.tmeet) throw new Error('当前平台不支持腾讯会议接入（tmeet 未随发行包预装）。')
    const outcome = await this.tmeet.authLogout()
    if (outcome.code !== 0) {
      throw new Error(outcome.stderr.trim() || `tmeet auth logout 退出码 ${String(outcome.code)}`)
    }
    return this.status()
  }

  /** 重新检查授权状态（授权完成后卡片刷新；对 feishu 走真实 auth status）。 */
  async resume(challengeId: string): Promise<DesktopAgentAuthChallenge | null> {
    if (!this.challenge || this.challenge.id !== challengeId) return this.currentChallenge()
    if (this.challenge.provider === 'tencent-meeting' && this.tmeet) {
      try {
        const status = await this.tmeet.authStatus()
        if (status.userAuthorized) {
          this.updateChallenge({
            status: 'authorized',
            message: `${status.userName ? `以授权账号：${status.userName}，` : ''}腾讯会议数据源已连接`,
            verificationUrl: null,
            steps: this.challenge.steps.map((step) => ({ ...step, completed: true })),
          })
          void this.status().then(() => undefined)
          return this.currentChallenge()
        }
      } catch (error) {
        this.updateChallenge({
          message: `状态检查失败：${error instanceof Error ? error.message : String(error)}`,
        })
      }
      return this.currentChallenge()
    }
    if (this.challenge.provider === 'feishu') {
      try {
        const status = await this.runner.authStatus()
        if (this.challenge.phase === 'app_setup' && status.appConfigured) {
          this.updateChallenge({
            status: 'authorized',
            message: '飞书应用已配置，继续进行用户授权',
            steps: this.challenge.steps.map((step) => ({ ...step, completed: true })),
          })
          // 应用配置完成后，用户授权是下一个独立阶段。
          return this.startFeishuUserAuth(this.challenge.exportRunId)
        }
        if (this.challenge.phase === 'user_auth' && status.userAuthorized) {
          // 授权完成后卡片保留在会话流中显示"已授权"状态（用户手动关闭或下次
          // 授权开始时才移除），不自动消失。
          this.updateChallenge({
            status: 'authorized',
            message: `${status.userName ? `以授权账号：${status.userName}，` : ''}导出将自动继续`,
            verificationUrl: null,
            steps: this.challenge.steps.map((step) => ({ ...step, completed: true })),
          })
          this.deviceCode = null
          void this.status().then(() => undefined)
          return this.currentChallenge()
        }
      } catch (error) {
        this.updateChallenge({
          message: `状态检查失败：${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    if (this.challenge.provider === 'notion' && this.ntn) {
      try {
        const status = await this.ntn.whoami()
        if (status.authenticated) {
          this.updateChallenge({
            status: 'authorized',
            message: `${status.userName ? `以授权账号：${status.userName}，` : ''}导出将自动继续`,
            verificationUrl: null,
            steps: this.challenge.steps.map((step) => ({ ...step, completed: true })),
          })
        }
      } catch (error) {
        this.updateChallenge({
          message: `状态检查失败：${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    return this.currentChallenge()
  }

  shutdown(): void {
    this.runner.shutdown()
    this.ntn?.shutdown()
    this.tmeet?.shutdown()
    this.listeners.clear()
  }

  private startFeishuAppSetup(exportRunId: string | null): DesktopAgentAuthChallenge {
    const requestId = this.runner.newRequestId('lark-config')
    this.activeRequestId = requestId
    const challenge = this.beginChallenge({
      provider: 'feishu',
      phase: 'app_setup',
      reason: 'app_setup_required',
      title: '创建并配置自己的飞书应用',
      exportRunId,
      steps: [
        {
          id: 'open-browser',
          title: '在浏览器中完成应用创建与权限配置',
          description: '点击 CLI 返回的引导链接，按页面提示创建应用',
          action: 'open_url',
          completed: false,
        },
        {
          id: 'wait-local',
          title: '等待本地 CLI 接收配置结果',
          description: '凭据将写入本机系统安全存储，不经过 EverRoom 服务端',
          action: 'wait_local_result',
          completed: false,
        },
      ],
    })
    void this.runner.configInitNew(requestId, (chunk) => {
      const url = extractVerificationUrl(chunk)
      if (url && this.challenge?.id === challenge.id && !this.challenge.verificationUrl) {
        this.updateChallenge({
          verificationUrl: url,
          steps: this.challenge.steps.map((step) => (
            step.id === 'open-browser' ? { ...step, url, completed: true } : step
          )),
        })
      }
    }).then(() => {
      if (this.challenge?.id !== challenge.id) return
      this.activeRequestId = null
      // CLI 成功返回即应用已配置；进入用户授权阶段。
      void this.resume(challenge.id)
    }).catch((error: unknown) => {
      if (this.challenge?.id !== challenge.id) return
      this.activeRequestId = null
      this.updateChallenge({
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      })
    })
    return challenge
  }

  private startFeishuUserAuth(exportRunId: string | null): DesktopAgentAuthChallenge {
    const challenge = this.beginChallenge({
      provider: 'feishu',
      phase: 'user_auth',
      reason: 'not_connected',
      title: '授权飞书账号',
      exportRunId,
      steps: [
        {
          id: 'open-browser',
          title: '打开授权页面，扫码或登录并同意最小权限',
          description: '仅申请文档写入所需权限（docs、drive 域）',
          action: 'open_url',
          completed: false,
        },
        {
          id: 'wait-local',
          title: '本地轮询授权结果',
          description: null,
          action: 'wait_local_result',
          completed: false,
        },
      ],
    })
    const noWaitId = this.runner.newRequestId('lark-login')
    this.activeRequestId = noWaitId
    void this.runner.authLoginNoWait(noWaitId)
      .then((result) => {
        if (this.challenge?.id !== challenge.id) return null
        if (!result.deviceCode) {
          this.updateChallenge({
            status: 'failed',
            message: 'lark-cli 未返回 device code，无法继续授权',
          })
          return null
        }
        this.deviceCode = result.deviceCode
        this.updateChallenge({
          verificationUrl: result.verificationUrl,
          steps: this.challenge.steps.map((step) => (
            step.id === 'open-browser' && result.verificationUrl
              ? { ...step, url: result.verificationUrl }
              : step
          )),
        })
        const pollId = this.runner.newRequestId('lark-poll')
        this.activeRequestId = pollId
        return this.runner.authLoginPoll(pollId, result.deviceCode)
      })
      .then((outcome) => {
        if (!outcome || this.challenge?.id !== challenge.id) return
        this.activeRequestId = null
        if (outcome.code === 0) {
          void this.resume(challenge.id)
        } else {
          this.updateChallenge({
            status: 'failed',
            message: outcome.stderr.trim() || '授权未完成（超时或被拒绝）',
          })
        }
      })
      .catch((error: unknown) => {
        if (this.challenge?.id !== challenge.id) return
        this.activeRequestId = null
        this.updateChallenge({
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    return challenge
  }

  /** 腾讯会议单阶段登录：tmeet auth login --no-browser 流式输出授权 URL → 卡片
   * 展示 + 自动拉起浏览器 → CLI 阻塞轮询扫码结果，进程 exit 0 即成功。 */
  private startTencentMeetingLogin(exportRunId: string | null): DesktopAgentAuthChallenge {
    const challenge = this.beginChallenge({
      provider: 'tencent-meeting',
      phase: 'user_auth',
      reason: 'not_connected',
      title: '授权腾讯会议账号',
      exportRunId,
      steps: [
        {
          id: 'open-browser',
          title: '打开授权页面，扫码登录腾讯会议并同意授权',
          description: '仅申请读取会议录制、纪要与参会记录所需权限',
          action: 'open_url',
          completed: false,
        },
        {
          id: 'wait-local',
          title: '本地等待授权完成',
          description: '凭据由 tmeet 加密保存在本机，不经过 EverRoom 服务端',
          action: 'wait_local_result',
          completed: false,
        },
      ],
    })
    const requestId = this.tmeet!.newRequestId('tmeet-login')
    this.activeTmeetRequestId = requestId
    void this.tmeet!.authLogin(requestId, (chunk) => {
      const url = extractVerificationUrl(chunk)
      if (url && this.challenge?.id === challenge.id && !this.challenge.verificationUrl) {
        this.updateChallenge({
          verificationUrl: url,
          steps: this.challenge.steps.map((step) => (
            step.id === 'open-browser' ? { ...step, url, completed: true } : step
          )),
        })
      }
    }).then((outcome) => {
      if (this.challenge?.id !== challenge.id) return
      this.activeTmeetRequestId = null
      if (outcome.code === 0) {
        void this.resume(challenge.id)
      } else {
        this.updateChallenge({
          status: 'failed',
          message: outcome.stderr.trim() || outcome.stdout.trim().split('\n').pop() || '授权未完成（超时或被拒绝）',
        })
      }
    }).catch((error: unknown) => {
      if (this.challenge?.id !== challenge.id) return
      this.activeTmeetRequestId = null
      this.updateChallenge({
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      })
    })
    return challenge
  }

  private async tencentMeetingEnvironment(): Promise<AgentCliEnvironmentStatus> {
    if (!this.tmeet) {
      return {
        cliState: 'missing',
        cliPath: 'tmeet',
        appConfigured: null,
        userAuthorized: null,
        userName: null,
        message: 'tmeet 未随当前平台发行（腾讯会议接入不可用）',
      }
    }
    const cliPath = this.tmeet.gatewayEnvironment().NXCORE_TMEET_CLI_PATH ?? 'tmeet'
    const version = await this.tmeet.version()
    if (!version) {
      return {
        cliState: 'missing',
        cliPath,
        appConfigured: false,
        userAuthorized: false,
        userName: null,
        message: 'tmeet 未随产品预装或不可用（接入环境未就绪）',
      }
    }
    try {
      const status = await this.tmeet.authStatus()
      return {
        cliState: 'ready',
        cliPath,
        // tmeet 无自建应用步骤：CLI 可用即视为"应用已配置"。
        appConfigured: true,
        userAuthorized: status.userAuthorized,
        userName: status.userName,
        message: null,
      }
    } catch (error) {
      return {
        cliState: 'error',
        cliPath,
        appConfigured: true,
        userAuthorized: false,
        userName: null,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  /** Notion 两步登录：--no-browser 出 URL+校验码 → 卡片展示 → poll 等待浏览器确认。 */
  private startNotionLogin(exportRunId: string | null): DesktopAgentAuthChallenge {
    const challenge = this.beginChallenge({
      provider: 'notion',
      phase: 'user_auth',
      reason: 'not_connected',
      title: '登录 Notion 账号',
      exportRunId,
      steps: [
        {
          id: 'open-browser',
          title: '打开授权页面并确认校验码一致',
          description: '浏览器页面会显示同样的校验码，确认一致后再授权',
          action: 'open_url',
          completed: false,
        },
        {
          id: 'wait-local',
          title: '本地等待授权完成',
          description: '凭据由官方 ntn CLI 存入系统钥匙串，不经过 EverRoom 服务端',
          action: 'wait_local_result',
          completed: false,
        },
      ],
    })
    void this.ntn!.loginNoBrowser()
      .then((result) => {
        if (this.challenge?.id !== challenge.id) return
        this.updateChallenge({
          verificationUrl: result.verificationUrl,
          steps: this.challenge.steps.map((step) => (
            step.id === 'open-browser'
              ? {
                ...step,
                url: result.verificationUrl ?? undefined,
                description: result.verificationCode
                  ? `校验码：${result.verificationCode}（请与浏览器页面显示一致）`
                  : step.description,
              }
              : step
          )),
        })
        const pollId = this.ntn!.newRequestId('ntn-poll')
        this.activeNtnRequestId = pollId
        return this.ntn!.loginPoll(pollId)
      })
      .then((outcome) => {
        if (!outcome || this.challenge?.id !== challenge.id) return
        this.activeNtnRequestId = null
        if (outcome.code === 0) {
          void this.resume(challenge.id)
        } else {
          this.updateChallenge({
            status: 'failed',
            message: outcome.stderr.trim().split('\n')[0] || 'Notion 授权未完成（超时或被拒绝）',
          })
        }
      })
      .catch((error: unknown) => {
        if (this.challenge?.id !== challenge.id) return
        this.activeNtnRequestId = null
        this.updateChallenge({
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
        })
      })
    return challenge
  }

  private beginChallenge(input: {
    provider: DesktopAgentAuthChallenge['provider']
    phase: DesktopAgentAuthChallenge['phase']
    reason: string
    title: string
    exportRunId: string | null
    steps: DesktopAgentAuthChallenge['steps']
  }): DesktopAgentAuthChallenge {
    const startedAt = new Date()
    this.challenge = {
      id: `agent-auth-${randomUUID()}`,
      provider: input.provider,
      phase: input.phase,
      status: 'pending',
      reason: input.reason,
      title: input.title,
      verificationUrl: null,
      steps: input.steps,
      exportRunId: input.exportRunId,
      message: null,
      startedAt: startedAt.toISOString(),
      expiresAt: new Date(startedAt.getTime() + CHALLENGE_TTL_MS).toISOString(),
    }
    this.persistChallenge()
    this.emitChallenge()
    return this.challenge
  }

  private updateChallenge(patch: Partial<DesktopAgentAuthChallenge>): void {
    if (!this.challenge) return
    // 授权链接首次出现时自动拉起系统浏览器（每阶段一次；卡片上链接/二维码保留作后备）。
    const url = patch.verificationUrl
    if (typeof url === 'string' && url && !this.challenge.verificationUrl) {
      this.options.onVerificationUrl?.(url)
    }
    this.challenge = { ...this.challenge, ...patch }
    this.persistChallenge()
    this.emitChallenge()
  }

  private currentChallenge(): DesktopAgentAuthChallenge | null {
    if (!this.challenge) return null
    if (this.challenge.expiresAt && Date.now() > Date.parse(this.challenge.expiresAt)
      && this.challenge.status === 'pending') {
      if (this.activeRequestId) this.runner.cancel(this.activeRequestId)
      if (this.activeTmeetRequestId && this.tmeet) this.tmeet.cancel(this.activeTmeetRequestId)
      this.challenge = { ...this.challenge, status: 'expired', message: '授权流程已过期，请重新发起' }
      this.emitChallenge()
    }
    return this.challenge
  }

  private async feishuEnvironment(): Promise<AgentAuthEnvironmentStatus['feishu']> {
    const cliPath = this.runner.gatewayEnvironment().NXCORE_LARK_CLI_PATH ?? 'lark-cli'
    const version = await this.runner.version()
    if (!version) {
      return {
        cliState: 'missing',
        cliPath,
        appConfigured: null,
        userAuthorized: null,
        userName: null,
        message: 'lark-cli 未随产品预装或不可用（导出环境未就绪）',
      }
    }
    try {
      const status = await this.runner.authStatus()
      return {
        cliState: 'ready',
        cliPath,
        appConfigured: status.appConfigured,
        userAuthorized: status.userAuthorized,
        userName: status.userName,
        message: null,
      }
    } catch (error) {
      return {
        cliState: 'error',
        cliPath,
        appConfigured: null,
        userAuthorized: null,
        userName: null,
        message: error instanceof Error ? error.message : String(error),
      }
    }
  }

  private emitChallenge(): void {
    if (this.challenge) this.emit({ type: 'challenge.updated', challenge: this.challenge })
  }

  private emit(frame: AgentAuthEventFrame): void {
    for (const listener of this.listeners) listener(frame)
    this.options.onEvent?.(frame)
  }
}
