/**
 * FA 会议的桌面通道：主进程的桥对着一个真的监听起来的小服务，加上预加载层和渲染层之间带记号的错误。
 * 这里的小服务只看桥怎么发请求、怎么读回话；真实的桥对着真实网关的那一遍在 .claude/fa-meeting-check/e2e.mts。
 */
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FA_MEETING_CHANNEL_UNAVAILABLE,
  faMeetingErrorOf,
  faMeetingFailureMessage,
  type FaMeetingApi,
  type FaMeetingBrief,
  type FaMeetingInboxView,
} from '../src/shared/fa-meeting'
import {
  FaMeetingGatewayBridge,
  FaMeetingRequestError,
  isFaMeetingId,
  isFaMeetingImportText,
  meetingConfirmBodyOf,
} from '../src/main/gateway/fa-meeting-gateway-bridge'
import type { GatewayConnection, GatewaySupervisor } from '../src/main/gateway/gateway-supervisor'
import { desktopFaMeetingClient, faMeetingErrorText } from '../src/renderer/src/fa-workbench/meeting/api'

const servers: Array<ReturnType<typeof createServer>> = []

async function listen(handler: (request: import('node:http').IncomingMessage, response: ServerResponse) => void): Promise<number> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  return (server.address() as AddressInfo).port
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })))
  vi.unstubAllGlobals()
})

function json(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' })
  response.end(JSON.stringify(value))
}

function connection(port: number): GatewayConnection {
  return { pid: 1, baseUrl: `http://127.0.0.1:${String(port)}`, token: 'test-token', version: 'current' }
}

function supervisorOf(first: GatewayConnection, recover = vi.fn(async () => first)): GatewaySupervisor {
  return { ensureConnection: async () => first, recoverConnection: recover } as unknown as GatewaySupervisor
}

/** 读一次请求的文字内容。 */
function bodyOf(request: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let text = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => { text += chunk })
    request.on('end', () => { resolve(text) })
  })
}

describe('主进程的会议桥', () => {
  it('八个请求带上令牌，路径指向 fa-meeting 接口；编号先做 URL 编码', async () => {
    const seen: Array<{ method: string; url: string; authorization: string | undefined }> = []
    const port = await listen((request, response) => {
      seen.push({ method: request.method ?? '', url: request.url ?? '', authorization: request.headers.authorization })
      void bodyOf(request).then(() => { json(response, 200, { data: { ok: true } }) })
    })
    const bridge = new FaMeetingGatewayBridge(supervisorOf(connection(port)))

    await bridge.brief('ev 1')
    await bridge.refreshBrief('ev 1')
    await bridge.inboxItem('inbox/1')
    await bridge.confirmInbox('inbox/1')
    await bridge.rejectInbox('inbox/1')
    await bridge.importMeeting({ text: '123456789' })
    await bridge.projectMeetings('deal 1')
    await bridge.status()

    expect(seen).toEqual([
      { method: 'GET', url: '/v1/fa-meeting/brief?eventId=ev%201', authorization: 'Bearer test-token' },
      { method: 'POST', url: '/v1/fa-meeting/brief/ev%201/refresh', authorization: 'Bearer test-token' },
      { method: 'GET', url: '/v1/fa-meeting/inbox/inbox%2F1', authorization: 'Bearer test-token' },
      { method: 'POST', url: '/v1/fa-meeting/inbox/inbox%2F1/confirm', authorization: 'Bearer test-token' },
      { method: 'POST', url: '/v1/fa-meeting/inbox/inbox%2F1/reject', authorization: 'Bearer test-token' },
      { method: 'POST', url: '/v1/fa-meeting/import', authorization: 'Bearer test-token' },
      { method: 'GET', url: '/v1/fa-meeting/projects/deal%201/meetings', authorization: 'Bearer test-token' },
      { method: 'GET', url: '/v1/fa-meeting/status', authorization: 'Bearer test-token' },
    ])
  })

  it('确认和导入带着“内容是 JSON”的声明和内容；不带取舍的确认没有内容，也没有声明', async () => {
    const received: Array<{ type: string | undefined; body: string }> = []
    const port = await listen((request, response) => {
      void bodyOf(request).then((body) => {
        received.push({ type: request.headers['content-type'], body })
        json(response, 200, { data: { id: 'x', status: 'confirmed' } })
      })
    })
    const bridge = new FaMeetingGatewayBridge(supervisorOf(connection(port)))

    await bridge.confirmInbox('inbox-1')
    await bridge.confirmInbox('inbox-1', { selection: { skipTodos: [1] }, link: { dealId: 'deal-1' } })
    await bridge.importMeeting({ text: 'https://x.example/minutes/abc', dealId: 'deal-1' })

    expect(received).toEqual([
      { type: undefined, body: '' },
      { type: 'application/json', body: JSON.stringify({ selection: { skipTodos: [1] }, link: { dealId: 'deal-1' } }) },
      { type: 'application/json', body: JSON.stringify({ text: 'https://x.example/minutes/abc', dealId: 'deal-1' }) },
    ])
  })

  it('网关没办成：代码和人话各带回各的；回了不认识的代码按请求失败算', async () => {
    let reply: { status: number; value: unknown } = { status: 404, value: { error: 'not_found', message: '没有这一条' } }
    const port = await listen((_request, response) => { json(response, reply.status, reply.value) })
    const bridge = new FaMeetingGatewayBridge(supervisorOf(connection(port)))

    await expect(bridge.inboxItem('nope')).rejects.toMatchObject({ code: 'not_found', message: '没有这一条' })
    reply = { status: 429, value: { error: 'quota_exceeded', message: '额度用完' } }
    await expect(bridge.importMeeting({ text: 'x' })).rejects.toMatchObject({ code: 'quota_exceeded', message: '额度用完' })
    reply = { status: 422, value: { error: 'some_new_code', message: '以后的代码' } }
    await expect(bridge.brief('ev')).rejects.toMatchObject({ code: 'request_failed', message: '以后的代码' })
    reply = { status: 500, value: 'plain text' }
    await expect(bridge.status()).rejects.toMatchObject({ code: 'request_failed', message: 'FA 会议请求失败（500）' })
  })

  it('连接断了：读的换个连接再试一次；确认、驳回、导入是写，不自动重试', async () => {
    let port = 0
    const recover = vi.fn(async () => connection(port))
    const first: GatewayConnection = { pid: 1, baseUrl: 'http://127.0.0.1:1', token: 'old', version: 'old' }
    const seen: string[] = []
    port = await listen((request, response) => {
      seen.push(request.url ?? '')
      void bodyOf(request).then(() => { json(response, 200, { data: { ok: true } }) })
    })
    const bridge = new FaMeetingGatewayBridge(supervisorOf(first, recover))

    expect(await bridge.brief('ev')).toEqual({ ok: true })
    expect(await bridge.projectMeetings('deal')).toEqual({ ok: true })
    expect(seen).toEqual(['/v1/fa-meeting/brief?eventId=ev', '/v1/fa-meeting/projects/deal/meetings'])
    expect(recover).toHaveBeenCalledTimes(2)

    seen.length = 0
    await expect(bridge.confirmInbox('inbox-1')).rejects.toMatchObject({ code: 'request_failed', message: '没有连上本地网关，稍后再试' })
    await expect(bridge.rejectInbox('inbox-1')).rejects.toMatchObject({ code: 'request_failed' })
    await expect(bridge.importMeeting({ text: 'x' })).rejects.toMatchObject({ code: 'request_failed' })
    await expect(bridge.refreshBrief('ev')).rejects.toMatchObject({ code: 'request_failed' })
    expect(seen).toEqual([])
    expect(recover).toHaveBeenCalledTimes(2)
  })
})

describe('渲染层送来的取舍在主进程先过一遍形状', () => {
  it('取舍：留的序号、要不要新日程、改的态度、要不要改跟进状态', () => {
    expect(meetingConfirmBodyOf(undefined)).toBeUndefined()
    expect(meetingConfirmBodyOf(null)).toBeUndefined()
    expect(meetingConfirmBodyOf({})).toEqual({})
    expect(meetingConfirmBodyOf({ selection: { skipTodos: [0, 2], skipSchedule: true, disposition: 'watch', skipFollowStatus: true } })).toEqual({
      selection: { skipTodos: [0, 2], skipSchedule: true, disposition: 'watch', skipFollowStatus: true },
    })
    // 没勾的开关、空的序号不带；序号只留不小于 0 的整数。
    expect(meetingConfirmBodyOf({ selection: { skipTodos: [], skipSchedule: false, disposition: '' } })).toEqual({})
  })

  it('归到项目：项目必选；机构、投资人、日历里的会可以是空的，不是编号的不送', () => {
    expect(meetingConfirmBodyOf({ link: { dealId: 'deal-1', firmId: 'firm-1', contactId: '', eventId: 'meet 1' } })).toEqual({ link: { dealId: 'deal-1', firmId: 'firm-1' } })
    expect(() => meetingConfirmBodyOf({ link: { firmId: 'firm-1' } })).toThrowError('要先选一个项目')
  })

  it('形状不对的在主进程拦下，带一句能看懂的话', () => {
    const bad: Array<[unknown, string]> = [
      [[], '确认的内容要是一个对象'],
      [{ selection: [] }, '取舍要是一个对象'],
      [{ selection: { skipTodos: [0, -1] } }, '序号要是不小于 0 的整数'],
      [{ selection: { skipTodos: '0' } }, '序号要是不小于 0 的整数'],
      [{ selection: { disposition: 1 } }, '态度要是一段文字'],
      [{ link: 'deal-1' }, '选的项目要是一个对象'],
    ]
    for (const [value, message] of bad) {
      let caught: unknown
      try { meetingConfirmBodyOf(value) } catch (error) { caught = error }
      expect(caught, JSON.stringify(value)).toBeInstanceOf(FaMeetingRequestError)
      expect((caught as FaMeetingRequestError).code).toBe('invalid_input')
      expect((caught as FaMeetingRequestError).message).toBe(message)
    }
  })

  it('编号和贴来的文字', () => {
    expect(isFaMeetingId('deal-1')).toBe(true)
    expect(isFaMeetingId('a'.repeat(64))).toBe(true)
    expect(isFaMeetingId('')).toBe(false)
    expect(isFaMeetingId('a'.repeat(65))).toBe(false)
    expect(isFaMeetingId('deal 1')).toBe(false)
    expect(isFaMeetingId('../x')).toBe(false)
    expect(isFaMeetingId(1)).toBe(false)
    expect(isFaMeetingImportText('  https://x  ')).toBe(true)
    expect(isFaMeetingImportText('x'.repeat(2_000))).toBe(true)
    expect(isFaMeetingImportText('   ')).toBe(false)
    expect(isFaMeetingImportText('x'.repeat(2_001))).toBe(false)
  })
})

describe('网关没办成的那句话过桌面通道', () => {
  it('预加载层交回来的是带记号的错误，渲染层取回代码和人话；别的错误原样说', () => {
    const failure = { code: 'confirm_blocked', message: '这场录制没有可以确认的东西' }
    const text = faMeetingFailureMessage(failure)
    const caught = faMeetingErrorOf(new Error(text))
    expect(caught).toEqual(failure)
    expect(faMeetingErrorText(new Error(text))).toBe('这场录制没有可以确认的东西')
    expect(faMeetingErrorText(new Error('别的错'))).toBe('别的错')
    expect(faMeetingErrorText('一段文字')).toBe('一段文字')
    // 记号后面的内容坏了、或者不是这种记号，都不冒充。
    expect(faMeetingErrorOf(new Error('fa-meeting:{坏了}'))).toBeNull()
    expect(faMeetingErrorOf(new Error('fa-meeting:{"code":1,"message":"x"}'))).toBeNull()
    expect(faMeetingErrorOf(new Error('fa-meeting:{"code":"a"}'))).toBeNull()
    expect(faMeetingErrorOf('fa-meeting:{"code":"a","message":"x"}')).toBeNull()
  })

  it('主进程和预加载层还是旧版本时，每个请求都报“不可用，重启应用后生效”', async () => {
    vi.stubGlobal('window', { nxcore: { faData: {} } })
    const api = desktopFaMeetingClient()
    await expect(api.brief('ev')).rejects.toThrowError(FA_MEETING_CHANNEL_UNAVAILABLE)
    await expect(api.importMeeting({ text: 'x' })).rejects.toThrowError(FA_MEETING_CHANNEL_UNAVAILABLE)
    await expect(api.status()).rejects.toThrowError(FA_MEETING_CHANNEL_UNAVAILABLE)
  })

  it('通道在：原样交回去，不包一层', () => {
    const real: FaMeetingApi = {
      brief: async (): Promise<FaMeetingBrief> => { throw new Error('not used') },
      refreshBrief: async () => { throw new Error('not used') },
      refreshBriefReport: async () => ({ state: 'none', report: null, shareable: null, generatedAt: null }),
      exportBrief: async () => ({ docx: null, pdf: null }),
      inboxItem: async (): Promise<FaMeetingInboxView> => { throw new Error('not used') },
      confirmInbox: async () => ({ id: 'x', status: 'confirmed' }),
      rejectInbox: async () => ({ id: 'x', status: 'rejected' }),
      importMeeting: async () => ({ records: [], reasons: [] }),
      projectMeetings: async () => ({ items: [] }),
      status: async () => ({ providers: [] }),
    }
    vi.stubGlobal('window', { nxcore: { faMeeting: real } })
    expect(desktopFaMeetingClient()).toBe(real)
  })
})
