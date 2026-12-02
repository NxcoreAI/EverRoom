#!/usr/bin/env node
/**
 * 把从旧系统 deal-files 桶导出的项目文件原件，逐条补进本地的 Perago/ERP 文件库。
 *
 * 用法（应用要开着，走的是运行中的网关接口，避免两个进程同时写库）：
 *   node scripts/fa-import-legacy-files.mjs --extract <解压目录> --base-url http://127.0.0.1:<端口> --token <网关令牌>
 *
 * - 端口和令牌取自网关的连接信息（主进程启动网关时生成的）。
 * - 按每条记录的 file_url 最后一段（时间戳文件名）找文件；找不到的列出来。
 * - 原件编号写进 local_file_id（只在本地的列），不改云端记着的 file_url：
 *   云端同步是云端为准，改 file_url 会在下一轮拉取时被冲掉。
 * - 已经有 local_file_id 的记录直接跳过，重复运行是安全的。
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const extractDir = arg('extract')
const baseUrl = (arg('base-url') ?? '').replace(/\/+$/, '')
const token = arg('token')
const dryRun = args.includes('--dry-run')
if (!extractDir || !baseUrl || !token) {
  console.error('用法：node scripts/fa-import-legacy-files.mjs --extract <目录> --base-url <网关地址> --token <令牌> [--dry-run]')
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

/** 解压目录里所有文件，按文件名建索引（每个 zip 解到自己的子目录里）。 */
async function indexFiles(root) {
  const index = new Map()
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.toLowerCase().endsWith('.pdf') && !index.has(entry.name)) index.set(entry.name, path)
    }
  }
  await walk(root)
  return index
}

const LOCAL_ID = /^file-[0-9a-f-]{12,}$/u
try {
  const files = await indexFiles(extractDir)
  console.log(`解压目录里有 ${files.size} 个 PDF。`)
  const page = await api('/v1/fa/deal_documents?pageSize=2000')
  const docs = page.data.items
  console.log(`库里 ${docs.length} 条项目文件记录。`)

  const report = { imported: 0, skipped: 0, missing: [], failed: [], emptyRoom: [] }
  for (const doc of docs) {
    const label = `${doc.file_name}（${doc.file_url}）`
    if (String(doc.local_file_id ?? '').trim()) { report.skipped += 1; continue }
    const key = String(doc.file_url ?? '').split('/').pop()
    const path = files.get(key)
    if (!path) { report.missing.push(label); continue }
    if (dryRun) { report.imported += 1; continue }
    try {
      const buffer = await readFile(path)
          /* 走专用的导入接口：文件进本地文件库，记录只写本地列，不进云端推送队列。 */
      const response = await fetch(`${baseUrl}/v1/fa-sync/documents/${encodeURIComponent(doc.id)}/legacy-import`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'content-type': 'application/pdf',
          'x-fa-deal-id': doc.deal_id,
          'x-fa-file-name': encodeURIComponent(doc.file_name),
        },
        body: buffer,
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok) throw new Error(`导入失败（${response.status}）：${JSON.stringify(payload).slice(0, 200)}`)
      const fileId = payload?.data?.fileId
      if (!fileId) throw new Error(`导入结果里没有文件编号：${JSON.stringify(payload).slice(0, 200)}`)
      report.imported += 1
      console.log(`已导入 ${label} → ${fileId}${payload.data.existing ? '（本地已有）' : ''}`)
    } catch (error) {
      report.failed.push(`${label}：${error.message}`)
    }
  }
  console.log(`\n导入 ${report.imported} 条，已在本地的 ${report.skipped} 条，缺文件 ${report.missing.length} 条，失败 ${report.failed.length} 条。`)
  for (const line of report.missing) console.log(`缺文件：${line}`)
  for (const line of report.failed) console.log(`失败：${line}`)
  if (report.failed.length) process.exit(2)
} catch (error) {
  console.error(error.message ?? error)
  process.exit(3)
}