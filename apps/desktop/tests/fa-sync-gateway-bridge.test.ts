import { describe, expect, it, vi } from 'vitest'

import { FaSyncGatewayBridge } from '../src/main/gateway/fa-sync-gateway-bridge'
import type { GatewayConnection, GatewaySupervisor } from '../src/main/gateway/gateway-supervisor'

/**
 * 网关约定：带信封的接口回 { data: ... }，Web 端 request() 已经剥掉一层。
 * 这里钉住“每层只剥一次”：多剥一层会让 ownership 变成 undefined，界面读 canUse 直接崩。
 */
const connection: GatewayConnection = { baseUrl: 'http://127.0.0.1:1', token: 'token', pid: 1, version: '0.1.0' }
const supervisor = { ensureConnection: async () => connection } as unknown as GatewaySupervisor

function bridgeWith(payload: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)
  return { bridge: new FaSyncGatewayBridge(supervisor), fetchMock }
}

const ownership = { state: 'mine', ownerUserId: 'u1', userId: 'u1', canUse: true }

describe('FaSyncGatewayBridge 解包', () => {
  it('ownership 拿到的就是 data 里的归属对象', async () => {
    const { bridge, fetchMock } = bridgeWith({ data: ownership })
    await expect(bridge.ownership()).resolves.toEqual(ownership)
    expect(fetchMock.mock.calls[0]?.[0]).toContain('/v1/fa/account/ownership')
  })

  it('setAccount 拿到的就是 data 里的归属对象', async () => {
    const { bridge } = bridgeWith({ data: ownership })
    await expect(bridge.setAccount('u1')).resolves.toEqual(ownership)
  })

  it('run 拿到的就是 data 里的同步结果', async () => {
    const { bridge } = bridgeWith({ data: { pushed: 1, failed: 0, pulled: 2 } })
    await expect(bridge.run()).resolves.toEqual({ pushed: 1, failed: 0, pulled: 2 })
  })

  it('status 是没有信封的平铺对象', async () => {
    const status = { connected: true, pending: 0, failed: 0, lastFullSyncAt: null, resources: [] }
    const { bridge } = bridgeWith(status)
    await expect(bridge.status()).resolves.toEqual(status)
  })
})