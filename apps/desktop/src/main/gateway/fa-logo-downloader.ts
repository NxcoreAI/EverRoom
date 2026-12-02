/**
 * 旧系统头像的下载程序：网关要补项目头像时，按桶里的路径来这里取字节。
 * 桶的密钥（Supabase 服务端密钥）只在这里用，从本机环境变量读，不经过界面、不进仓库。
 *
 *   SUPABASE_URL=https://<项目编号>.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY=<服务端密钥>
 *   SUPABASE_BUCKET=deal-files（默认）
 *
 * 服务只听本机 127.0.0.1 的随机端口，每次启动换一个口令；口令随登录态交给网关。
 * 第一次启动会把上面几个值存进数据目录（只有本人能读）；以后有密钥就够，地址和桶名可以不再给。
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

const OLD_SUPABASE_URL = 'https://luejdqqszwkigllrzibb.supabase.co'
const DEFAULT_BUCKET = 'deal-files'
/** 只认 logos/ 下面的图片，别的一律不取。 */
const LOGO_PATH = /^logos\/[A-Za-z0-9._\-/]+\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/i
const MAX_BYTES = 8 * 1024 * 1024

interface LogoConfig {
  url: string
  key: string
  bucket: string
}

export interface FaLogoDownloaderInfo {
  baseUrl: string
  token: string
}

/** 本机可读的配置：环境变量优先，没有就用第一次启动时存下的。 */
function loadConfig(file: string): LogoConfig | null {
  const fromEnv = {
    url: process.env.SUPABASE_URL?.trim() || '',
    key: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
    bucket: process.env.SUPABASE_BUCKET?.trim() || '',
  }
  let stored: Partial<LogoConfig> = {}
  try {
    if (existsSync(file)) stored = JSON.parse(readFileSync(file, 'utf8')) as Partial<LogoConfig>
  } catch {
    // 读不了就当没存过。
  }
  const config: LogoConfig = {
    url: fromEnv.url || stored.url || OLD_SUPABASE_URL,
    key: fromEnv.key || stored.key || '',
    bucket: fromEnv.bucket || stored.bucket || DEFAULT_BUCKET,
  }
  if (!config.key) return null
  if (fromEnv.key && (fromEnv.key !== stored.key || fromEnv.url !== stored.url)) {
    try {
      writeFileSync(file, JSON.stringify(config), { mode: 0o600 })
      chmodSync(file, 0o600)
    } catch (error) {
      console.warn('旧头像下载配置保存失败；这次能用，下次还要再给密钥。', error)
    }
  }
  return config
}

function authorized(request: IncomingMessage, token: string): boolean {
  const header = request.headers.authorization ?? ''
  const expected = `Bearer ${token}`
  const given = Buffer.from(header)
  const want = Buffer.from(expected)
  return given.length === want.length && timingSafeEqual(given, want)
}

async function download(config: LogoConfig, path: string): Promise<{ status: number; body?: Buffer }> {
  const url = `${config.url.replace(/\/+$/, '')}/storage/v1/object/${encodeURIComponent(config.bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`
  const response = await fetch(url, {
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}` },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) return { status: response.status === 404 ? 404 : 502 }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_BYTES) return { status: 502 }
  return { status: 200, body: bytes }
}

export class FaLogoDownloader {
  private server: Server | null = null
  private info: FaLogoDownloaderInfo | null = null
  private readonly config: LogoConfig | null

  constructor(configFile: string) {
    this.config = loadConfig(configFile)
  }

  /** 起来以后给网关的地址和口令；没配密钥时为空，补头像只能报出要补多少。 */
  async start(): Promise<void> {
    if (!this.config || this.server) return
    const token = randomBytes(24).toString('hex')
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      void this.handle(request, response, token)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { resolve() })
    })
    this.server = server
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('旧头像下载程序没有拿到端口')
    this.info = { baseUrl: `http://127.0.0.1:${String(address.port)}`, token }
  }

  /** 网关交登录态时带着；没起来时为空。 */
  get connection(): FaLogoDownloaderInfo | null {
    return this.info
  }

  stop(): void {
    this.server?.close()
    this.server = null
    this.info = null
  }

  private async handle(request: IncomingMessage, response: ServerResponse, token: string): Promise<void> {
    const reply = (status: number, body?: Buffer, type = 'application/octet-stream'): void => {
      response.writeHead(status, body ? { 'Content-Type': type, 'Content-Length': String(body.length) } : {})
      response.end(body)
    }
    if (request.method !== 'GET') { reply(405); return }
    if (!authorized(request, token)) { reply(401); return }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/logo') { reply(404); return }
    const path = url.searchParams.get('path') ?? ''
    if (!LOGO_PATH.test(path)) { reply(404); return }
    if (!this.config) { reply(503); return }
    try {
      const result = await download(this.config, path)
      if (result.status !== 200 || !result.body) { reply(result.status); return }
      reply(200, result.body)
    } catch (error) {
      console.warn('旧头像下载失败', error)
      reply(502)
    }
  }
}