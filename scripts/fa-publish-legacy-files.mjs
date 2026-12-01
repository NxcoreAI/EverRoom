#!/usr/bin/env node
/**
 * 把本地文件库里的项目文件原件推到云端 SaaS（成员上传），并让记录写上云端原件位置。
 *
 * 原件存到 SaaS 的对象存储（OSS），之后所有客户端都从云端读，本地那份只当缓存。
 * 用法（应用要开着）：
 *   node scripts/fa-publish-legacy-files.mjs --base-url http://127.0.0.1:<网关端口> --token <网关令牌>
 *
 * 网关自己连云端需要桌面端把登录态推进来；网关没连上时会直接从本机登录凭据换一个新令牌推给网关，
 * 这样应用刚重启、同步循环还没跑第一轮时也能用。
 */
import { readFile } from 'node:fs/promises'
import { createDecipheriv } from 'node:crypto'
import { homedir } from 'node:os'

const args = process.argv.slice(2)
const arg = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const baseUrl = (arg('base-url') ?? '').replace(/\/+$/, '')
const token = arg('token')
const cloudBase = (arg('cloud-base') ?? 'https://api.perago.vyitec.com/api/v1').replace(/\/+$/, '')
if (!baseUrl || !token) {
  console.error('用法：node scripts/fa-publish-legacy-files.mjs --base-url <网关地址> --token <令牌>')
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

/* 本机登录凭据：和桌面端同一个本地加密方案，解出刷新令牌换一个新的访问令牌。 */
async function localSession() {
  const dir = `${homedir()}/Library/Application Support/Perago/credentials.json`
  const data = JSON.parse(await readFile(dir, 'utf8')).data
  const key = Buffer.from('a7778350862f66137ade6feaaf9527ad5bf4ed720f8d051c5840bf68d251de5a', 'hex')
  const cipher = Buffer.from(data['everroom:saas:refresh-token'].value.slice(7), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key, cipher.subarray(0, 12))
  decipher.setAAD(Buffer.from('everroom-desktop-local-secret:v1', 'utf8'))
  decipher.setAuthTag(cipher.subarray(-16))
  const refreshToken = Buffer.concat([decipher.update(cipher.subarray(12, -16)), decipher.final()]).toString('utf8')
  const profile = JSON.parse(data['everroom:saas:account-profile'].value)
  const response = await fetch(`${cloudBase}/app/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken }),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || !payload?.data?.accessToken) throw new Error(`本机登录已过期（${response.status}）：在应用里重新登录一次`)
  return { baseUrl: cloudBase, accessToken: payload.data.accessToken, userId: profile.userId }
}

try {
  let status = await api('/v1/fa-sync/status')
  if (!status.connected) {
    console.log('网关没连上云端，用本机登录凭据补一个会话……')
    const session = await localSession()
    await api('/v1/fa-sync/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(session),
    })
    status = await api('/v1/fa-sync/status')
    if (!status.connected) throw new Error('会话推给网关后仍未连上')
  }
  const docs = (await api('/v1/fa/deal_documents?pageSize=2000')).data.items
  const pending = docs.filter((doc) => String(doc.local_file_id ?? '').startsWith('file-'))
  console.log(`记录 ${docs.length} 条，其中有本地原件 ${pending.length} 条。`)
  let published = 0
  let skipped = 0
  const failed = []
  for (const doc of pending) {
    try {
      const result = (await api(`/v1/fa-sync/documents/${encodeURIComponent(doc.id)}/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })).data
      if (result.published) published += 1
      else skipped += 1
      console.log(`${result.published ? '已推送' : '云端已有'} ${doc.file_name}`)
    } catch (error) {
      failed.push(`${doc.file_name}：${error.message}`)
    }
  }
  console.log(`\n推到云端 ${published} 份，云端已有 ${skipped} 份，失败 ${failed.length} 份。`)
  for (const line of failed) console.log(`失败：${line}`)
  if (failed.length) process.exit(3)
} catch (error) {
  console.error(error.message ?? error)
  process.exit(4)
}