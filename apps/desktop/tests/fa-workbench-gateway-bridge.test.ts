import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FaWorkbenchGatewayBridge, isFaWorkbenchRoomId } from '../src/main/gateway/fa-workbench-gateway-bridge'
import type { GatewayConnection, GatewaySupervisor } from '../src/main/gateway/gateway-supervisor'

const servers: Array<ReturnType<typeof createServer>> = []

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return (server.address() as AddressInfo).port
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
  const index = servers.indexOf(server)
  if (index >= 0) servers.splice(index, 1)
}

function json(response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  response.end(JSON.stringify(value))
}

function connection(port: number, version: string): GatewayConnection {
  return {
    pid: 1,
    baseUrl: `http://127.0.0.1:${String(port)}`,
    token: 'test-token',
    version,
  }
}

function supervisorOf(connection: GatewayConnection, recoverConnection = vi.fn(async () => connection)): GatewaySupervisor {
  return {
    ensureConnection: async () => connection,
    recoverConnection,
  } as unknown as GatewaySupervisor
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
})

describe('FaWorkbenchGatewayBridge requests', () => {
  it('六个只读请求带上令牌和时区，路径指向 fa-workbench 接口', async () => {
    const seen: Array<{ url: string; authorization: string | undefined }> = []
    const server = createServer((request, response) => {
      seen.push({ url: request.url ?? '', authorization: request.headers.authorization })
      json(response, 200, { path: request.url })
    })
    const bridge = new FaWorkbenchGatewayBridge(supervisorOf(connection(await listen(server), 'current')))

    await bridge.sidebar('Asia/Shanghai')
    await bridge.today()
    await bridge.project('proj 1', 'Asia/Shanghai')
    await bridge.timeline('proj 1')
    await bridge.materials('proj 1')
    await bridge.institution('inst/1')

    expect(seen).toEqual([
      { url: '/v1/fa-workbench/sidebar?timezone=Asia%2FShanghai', authorization: 'Bearer test-token' },
      { url: '/v1/fa-workbench/today', authorization: 'Bearer test-token' },
      { url: '/v1/fa-workbench/projects/proj%201?timezone=Asia%2FShanghai', authorization: 'Bearer test-token' },
      { url: '/v1/fa-workbench/projects/proj%201/timeline', authorization: 'Bearer test-token' },
      { url: '/v1/fa-workbench/projects/proj%201/materials', authorization: 'Bearer test-token' },
      { url: '/v1/fa-workbench/institutions/inst%2F1', authorization: 'Bearer test-token' },
    ])
  })

  it('领域错误原样带出原因（项目不存在）', async () => {
    const server = createServer((_request, response) => json(response, 404, { error: 'project_room_not_found:nope' }))
    const bridge = new FaWorkbenchGatewayBridge(supervisorOf(connection(await listen(server), 'current')))

    await expect(bridge.project('nope')).rejects.toThrow('project_room_not_found:nope')
  })

  it('HTTP 错误不触发连接恢复', async () => {
    const server = createServer((_request, response) => json(response, 503, { message: 'FA 工作台繁忙' }))
    const recoverConnection = vi.fn()
    const bridge = new FaWorkbenchGatewayBridge(supervisorOf(connection(await listen(server), 'current'), recoverConnection))

    await expect(bridge.today()).rejects.toThrow('FA 工作台繁忙')
    expect(recoverConnection).not.toHaveBeenCalled()
  })

  it('网关重启后刷新失效的连接并重试一次', async () => {
    const staleConnection = connection(await listen(createServer()), 'old')
    const recoveredRequests: string[] = []
    const recoveredServer = createServer((request, response) => {
      recoveredRequests.push(request.url ?? '')
      json(response, 200, { pendingCount: 0, projects: [], institutions: [] })
    })
    const recoveredConnection = connection(await listen(recoveredServer), 'new')
    const recoverConnection = vi.fn(async () => recoveredConnection)
    const supervisor = {
      ensureConnection: async () => staleConnection,
      recoverConnection,
    } as unknown as GatewaySupervisor
    await close(servers[0]!)

    await expect(new FaWorkbenchGatewayBridge(supervisor).sidebar()).resolves.toEqual({
      pendingCount: 0,
      projects: [],
      institutions: [],
    })
    expect(recoverConnection).toHaveBeenCalledOnce()
    expect(recoverConnection).toHaveBeenCalledWith(staleConnection)
    expect(recoveredRequests).toEqual(['/v1/fa-workbench/sidebar'])
  })

  it('项目编号只接受长度合适的字符串', () => {
    expect(isFaWorkbenchRoomId('proj-1')).toBe(true)
    expect(isFaWorkbenchRoomId('')).toBe(false)
    expect(isFaWorkbenchRoomId(undefined)).toBe(false)
    expect(isFaWorkbenchRoomId('x'.repeat(129))).toBe(false)
  })
})
