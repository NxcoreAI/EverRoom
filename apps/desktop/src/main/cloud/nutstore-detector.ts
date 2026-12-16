/**
 * 坚果云桌面客户端本机探测与一键安装引导（macOS / Windows）。
 *
 * 1. 自动探测本机是否已安装坚果云客户端（Nutstore.app / Nutstore.exe）及同步根目录；
 * 2. 未安装时提供应用内下载坚果云官方安装包并拉起系统安装器（直链不可达时自动回退打开官网下载页）；
 * 3. 已安装时支持一键拉起坚果云或让用户手动选择本地同步目录。
 */
import { existsSync, readdirSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, dialog, shell } from 'electron'

export interface LocalNutstoreDetection {
  readonly appInstalled: boolean
  readonly appPath: string | null
  readonly detectedSyncRoots: string[]
  readonly recommendedRoot: string | null
}

export interface NutstoreInstallResult {
  readonly ok: boolean
  readonly method: 'installer_opened' | 'download_page_opened'
  readonly installerPath: string | null
  readonly message: string
}

const NUTSTORE_DOWNLOAD_PAGE = 'https://www.jianguoyun.com/s/downloads'

/** 坚果云官方最新直链（若官方路径变更导致非 200，会自动降级打开官网下载页）。 */
function officialInstallerSpec(): { url: string; fileName: string } | null {
  if (process.platform === 'darwin') {
    const isArm = process.arch === 'arm64'
    return {
      url: isArm
        ? 'https://www.jianguoyun.com/static/exe/installer/NutstoreOSXInstaller_arm64.dmg'
        : 'https://www.jianguoyun.com/static/exe/installer/NutstoreOSXInstaller.dmg',
      fileName: isArm ? 'NutstoreOSXInstaller_arm64.dmg' : 'NutstoreOSXInstaller.dmg',
    }
  }
  if (process.platform === 'win32') {
    return {
      url: 'https://www.jianguoyun.com/static/exe/installer/NutstoreWindowsInstaller.exe',
      fileName: 'NutstoreWindowsInstaller.exe',
    }
  }
  return null
}

function isNonEmptyDir(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false
    const items = readdirSync(path).filter((name) => !name.startsWith('.'))
    return items.length > 0
  } catch {
    return false
  }
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/** 探测本机坚果云安装状态与常见同步根目录。 */
export function detectLocalNutstore(): LocalNutstoreDetection {
  const home = homedir()
  const appCandidates: string[] = process.platform === 'darwin'
    ? [
        '/Applications/Nutstore.app',
        join(home, 'Applications', 'Nutstore.app'),
      ]
    : process.platform === 'win32'
      ? [
          join(process.env.LOCALAPPDATA ?? '', 'Nutstore', 'Nutstore.exe'),
          join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Nutstore', 'Nutstore.exe'),
          join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Nutstore', 'Nutstore.exe'),
        ]
      : []

  const appPath = appCandidates.find((candidate) => candidate && existsSync(candidate)) ?? null

  const rootCandidates = [
    join(home, 'Nutstore Files'),
    join(home, '坚果云'),
    join(home, 'Documents', 'Nutstore Files'),
    join(home, 'Documents', '坚果云'),
    join(home, 'Desktop', 'Nutstore Files'),
    join(home, 'Library', 'CloudStorage', 'Nutstore'),
  ]

  const detectedSyncRoots: string[] = []
  const seen = new Set<string>()
  for (const candidate of rootCandidates) {
    if (seen.has(candidate)) continue
    if (isDir(candidate)) {
      seen.add(candidate)
      detectedSyncRoots.push(candidate)
    }
  }

  // 优先推荐非空的同步根目录；若都为空则取第一个存在的目录。
  const recommendedRoot =
    detectedSyncRoots.find((dir) => isNonEmptyDir(dir)) ??
    detectedSyncRoots[0] ??
    null

  return {
    appInstalled: appPath !== null,
    appPath,
    detectedSyncRoots,
    recommendedRoot,
  }
}

/** 一键下载坚果云官方安装包并拉起系统安装器；若直链不可用则打开官网下载页。 */
export async function installNutstoreInstaller(): Promise<NutstoreInstallResult> {
  const spec = officialInstallerSpec()
  if (!spec) {
    await shell.openExternal(NUTSTORE_DOWNLOAD_PAGE)
    return {
      ok: true,
      method: 'download_page_opened',
      installerPath: null,
      message: '已打开坚果云官方下载页，请下载安装后回到此页面。',
    }
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 90_000)
    try {
      const response = await fetch(spec.url, { redirect: 'follow', signal: controller.signal })
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }
      const bytes = Buffer.from(await response.arrayBuffer())
      if (bytes.byteLength < 1024 * 1024) {
        throw new Error('下载文件不完整')
      }
      const installerPath = join(app.getPath('temp'), spec.fileName)
      await writeFile(installerPath, bytes)
      const openError = await shell.openPath(installerPath)
      if (openError) {
        throw new Error(openError)
      }
      return {
        ok: true,
        method: 'installer_opened',
        installerPath,
        message: process.platform === 'darwin'
          ? '已下载并打开坚果云安装包：将 Nutstore 拖入「应用程序」后登录团队账号即可。'
          : '已下载并启动坚果云安装向导：完成安装并登录团队账号即可。',
      }
    } finally {
      clearTimeout(timer)
    }
  } catch {
    await shell.openExternal(NUTSTORE_DOWNLOAD_PAGE)
    return {
      ok: true,
      method: 'download_page_opened',
      installerPath: null,
      message: '已为您打开坚果云官方下载页，请下载安装并登录团队账号。',
    }
  }
}

/** 启动已安装的坚果云客户端。 */
export async function launchNutstoreApp(): Promise<{ ok: boolean; error?: string }> {
  const detection = detectLocalNutstore()
  if (!detection.appPath) {
    return { ok: false, error: '本机尚未安装坚果云客户端。' }
  }
  const error = await shell.openPath(detection.appPath)
  if (error) return { ok: false, error }
  return { ok: true }
}

/** 弹出系统目录选择器，让用户手动指定本机坚果云同步目录。 */
export async function pickLocalNutstoreDirectory(): Promise<string | null> {
  const detection = detectLocalNutstore()
  const result = await dialog.showOpenDialog({
    title: '选择本机坚果云同步目录',
    defaultPath: detection.recommendedRoot ?? homedir(),
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0] ?? null
}
