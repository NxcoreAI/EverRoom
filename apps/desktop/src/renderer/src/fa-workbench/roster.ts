/**
 * 工作台里各处画的“这个项目是谁”的数据。
 * 项目表在页面的一层挂着（useFaProjectList 的结果），外壳和内容区不在它的下面，
 * 所以每次重算以后把结果登记进来，没挂在那一层下面的地方按房间编号来取。
 */
import type { FaListedProject } from './content/FaProjectList'

const registry = new Map<string, FaListedProject>()

/** 清单重算以后登记一份，后续按房间编号取到最新的。 */
export function rememberProjects(projects: readonly FaListedProject[]): void {
  registry.clear()
  for (const project of projects) registry.set(project.roomId, project)
}

/** 房间编号对应的项目；清单里还没有它（刚建的）时返回 null。 */
export function projectOfRoom(roomId: string): FaListedProject | null {
  return registry.get(roomId) ?? null
}

/**
 * 名字的缩写：中文取前两个字，英文、数字取前两个词的词首（“Pavo 适境创新”取 P 和适），
 * 再不行取头两个字母。空名字给一个问号。
 */
export function faInitials(name: string): string {
  const text = name.trim()
  if (!text) return '?'
  const chars = Array.from(text)
  if (/^[㐀-鿿]/.test(chars[0] ?? '')) return chars.slice(0, 2).join('')
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length > 1) return words.slice(0, 2).map((word) => Array.from(word)[0] ?? '').join('')
  return chars.slice(0, 2).join('').toUpperCase()
}

/**
 * 项目表里 logo 那一列能不能当头像用：完整网址（http、https、data）、
 * 本地文件库的条目编号（file-…），或云端对象路径（fa-deal-files/…，由头像组件从云端取回）。
 * 旧系统留下的相对路径（logos/…）指向的桶已经不在了，按没有头像处理，显示名字的缩写。
 */
export function faLogoUrl(raw: string | null | undefined): string | null {
  const url = raw?.trim() ?? ''
  return /^(https?:|data:|file-|fa-deal-files\/)/i.test(url) ? url : null
}

/** 项目的名字和头像：姓名、简称、头像地址，外加有没有要处理的事。 */
export interface FaProjectWho {
  roomId: string
  name: string
  logo: string | null
}

/** 项目是谁：没找到项目时名字用传进来的标题、按没有头像画。 */
export function whoOf(roomId: string, fallbackName: string): FaProjectWho {
  const project = projectOfRoom(roomId)
  return {
    roomId,
    name: project?.deal.short_name || fallbackName,
    logo: faLogoUrl(project?.deal.logo_url),
  }
}