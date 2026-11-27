import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FA_DATA_CHANNEL_UNAVAILABLE, faDataErrorOf, faDataFailureMessage, isFaDataFailure } from '../src/shared/fa-data'
import {
  FaDataGatewayBridge,
  FaDataRequestError,
  isFaDataFields,
  isFaDataQuery,
  isFaDataRecordId,
  isFaDataResource,
} from '../src/main/gateway/fa-data-gateway-bridge'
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

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

function connection(port: number, token = 'test-token'): GatewayConnection {
  return { pid: 1, baseUrl: `http://127.0.0.1:${String(port)}`, token, version: 'test' }
}

function supervisorOf(connection: GatewayConnection, recoverConnection = vi.fn(async () => connection)): GatewaySupervisor {
  return { ensureConnection: async () => connection, recoverConnection } as unknown as GatewaySupervisor
}

interface Seen {
  method: string | undefined
  url: string
  authorization: string | undefined
  contentType: string | undefined
  evidence: string | undefined
  body: string
}

async function recorder(handler: (seen: Seen, response: ServerResponse) => void): Promise<{ seen: Seen[]; port: number }> {
  const seen: Seen[] = []
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const item: Seen = {
        method: request.method,
        url: request.url ?? '',
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        evidence: typeof request.headers['x-nxcore-fa-evidence'] === 'string' ? request.headers['x-nxcore-fa-evidence'] : undefined,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      seen.push(item)
      handler(item, response)
    })
  })
  const port = await listen(server)
  return { seen, port }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
})

describe('FaDataGatewayBridge requests', () => {
  it('五个请求都带上令牌，指向 FA 数据接口；列表条件写成查询串，写的内容是 JSON', async () => {
    const { seen, port } = await recorder((_item, response) => json(response, 200, { data: { echoed: true } }))
    const bridge = new FaDataGatewayBridge(supervisorOf(connection(port)))
    const todo = { id: 'todo-1', title: '发 Teaser', deadline: '2026-12-10T03:00:00.000Z' } as never

    await bridge.list('deals', {
      status: 'Pitch', is_exclusive: true, estimated_funding_min: 100, founder: '', q: '星析', sort: 'created_at', order: 'desc', page: 2, pageSize: 50,
    })
    await bridge.list('custom_options')
    await bridge.get('deal_todos', 'a b/1')
    await bridge.create('deal_todos', todo)
    await bridge.update('deal_todos', 'a b/1', { completed: true } as never)
    await bridge.remove('deal_todos', 'a b/1')

    expect(seen.map(({ method, url }) => [method, url])).toEqual([
      ['GET', '/v1/fa/deals?status=Pitch&is_exclusive=true&estimated_funding_min=100&q=%E6%98%9F%E6%9E%90&sort=created_at&order=desc&page=2&pageSize=50'],
      ['GET', '/v1/fa/custom_options'],
      ['GET', '/v1/fa/deal_todos/a%20b%2F1'],
      ['POST', '/v1/fa/deal_todos'],
      ['PATCH', '/v1/fa/deal_todos/a%20b%2F1'],
      ['DELETE', '/v1/fa/deal_todos/a%20b%2F1'],
    ])
    expect(seen.every(({ authorization }) => authorization === 'Bearer test-token')).toBe(true)
    expect(seen[3]!.contentType).toBe('application/json')
    expect(JSON.parse(seen[3]!.body)).toEqual(todo)
    expect(JSON.parse(seen[4]!.body)).toEqual({ completed: true })
    // 删除没有内容，也就不声明内容是 JSON。
    expect(seen[5]!.body).toBe('')
    expect(seen[5]!.contentType).toBeUndefined()
    // 外面包的那一层 data 在这里剥掉。
    await expect(bridge.get('deals', 'x')).resolves.toEqual({ echoed: true })
  })

  it('依据做成 JSON 放进请求头，中文先编码；不带依据就没有这个请求头', async () => {
    const { port, seen } = await recorder((_item, response) => json(response, 201, { data: { id: 'new' } }))
    const bridge = new FaDataGatewayBridge(supervisorOf(connection(port)))

    await bridge.create('deal_todos', { title: 'x' } as never, { kind: 'recording', quote: '对方要看数据室' })
    await bridge.update('deal_todos', 'new', { completed: true } as never)
    expect(seen[0]!.evidence).toBe(encodeURIComponent(JSON.stringify({ kind: 'recording', quote: '对方要看数据室' })))
    expect(seen[1]!.evidence).toBeUndefined()
  })

  it('依据太长时拦下，不发请求', async () => {
    const { port, seen } = await recorder((_item, response) => json(response, 201, { data: { id: 'new' } }))
    const bridge = new FaDataGatewayBridge(supervisorOf(connection(port)))

    await expect(bridge.create('deal_todos', { title: 'x' } as never, { quote: '长'.repeat(5_000) })).rejects.toMatchObject({ code: 'invalid_value', field: 'evidence' })
    expect(seen).toHaveLength(0)
  })

  it('取文件：带回字节，带了内容就用 POST；不是 FA 自己的接口直接拒，不发请求', async () => {
    const payload = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0x00, 0x81])
    const { seen, port } = await recorder((_item, response) => {
      response.writeHead(200, { 'Content-Type': 'application/pdf' })
      response.end(Buffer.from(payload))
    })
    const bridge = new FaDataGatewayBridge(supervisorOf(connection(port)))

    const bytes = await bridge.file('/v1/fa/documents/doc-1/watermark', { body: { watermark_text: '仅供某机构参考' } })
    expect([...bytes]).toEqual([...payload])
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v1/fa/documents/doc-1/watermark', authorization: 'Bearer test-token', contentType: 'application/json' })
    expect(JSON.parse(seen[0]!.body)).toEqual({ watermark_text: '仅供某机构参考' })

    await bridge.file('/v1/fa/tracklog/export?deal_id=deal-1')
    expect(seen[1]).toMatchObject({ method: 'GET', url: '/v1/fa/tracklog/export?deal_id=deal-1', body: '' })

    await expect(bridge.file('/v1/knowledge/rooms')).rejects.toMatchObject({ code: 'invalid_value', field: 'path' })
    expect(seen).toHaveLength(2)
  })

  it('网关拦下时错误带着代码和出错的列；不是网关格式的失败算 request_failed', async () => {
    const server = createServer((_request, response) => {
      json(response, 422, { error: 'rule_blocked', message: '不接要先选原因', field: 'rejection_reason' })
    })
    const bridge = new FaDataGatewayBridge(supervisorOf(connection(await listen(server))))
    const blocked = await bridge.update('deals', 'deal-1', { status: 'Pass' }).catch((error: unknown) => error)
    expect(blocked).toBeInstanceOf(FaDataRequestError)
    expect(blocked).toMatchObject({ code: 'rule_blocked', field: 'rejection_reason', message: '不接要先选原因' })

    const broken = createServer((_request, response) => json(response, 500, { statusCode: 500, error: 'Internal Server Error', message: '库被锁了' }))
    const crashed = new FaDataGatewayBridge(supervisorOf(connection(await listen(broken))))
    await expect(crashed.list('deals')).rejects.toMatchObject({ code: 'request_failed', field: null, message: '库被锁了' })

    const plain = createServer((_request, response) => json(response, 503, {}))
    await expect(new FaDataGatewayBridge(supervisorOf(connection(await listen(plain)))).list('deals')).rejects.toMatchObject({ code: 'request_failed', message: 'FA 数据请求失败（503）' })
  })

  it('读、改、删在网关重启后换一个连接重试一次；新增不重试', async () => {
    const stale = connection(await listen(createServer()))
    const recovered = await recorder((_item, response) => json(response, 200, { data: { id: 'ok' } }))
    await close(servers[0]!)
    const recoverConnection = vi.fn(async () => connection(recovered.port))
    const supervisor = { ensureConnection: async () => stale, recoverConnection } as unknown as GatewaySupervisor
    const bridge = new FaDataGatewayBridge(supervisor)

    await expect(bridge.list('deals')).resolves.toEqual({ id: 'ok' })
    await expect(bridge.update('deals', 'deal-1', { founder: '沈屹' })).resolves.toEqual({ id: 'ok' })
    await expect(bridge.remove('deals', 'deal-1')).resolves.toEqual({ id: 'ok' })
    expect(recoverConnection).toHaveBeenCalledTimes(3)
    expect(recovered.seen.map(({ method }) => method)).toEqual(['GET', 'PATCH', 'DELETE'])

    await expect(bridge.create('deals', { short_name: '新项目' })).rejects.toMatchObject({ code: 'request_failed', message: '没有连上本地网关，稍后再试' })
    expect(recoverConnection).toHaveBeenCalledTimes(3)
    expect(recovered.seen).toHaveLength(3)
  })

  it('重试以后还是连不上，如实报连不上', async () => {
    const stale = connection(await listen(createServer()))
    await close(servers[0]!)
    const offline = connection(await listen(createServer()))
    await close(servers[0]!)
    const recoverConnection = vi.fn(async () => offline)
    await expect(new FaDataGatewayBridge({ ensureConnection: async () => stale, recoverConnection } as unknown as GatewaySupervisor).list('deals'))
      .rejects.toMatchObject({ code: 'request_failed', message: '没有连上本地网关，稍后再试' })
    expect(recoverConnection).toHaveBeenCalledOnce()
  })

  it('网关应答了的失败不触发换连接', async () => {
    const server = createServer((_request, response) => json(response, 404, { error: 'record_not_found', message: '记录不存在', field: null }))
    const recoverConnection = vi.fn()
    await expect(new FaDataGatewayBridge(supervisorOf(connection(await listen(server)), recoverConnection)).get('deals', 'nope'))
      .rejects.toMatchObject({ code: 'record_not_found' })
    expect(recoverConnection).not.toHaveBeenCalled()
  })
})

describe('FA 数据通道的参数和错误来回', () => {
  it('资源名、编号、查询的键只能是安全的名字；字段只要是个对象', () => {
    expect(isFaDataResource('deal_todos')).toBe(true)
    expect(isFaDataResource('../deals')).toBe(false)
    expect(isFaDataResource('Deal')).toBe(false)
    expect(isFaDataResource(undefined)).toBe(false)
    expect(isFaDataRecordId('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toBe(true)
    expect(isFaDataRecordId('a/b')).toBe(false)
    expect(isFaDataRecordId('')).toBe(false)

    expect(isFaDataQuery(undefined)).toBe(true)
    expect(isFaDataQuery({ deal_id: 'x', completed: false, page: 1 })).toBe(true)
    expect(isFaDataQuery({ '坏键': 1 })).toBe(false)
    expect(isFaDataQuery({ deal_id: ['x'] })).toBe(false)
    expect(isFaDataQuery('deals')).toBe(false)

    expect(isFaDataFields({ title: '发 Teaser' })).toBe(true)
    expect(isFaDataFields(['x'])).toBe(false)
    expect(isFaDataFields(null)).toBe(false)
  })

  it('网关拦下的读写经桌面通道一来一回：说明文字里带着代码和列名', () => {
    const failure = { __faDataError: { code: 'rule_blocked' as const, message: '不接要先选原因', field: 'rejection_reason' } }
    expect(isFaDataFailure(failure)).toBe(true)
    expect(isFaDataFailure({ data: { id: 'x' } })).toBe(false)
    expect(isFaDataFailure(null)).toBe(false)

    const thrown = new Error(faDataFailureMessage(failure.__faDataError))
    expect(faDataErrorOf(thrown)).toEqual({ code: 'rule_blocked', message: '不接要先选原因', field: 'rejection_reason' })
    // 说明里有引号和记号也原样带回来。
    const tricky = { code: 'invalid_value' as const, message: 'fa-data: "不能为空"\n第二行', field: null }
    expect(faDataErrorOf(new Error(faDataFailureMessage(tricky)))).toEqual(tricky)

    expect(faDataErrorOf(new Error('别的错误'))).toBeNull()
    expect(faDataErrorOf(new Error('fa-data:不是 JSON'))).toBeNull()
    expect(faDataErrorOf(new Error('fa-data:{"code":"no_such_code","message":"x"}'))).toBeNull()
    expect(faDataErrorOf(FA_DATA_CHANNEL_UNAVAILABLE)).toBeNull()
  })
})
