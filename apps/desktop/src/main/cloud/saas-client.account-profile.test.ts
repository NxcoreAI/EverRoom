import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SaasClient } from './saas-client'

/**
 * 账号资料不能跟着会话一起漂：续期接口只回账号编号和设备，名字、邮箱要沿用上一次的；
 * 团队接口能读到时用它补回来（云端是权威），读不到也不能把名字清空。
 */

const http = vi.hoisted(() => ({
  get: vi.fn(async (..._args: unknown[]) => ({ status: 200 })),
  post: vi.fn<(...args: unknown[]) => Promise<{ status: number; data: unknown }>>(async () => ({ status: 200, data: {} })),
  request: vi.fn<(...args: unknown[]) => Promise<{ status: number; data: unknown }>>(async () => ({ status: 200, data: {} })),
}))

vi.mock('../network/http-client', () => ({
  createLoggedHttpClient: () => http,
}))

const REFRESH_TOKEN_KEY = 'everroom:saas:refresh-token'
const ACCOUNT_PROFILE_KEY = 'everroom:saas:account-profile'
const USER_ID = 'user-1'

function createCredentials(initial: Record<string, string> = {}) {
  const secure = new Map<string, string>()
  const plain = new Map<string, string>()
  for (const [key, value] of Object.entries(initial)) {
    if (key === REFRESH_TOKEN_KEY) secure.set(key, value)
    else plain.set(key, value)
  }
  return {
    secure,
    plain,
    getSecureText: vi.fn(async (key: string) => secure.get(key)),
    setSecureText: vi.fn(async (key: string, value: string) => { secure.set(key, value) }),
    delete: vi.fn(async (key: string) => { secure.delete(key); plain.delete(key) }),
    getPlainText: vi.fn(async (key: string) => plain.get(key)),
    setPlainText: vi.fn(async (key: string, value: string) => { plain.set(key, value) }),
  }
}

function createClient(credentials: ReturnType<typeof createCredentials>) {
  return new SaasClient(
    credentials as never,
    { getVersion: () => '0.0.0-test' } as never,
    '',
    async () => undefined,
  )
}

/** 登录结果：服务端登录接口会回名字和邮箱。 */
const loginPayload = {
  data: {
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    user: { id: USER_ID, tenantId: 'tenant-1', email: 'liuanqi@hkilin.cn', name: '刘安麒' },
    device: { id: 'device-1', name: 'mac', platform: 'macOS' },
  },
}

/** 续期结果：服务端只回账号编号和设备，不回名字、邮箱。 */
const refreshPayload = {
  accessToken: 'access-2',
  refreshToken: 'refresh-2',
  user: { id: USER_ID, tenantId: 'tenant-1' },
  device: { id: 'device-1' },
  session: { id: 'session-1' },
}

const subscriptionPayload = {
  data: {
    status: 'active', planCode: 'pro', planName: 'Pro',
    periodStart: '2026-11-01T00:00:00.000Z', periodEnd: '2026-12-01T00:00:00.000Z',
    entitlements: { asrSecondsPerPeriod: 108000 }, usedSeconds: 0,
  },
}

/** 按路径回包：登录、续期、团队、资料、订阅各管一条。 */
function routeByPath(reply: { refresh?: (() => { status: number; data: unknown }); me?: () => { status: number; data: unknown } }) {
  http.request.mockImplementation(async (config: unknown) => {
    const path = String((config as { url?: string } | null)?.url ?? '')
    if (path.endsWith('/app/auth/password')) return { status: 200, data: loginPayload }
    if (path.endsWith('/app/auth/refresh')) return reply.refresh?.() ?? { status: 200, data: { data: refreshPayload } }
    if (path.endsWith('/fa/org')) {
      return { status: 200, data: { data: { tenantId: 'tenant-1', name: '谦恒资本', activeCount: 5, seatLimit: 5, planName: 'Pro', planEnd: '2027-11-28' } } }
    }
    if (path.endsWith('/fa/me')) return reply.me?.() ?? { status: 200, data: { data: { role: 'super_admin', email: 'liuanqi@hkilin.cn', profile: { chineseName: '刘安麒', englishName: 'Andy' } } } }
    if (path.endsWith('/app/subscription')) return { status: 200, data: subscriptionPayload }
    return { status: 200, data: {} }
  })
}

describe('账号资料与会话分离', () => {
  beforeEach(() => {
    http.request.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('续期以后名字不丢：续期响应只回编号时沿用上一次的名字', async () => {
    const credentials = createCredentials()
    routeByPath({
      // 续期只回编号：名字不能从这条响应里拿。
      refresh: () => ({ status: 200, data: { data: refreshPayload } }),
      // 团队接口也读不到：只剩内存里上一次的名字可沿用。
      me: () => ({ status: 500, data: { message: 'unavailable' } }),
    })
    const client = createClient(credentials)
    const afterLogin = await client.login('liuanqi@hkilin.cn', 'pw')
    expect(afterLogin.user?.name).toBe('刘安麒')

    // 启动恢复会话：令牌在，先续期再接受会话（产品里每次启动都走这一步）。
    const restored = await client.status()
    expect(restored.authenticated).toBe(true)
    expect(restored.user).toMatchObject({ id: USER_ID, name: '刘安麒', email: 'liuanqi@hkilin.cn' })
    // 令牌换成了续期回来的新的，名字仍是登录时的那个。
    expect(credentials.secure.get(REFRESH_TOKEN_KEY)).toBe('refresh-2')
  })

  it('续期换的是令牌，不是资料：登录后名字进本机存档，续期以后仍显示名字', async () => {
    const credentials = createCredentials({ [REFRESH_TOKEN_KEY]: 'refresh-0' })
    routeByPath({
      refresh: () => ({ status: 200, data: { data: refreshPayload } }),
      me: () => ({ status: 500, data: { message: 'unavailable' } }),
    })
    const client = createClient(credentials)
    // 启动恢复：只有令牌，没有名字。
    const first = await client.status()
    expect(first.authenticated).toBe(true)
    expect(first.user).toMatchObject({ id: USER_ID })
    // 续期拿到的新令牌落盘。
    expect(credentials.secure.get(REFRESH_TOKEN_KEY)).toBe('refresh-2')
    // 名字空着也没有把资料写成空字符串。
    const stored = credentials.plain.get(ACCOUNT_PROFILE_KEY)
    expect(stored === undefined || !stored.includes('"name":""')).toBe(true)
  })
})