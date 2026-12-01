/**
 * 项目头像：有 logo 就显示图片，没有就显示名字的缩写。
 *
 * 项目表里的 logo：别的站点上的完整地址（直接给 img）、本地文件库的条目（按编号读出内容换成 data 地址），
 * 和云端对象路径（头像的唯一权威在 SaaS，按路径从云端取，取到的这份只当缓存）。
 * 读文件是异步的：先画缩写，图片读到了再换上，不留空圆。
 */
import { useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import type { FaPresenceMood } from '../../../shared/fa-workbench'
import { faInitials, type FaProjectWho } from './roster'

const LOCAL_FILE = /^file-[0-9a-f-]{12,}$/u
/** 云端对象路径（SaaS 的对象存储里那个位置）。头像的唯一权威在这里。 */
const CLOUD_KEY = /^fa-deal-files\/[^\s]+$/u
const WEB_URL = /^(https?:|data:)/i

/** 同一份文件读一次，多个头像共用一份结果；读不到的记下来，不再重试。 */
const cache = new Map<string, Promise<string | null>>()

function readLocalFile(fileId: string): Promise<string | null> {
  const cached = cache.get(fileId)
  if (cached) return cached
  const files = window.nxcore?.files
  const task = (files?.readDataUrl
    ? files.readDataUrl(fileId).then(({ dataUrl }) => dataUrl)
    : Promise.resolve(null)
  ).catch(() => null)
  cache.set(fileId, task)
  return task
}

/** 这张头像先画什么：完整的网址直接给，本地文件要先读，云端对象路径要先从云端取，剩下的（没有、旧路径）给 null。 */
function directSourceOf(logo: string | null): { kind: 'url'; url: string } | { kind: 'local'; fileId: string } | { kind: 'cloud'; key: string } | null {
  const text = logo?.trim() ?? ''
  if (!text) return null
  if (LOCAL_FILE.test(text)) return { kind: 'local', fileId: text }
  if (WEB_URL.test(text)) return { kind: 'url', url: text }
  if (CLOUD_KEY.test(text)) return { kind: 'cloud', key: text }
  return null
}

/**
 * 项目的头像。圆点是状态：等你确认、超期或欠材料时亮出来，平时不画。
 */
export function FaFace({
  who,
  mood,
  large = false,
}: {
  who: FaProjectWho
  mood: FaPresenceMood
  large?: boolean
}) {
  const source = directSourceOf(who.logo)
  const localId = source?.kind === 'local' ? source.fileId : null
  const cloudKey = source?.kind === 'cloud' ? source.key : null
  const [cloudUrl, setCloudUrl] = useState<{ key: string; url: string } | null>(null)
  const [localUrl, setLocalUrl] = useState<{ fileId: string; url: string } | null>(null)
  const [broken, setBroken] = useState<string | null>(null)

  /* 云端对象路径：让网关按路径取一次（取到会缓存到本地文件库，下次从缓存读）。 */
  useEffect(() => {
    if (!cloudKey) return
    let cancelled = false
    const sync = window.nxcore?.faSync
    void (sync?.materializeLogo ? sync.materializeLogo(cloudKey).catch(() => null) : Promise.resolve(null))
      .then((result) => {
        if (cancelled || !result) return
        return readLocalFile(result.fileId).then((url) => {
          if (!cancelled && url) setCloudUrl({ key: cloudKey, url })
        })
      })
    return () => { cancelled = true }
  }, [cloudKey])

  useEffect(() => {
    if (!localId) return
    let cancelled = false
    void readLocalFile(localId).then((url) => {
      if (!cancelled && url) setLocalUrl({ fileId: localId, url })
    })
    return () => { cancelled = true }
  }, [localId])

  const src = source?.kind === 'url'
    ? source.url
    : source?.kind === 'cloud'
      ? cloudUrl?.key === cloudKey ? cloudUrl.url : null
      : localUrl?.fileId === localId ? localUrl.url : null
  const showImage = src !== null && src !== broken
  return (
    <span
      className={large ? 'fa-face fa-face-lg' : 'fa-face'}
      data-mood={mood}
      aria-hidden="true"
    >
      {showImage
        ? <img className="fa-face-img" src={src} alt="" loading="lazy" onError={() => { setBroken(src) }} />
        : <Initials name={who.name} />}
      {mood === 'calm' ? null : <i className="fa-face-dot" />}
    </span>
  )
}

/** 名字的缩写：灰底深色字。 */
function Initials({ name }: { name: string }) {
  return (
    <svg className="fa-face-initials" viewBox="0 0 100 100" aria-hidden="true">
      <text x="50" y="50" textAnchor="middle" dominantBaseline="central">{faInitials(name)}</text>
    </svg>
  )
}

/** 机构与人物的头像：圆形里放名称的第一个字。 */
export function FaGram({ name, large = false }: { name: string; large?: boolean }) {
  const initial = Array.from(name.trim())[0] ?? '?'
  return (
    <span className={large ? 'fa-gram fa-gram-lg' : 'fa-gram'} aria-hidden="true">
      {initial}
    </span>
  )
}

/** 总助手的头像：黑底星形，有待确认事项时带琥珀色角标。 */
export function FaGeneralFace({ size, hasPending = false }: { size?: 'sm' | 'lg'; hasPending?: boolean }) {
  const sizeClass = size === 'sm' ? ' fa-gface-sm' : size === 'lg' ? ' fa-gface-lg' : ''
  return (
    <span className={`fa-gface${sizeClass}${hasPending ? ' fa-gface-has' : ''}`} aria-hidden="true">
      <Sparkles strokeWidth={1.8} />
      <i className="fa-face-dot" />
    </span>
  )
}