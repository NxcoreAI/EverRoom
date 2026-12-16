import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { shell } from 'electron'
import JSZip from 'jszip'
import type {
  AgentAccessDownloadSkillsBundleOutcomeDto,
  AgentAccessOpenSkillsBundleOutcomeDto,
  AgentAccessSkillsBundleDto,
  AgentAccessSkillsBundleStatusDto,
} from '../../shared/agent-access'

const ARCHIVE_ROOT_DIR = 'everroom-context-skills'
const ARCHIVE_FILE_NAME = 'everroom-context-skills.zip'

/**
 * 将全量 EverRoom Context Skills 打成单个 `.zip` 压缩包落盘到应用数据目录，
 * 并提供「在 Finder / 文件管理器中打开所在目录」的能力。
 */
export class AgentAccessSkillsBundleService {
  readonly directoryPath: string
  readonly zipPath: string
  private lastSkillDirs: string[] = []
  private lastGatewayUrl: string | null = null

  constructor(
    dataDir: string,
    private readonly revealInFolder: (fullPath: string) => void = (target) => {
      shell.showItemInFolder(target)
    },
  ) {
    this.directoryPath = join(dataDir, 'external-skills')
    this.zipPath = join(this.directoryPath, ARCHIVE_FILE_NAME)
  }

  status(meta?: { skillDirs?: string[]; gatewayUrl?: string | null }): AgentAccessSkillsBundleStatusDto {
    if (meta?.skillDirs) this.lastSkillDirs = meta.skillDirs
    if (meta && 'gatewayUrl' in meta) this.lastGatewayUrl = meta.gatewayUrl ?? null

    if (!existsSync(this.zipPath)) {
      return {
        exists: false,
        zipPath: this.zipPath,
        directoryPath: this.directoryPath,
        fileName: ARCHIVE_FILE_NAME,
        sizeBytes: null,
        updatedAt: null,
        skillDirs: [...this.lastSkillDirs],
        gatewayUrl: this.lastGatewayUrl,
      }
    }
    const stats = statSync(this.zipPath)
    return {
      exists: true,
      zipPath: this.zipPath,
      directoryPath: this.directoryPath,
      fileName: ARCHIVE_FILE_NAME,
      sizeBytes: stats.size,
      updatedAt: stats.mtime.toISOString(),
      skillDirs: [...this.lastSkillDirs],
      gatewayUrl: this.lastGatewayUrl,
    }
  }

  async exportBundle(bundle: AgentAccessSkillsBundleDto): Promise<AgentAccessSkillsBundleStatusDto> {
    const zip = new JSZip()
    const root = zip.folder(ARCHIVE_ROOT_DIR) ?? zip
    for (const file of bundle.files) {
      root.file(file.path, file.content, {
        ...(file.path.endsWith('.mjs') ? { unixPermissions: '755' } : {}),
      })
    }
    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
      platform: 'UNIX',
    })
    mkdirSync(this.directoryPath, { recursive: true })
    writeFileSync(this.zipPath, buffer)
    return this.status({ skillDirs: bundle.skillDirs, gatewayUrl: bundle.gatewayUrl })
  }

  async openFolder(
    ensureBundle: () => Promise<AgentAccessSkillsBundleDto>,
  ): Promise<AgentAccessOpenSkillsBundleOutcomeDto> {
    if (!existsSync(this.zipPath)) {
      await this.exportBundle(await ensureBundle())
    }
    this.revealInFolder(this.zipPath)
    return {
      opened: true,
      zipPath: this.zipPath,
      directoryPath: this.directoryPath,
      status: this.status(),
    }
  }

  async saveBundleAs(
    ensureBundle: () => Promise<AgentAccessSkillsBundleDto>,
    pickSavePath: (defaultFileName: string) => Promise<string | null>,
  ): Promise<AgentAccessDownloadSkillsBundleOutcomeDto> {
    const status = await this.exportBundle(await ensureBundle())
    const targetPath = await pickSavePath(ARCHIVE_FILE_NAME)
    if (!targetPath) {
      return {
        saved: false,
        cancelled: true,
        savedPath: null,
        status,
      }
    }
    mkdirSync(dirname(targetPath), { recursive: true })
    copyFileSync(this.zipPath, targetPath)
    this.revealInFolder(targetPath)
    return {
      saved: true,
      savedPath: targetPath,
      status,
    }
  }
}
