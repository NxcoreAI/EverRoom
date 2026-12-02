/** 数据里的文字要放进 markdown，先转义会被当成格式的字符。 */
export function faMd(value: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>|~]/g, '\\$&')
}

export const FA_LINK_PREFIX = 'fa://'

export type FaLinkKind = 'project' | 'institution'

export function faLinkHref(kind: FaLinkKind, roomId: string): string {
  return `${FA_LINK_PREFIX}${kind}/${encodeURIComponent(roomId)}`
}

/** 站内链接的目标；不是站内链接返回 null。 */
export function faLinkTarget(href: string): { kind: FaLinkKind; roomId: string } | null {
  const match = href.startsWith(FA_LINK_PREFIX) ? /^fa:\/\/(project|institution)\/(.+)$/u.exec(href) : null
  if (!match) return null
  try {
    return { kind: match[1] as FaLinkKind, roomId: decodeURIComponent(match[2]!) }
  } catch {
    return null
  }
}