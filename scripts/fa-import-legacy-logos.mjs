#!/usr/bin/env node
/**
 * 从旧系统（Supabase 项目 luejdqqszwkigllrzibb）的 deal-files 桶里，把项目头像 logos/… 全部下到本地，
 * 整批压缩、交给运行中的 Perago（网关）补进本地文件库，项目表的 logo_url 改成本地条目。
 *
 * 应用要开着（走运行中的网关接口，避免两个进程同时写库）。用法：
 *   SUPABASE_SERVICE_ROLE_KEY=<服务端密钥> \
 *   node scripts/fa-import-legacy-logos.mjs --base-url http://127.0.0.1:<端口> --token <网关令牌>
 *
 * - 端口和令牌在应用的网关连接信息里（设置里能看到；或从日志里找 Gateway listening）。
 * - 服务端密钥只在本机环境变量里用，不要贴到聊天、不要提交进仓库。
 * - 只下 logos/ 下面的图片；桶里没有头像的项目在结果里列出来，界面上继续显示名字的缩写。
 * - 已经有本地条目的项目跳过，重复运行是安全的。
 */
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const url = (process.env.SUPABASE_URL ?? 'https://luejdqqszwkigllrzibb.supabase.co').replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const bucket = process.env.SUPABASE_BUCKET ?? 'deal-files'
const args = process.argv.slice(2)
const arg = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const baseUrl = (arg('base-url') ?? '').replace(/\/+$/, '')
const token = arg('token')
const dryRun = args.includes('--dry-run')
const LOGO_PATH = /^logos\/[A-Za-z0-9._\-/]+\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/i

if (!key || !baseUrl || !token) {
  console.error('用法：SUPABASE_SERVICE_ROLE_KEY=<服务端密钥> node scripts/fa-import-legacy-logos.mjs --base-url <网关地址> --token <令牌> [--dry-run]')
  process.exit(1)
}

async function api(path, init = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) },
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) throw new Error(`${init.method ?? 'GET'} ${path} 失败（${response.status}）：${JSON.stringify(payload).slice(0, 300)}`)
  return payload
}

/** Supabase 的列表接口一次最多 100 条，按前缀逐层翻。 */
async function listFiles(prefix = '', found = []) {
  let offset = 0
  for (;;) {
    const response = await fetch(`${url}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix, limit: 100, offset, sortBy: { column: 'name', order: 'asc' } }),
    })
    if (!response.ok) throw new Error(`列桶失败（${response.status}）：${(await response.text()).slice(0, 200)}`)
    const items = await response.json()
    if (!Array.isArray(items) || !items.length) break
    for (const item of items) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      if (item.id === null) await listFiles(path, found)
      else found.push({ path, bytes: item.metadata?.size ?? 0 })
    }
    if (items.length < 100) break
    offset += items.length
  }
  return found
}

async function download(path) {
  const response = await fetch(`${url}/storage/v1/object/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  })
  if (!response.ok) return null
  return Buffer.from(await response.arrayBuffer())
}

try {
  console.log(`列出 ${bucket} 桶里的头像……`)
  const all = await listFiles('logos')
  const logos = all.filter((item) => LOGO_PATH.test(item.path))
  console.log(`桶里有 ${logos.length} 份头像。`)

  const page = await api('/v1/fa/deals?pageSize=2000')
  const deals = page.data.items.filter((row) => String(row.logo_url ?? '').trim())
  console.log(`库里 ${deals.length} 个项目记着头像。`)
  if (dryRun) {
    for (const row of deals) console.log(`${row.short_name}\t${row.logo_url}`)
    process.exit(0)
  }

  const dir = await mkdtemp(join(tmpdir(), 'fa-logos-'))
  const missing = []
  let saved = 0
  for (const item of logos) {
    const bytes = await download(item.path)
    if (!bytes) { missing.push(item.path); continue }
    const name = item.path.split('/').pop() ?? createHash('sha256').update(item.path).digest('hex')
    await writeFile(join(dir, name), bytes)
    saved += 1
  }
  console.log(`下好 ${saved} 份头像${missing.length ? `，取不到 ${missing.length} 份` : ''}。`)

  /* 把下好的头像整批交给网关：它在本地文件库里登记，项目行上的 logo_url 改成本地条目。 */
  const result = await api('/v1/fa-sync/import-logos?from=' + encodeURIComponent(dir), { method: 'POST', body: JSON.stringify({}) })
  const summary = result.data
  console.log(`补好 ${summary.imported} 个项目的头像；桶里没有 ${summary.missing} 个，出错 ${summary.failed} 个。`)
  for (const item of summary.items.filter((entry) => entry.done !== 'skipped' && entry.done !== 'imported')) {
    console.log(`  没补上：${item.roomId}（${item.message ?? item.done}）`)
  }
  await rm(dir, { recursive: true, force: true })
} catch (error) {
  console.error(error.message ?? error)
  process.exit(1)
}