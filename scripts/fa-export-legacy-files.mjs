#!/usr/bin/env node
/**
 * 从线上 F 盘系统（Supabase 项目）把 deal-files 桶里的项目文件全部下载到本地。
 *
 * 用法：
 *   SUPABASE_URL=https://luejdqqszwkigllrzibb.supabase.co \
 *   SUPABASE_SERVICE_ROLE_KEY=<服务端密钥> \
 *   node scripts/fa-export-legacy-files.mjs [输出目录]
 *
 * 服务端密钥（service_role / sb_secret_...）在 Supabase 面板 Settings → API 里复制。
 * 它等同于管理员权限，只在本机环境变量里用，不要贴到聊天、不要提交进仓库。
 *
 * 下载完把输出目录压缩成 zip，交给 Perago/ERP 运营后台「项目文件补全」上传。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'

const url = process.env.SUPABASE_URL?.replace(/\/+$/, '')
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
const bucket = process.env.SUPABASE_BUCKET ?? 'deal-files'
const outDir = process.argv[2] ?? join(homedir(), 'Desktop', `${bucket}-export`)

if (!url || !key) {
  console.error('缺少环境变量：SUPABASE_URL 和 SUPABASE_SERVICE_ROLE_KEY 都要给。')
  process.exit(1)
}

async function api(path, init = {}) {
  const response = await fetch(`${url}${path}`, {
    ...init,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`${init.method ?? 'GET'} ${path} 失败（${response.status}）：${body.slice(0, 300)}`)
  }
  return response
}

/** 递归列出桶里的文件。Supabase 的列表接口一次最多 100 条，按前缀逐层翻。 */
async function listFiles(prefix = '', found = []) {
  let offset = 0
  for (;;) {
    const response = await api(`/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      body: JSON.stringify({ prefix, limit: 100, offset, sortBy: { column: 'name', order: 'asc' } }),
    })
    const items = await response.json()
    if (!Array.isArray(items)) throw new Error(`列表返回的形状不对：${JSON.stringify(items).slice(0, 200)}`)
    if (!items.length) break
    for (const item of items) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      /* 文件夹条目的 id 是 null，大小也是 0。 */
      if (item.id === null) await listFiles(path, found)
      else found.push({ path, bytes: item.metadata?.size ?? 0 })
    }
    if (items.length < 100) break
    offset += items.length
  }
  return found
}

async function download(path) {
  const response = await api(`/storage/v1/object/${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`)
  return Buffer.from(await response.arrayBuffer())
}

try {
  /* 先确认密钥有效：列桶。没有权限会在这里就报清楚。 */
  const buckets = await (await (async () => api('/storage/v1/bucket'))()).json()
  if (!buckets.some((item) => item.id === bucket || item.name === bucket)) {
    console.error(`密钥有效，但账号看不到 ${bucket} 桶。现有桶：${buckets.map((item) => item.id).join('、') || '（空）'}`)
    process.exit(2)
  }
  console.log(`开始列出 ${bucket} 桶……`)
  const files = await listFiles()
  console.log(`共 ${files.length} 个文件，合计 ${(files.reduce((sum, file) => sum + file.bytes, 0) / 1024 / 1024).toFixed(1)} MB。`)
  let done = 0
  let failed = 0
  for (const file of files) {
    const target = join(outDir, file.path)
    try {
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, await download(file.path))
    } catch (error) {
      failed += 1
      console.error(`失败：${file.path} —— ${error.message}`)
    }
    done += 1
    if (done % 25 === 0 || done === files.length) console.log(`进度 ${done}/${files.length}`)
  }
  console.log(`完成：${done - failed} 个成功，${failed} 个失败。目录：${outDir}`)
  if (failed) console.error('失败的可以重跑同一条命令；已经下好的会覆盖，不影响。')
  if (files.length === 0) console.log(`桶里没有文件。如果项目文件在别的桶里，用 SUPABASE_BUCKET=<桶名> 再跑一次。`)
} catch (error) {
  console.error(error.message ?? error)
  process.exit(3)
}