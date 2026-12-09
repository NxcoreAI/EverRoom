import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebContents } from 'electron'
import { WebSocketServer } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/monitoring/sentry', () => ({ captureSentryLog: vi.fn() }))

import { AgentGatewayBridge } from '../src/main/gateway/agent-gateway-bridge'
import type { GatewaySupervisor } from '../src/main/gateway/gateway-supervisor'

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

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
})

describe('AgentGatewayBridge requests', () => {
  it('only sends a JSON content type when the request has a body', async () => {
    const requests: Array<{ method: string; path: string; contentType?: string; body: string }> = []
    const server = createServer(async (request, response) => {
      const requestBody = await body(request)
      requests.push({
        method: request.method ?? '',
        path: request.url ?? '',
        ...(request.headers['content-type'] ? { contentType: request.headers['content-type'] } : {}),
        body: requestBody,
      })
      if (request.headers.authorization !== 'Bearer test-token') return json(response, 401, {})
      if (request.method === 'DELETE') {
        response.writeHead(204)
        return response.end()
      }
      if (request.url?.includes('/events?')) return json(response, 200, [])
      return json(response, 200, {})
    })
    const port = await listen(server)
    const ensureConnection = vi.fn(async () => ({
        pid: 1,
        baseUrl: `http://127.0.0.1:${String(port)}`,
        token: 'test-token',
        version: 'test',
      }))
    const supervisor = { ensureConnection } as unknown as GatewaySupervisor
    const bridge = new AgentGatewayBridge(supervisor)

    await bridge.createSession({ pageLabel: 'AI 重写', roomId: 'room-1' })
    await bridge.getEvents('session-1', 'run-1', 0)
    await bridge.cancelRun('run-1')
    await bridge.deleteSession('session-1')

    expect(requests.map(({ method, path }) => [method, path])).toEqual([
      ['POST', '/v1/agent/sessions'],
      ['GET', '/v1/agent/sessions/session-1/events?runId=run-1&afterSeq=0'],
      ['POST', '/v1/agent/runs/run-1/cancel'],
      ['DELETE', '/v1/agent/sessions/session-1'],
    ])
    expect(requests[0]).toMatchObject({
      contentType: 'application/json',
      body: expect.stringContaining('AI 重写'),
    })
    for (const index of [1, 2, 3]) {
      expect(requests[index]).toMatchObject({ body: '' })
      expect(requests[index]).not.toHaveProperty('contentType')
    }
    expect(ensureConnection).toHaveBeenCalledTimes(4)
  })

  it('refreshes a stale gateway connection and retries the request once', async () => {
    const staleServer = createServer((_request, response) => json(response, 200, {}))
    const stalePort = await listen(staleServer)
    const recoveredRequests: string[] = []
    const recoveredServer = createServer((request, response) => {
      recoveredRequests.push(request.url ?? '')
      json(response, 200, { id: 'recovered-session' })
    })
    const recoveredPort = await listen(recoveredServer)
    const staleConnection = {
      pid: 1,
      baseUrl: `http://127.0.0.1:${String(stalePort)}`,
      token: 'test-token',
      version: 'old',
    }
    const recoveredConnection = {
      pid: 2,
      baseUrl: `http://127.0.0.1:${String(recoveredPort)}`,
      token: 'test-token',
      version: 'new',
    }
    const recoverConnection = vi.fn(async () => recoveredConnection)
    const supervisor = {
      ensureConnection: async () => staleConnection,
      recoverConnection,
    } as unknown as GatewaySupervisor
    const bridge = new AgentGatewayBridge(supervisor)
    await close(staleServer)

    const session = await bridge.createSession({ pageLabel: '续写', roomId: 'room-1' })

    expect(session.id).toBe('recovered-session')
    expect(recoverConnection).toHaveBeenCalledOnce()
    expect(recoverConnection).toHaveBeenCalledWith(staleConnection)
    expect(recoveredRequests).toEqual(['/v1/agent/sessions'])
  })

  it('does not retry repeatedly when the recovered connection also refuses', async () => {
    const unavailableServer = createServer()
    const unavailablePort = await listen(unavailableServer)
    const connection = {
      pid: 1,
      baseUrl: `http://127.0.0.1:${String(unavailablePort)}`,
      token: 'test-token',
      version: 'test',
    }
    const recoverConnection = vi.fn(async () => connection)
    const supervisor = {
      ensureConnection: async () => connection,
      recoverConnection,
    } as unknown as GatewaySupervisor
    const bridge = new AgentGatewayBridge(supervisor)
    await close(unavailableServer)

    await expect(bridge.createSession({ pageLabel: '续写', roomId: 'room-1' })).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    })
    expect(recoverConnection).toHaveBeenCalledOnce()
  })

  it('maps the gateway quota error to a localized actionable message', async () => {
    const server = createServer((_request, response) => {
      json(response, 402, { error: 'ai_quota_exhausted', message: 'AI relay account is out of quota' })
    })
    const port = await listen(server)
    const supervisor = {
      ensureConnection: async () => ({
        pid: 1,
        baseUrl: `http://127.0.0.1:${String(port)}`,
        token: 'test-token',
        version: 'test',
      }),
    } as unknown as GatewaySupervisor
    const bridge = new AgentGatewayBridge(supervisor)

    // 额度不足不应触发连接恢复重试，直接抛出本地化文案
    await expect(bridge.suggestConversationPrompt({
      sessionId: null,
      pageLabel: 'AI 对话',
      roomTitle: null,
      messages: [{ role: 'user', text: '你是谁' }],
    })).rejects.toThrow('AI 额度不足')
  })
})

describe('AgentGatewayBridge event stream', () => {
  const streamServers: WebSocketServer[] = []
  afterEach(async () => {
    await Promise.all(streamServers.splice(0).map((server) => new Promise<void>((resolve) => {
      for (const client of server.clients) client.terminate()
      server.close(() => resolve())
    })))
  })

  async function streamServer(): Promise<{ sockets: import('ws').WebSocket[]; supervisor: GatewaySupervisor }> {
    const server = createServer()
    const port = await listen(server)
    const wss = new WebSocketServer({ server })
    const sockets: import('ws').WebSocket[] = []
    wss.on('connection', (socket) => { sockets.push(socket) })
    streamServers.push(wss)
    const connection = { pid: 1, baseUrl: `http://127.0.0.1:${String(port)}`, token: 'test-token', version: 'test' }
    const supervisor = {
      getConnection: () => connection,
      ensureConnection: async () => connection,
    } as unknown as GatewaySupervisor
    return { sockets, supervisor }
  }

  function fakeContents(id: number): { contents: WebContents; sent: unknown[] } {
    const sent: unknown[] = []
    const target = {
      id,
      isDestroyed: () => false,
      send: (_channel: string, payload: unknown) => { sent.push(payload) },
      once: () => target,
    }
    return { contents: target as unknown as WebContents, sent }
  }

  function eventOf(sessionId: string, seq: number): Record<string, unknown> {
    return {
      type: 'event',
      protocol: 1,
      event: {
        id: `event-${sessionId}-${String(seq)}`,
        sessionId,
        runId: `run-${sessionId}`,
        seq,
        type: 'tool.started',
        occurredAt: new Date().toISOString(),
        payload: {},
      },
    }
  }

  function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<void> {
    const startedAt = Date.now()
    return new Promise((resolve, reject) => {
      const tick = (): void => {
        if (condition()) return resolve()
        if (Date.now() - startedAt > timeoutMs) return reject(new Error('waitFor timeout'))
        setTimeout(tick, 10)
      }
      tick()
    })
  }

  it('keeps streaming when another view subscribes and the first one leaves', async () => {
    const { sockets, supervisor } = await streamServer()
    const bridge = new AgentGatewayBridge(supervisor)
    const { contents, sent } = fakeContents(1)

    // 新旧两层对话区都订同一个项目会话；旧层先卸。
    bridge.subscribe(contents, 'session-1')
    bridge.subscribe(contents, 'session-1')
    bridge.unsubscribe(contents.id, 'session-1')
    await waitFor(() => sockets.length === 1)
    expect(sockets[0]?.readyState).toBe(1)

    sockets[0]!.send(JSON.stringify(eventOf('session-1', 1)))
    await waitFor(() => sent.length === 1)

    // 最后一个也走了才断开。
    bridge.unsubscribe(contents.id, 'session-1')
    await waitFor(() => sockets[0]?.readyState !== 1)
    bridge.dispose()
  })

  it('ignores an unsubscribe for a different session', async () => {
    const { sockets, supervisor } = await streamServer()
    const bridge = new AgentGatewayBridge(supervisor)
    const { contents, sent } = fakeContents(1)

    bridge.subscribe(contents, 'session-1')
    await waitFor(() => sockets.length === 1)
    // 旧层的退订晚到，带的还是它自己的会话名：不能拆掉新层的推流。
    bridge.unsubscribe(contents.id, 'session-0')
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sockets[0]?.readyState).toBe(1)

    sockets[0]!.send(JSON.stringify(eventOf('session-1', 1)))
    await waitFor(() => sent.length === 1)
    bridge.dispose()
  })

  it('switches sessions and the closed old socket does not touch the new one', async () => {
    const { sockets, supervisor } = await streamServer()
    const bridge = new AgentGatewayBridge(supervisor)
    const { contents, sent } = fakeContents(1)

    bridge.subscribe(contents, 'session-1')
    await waitFor(() => sockets.length === 1)
    bridge.subscribe(contents, 'session-2')
    await waitFor(() => sockets.length === 2)
    const [oldSocket, newSocket] = sockets
    await waitFor(() => oldSocket?.readyState !== 1)

    newSocket!.send(JSON.stringify(eventOf('session-2', 1)))
    await waitFor(() => sent.length === 1)
    expect((sent[0] as { event: { sessionId: string } }).event.sessionId).toBe('session-2')

    // 旧连接迟到的帧也不能推进渲染层。
    oldSocket!.send(JSON.stringify(eventOf('session-1', 2)), () => undefined)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(sent).toHaveLength(1)
    bridge.dispose()
  })
})
