import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentAccessSkillsBundleService } from './skills-bundle'

const dirs: string[] = []
function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agent-access-bundle-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

const fixtureBundle = {
  archiveName: 'everroom-context-skills.zip',
  gatewayUrl: 'http://127.0.0.1:8790/v1/mcp/agents',
  skillDirs: ['everroom-context', 'everroom-profile-memory'],
  files: [
    { path: 'everroom-context/SKILL.md', content: '# hub' },
    { path: 'everroom-context/scripts/everroom-call.mjs', content: 'console.log("ok")\n' },
    { path: 'everroom-profile-memory/SKILL.md', content: '# profile' },
    { path: 'mcp.example.json', content: '{}' },
  ],
}

describe('AgentAccessSkillsBundleService', () => {
  it('exportBundle 生成标准 zip 压缩包并包含全量目录结构', async () => {
    const dataDir = makeDataDir()
    const service = new AgentAccessSkillsBundleService(dataDir, vi.fn())
    expect(service.status().exists).toBe(false)

    const status = await service.exportBundle(fixtureBundle)
    expect(status.exists).toBe(true)
    expect(status.fileName).toBe('everroom-context-skills.zip')
    expect(status.sizeBytes).toBeGreaterThan(0)
    expect(status.skillDirs).toEqual(['everroom-context', 'everroom-profile-memory'])

    const zip = await JSZip.loadAsync(readFileSync(status.zipPath))
    expect(Object.keys(zip.files)).toContain('everroom-context-skills/everroom-context/SKILL.md')
    expect(Object.keys(zip.files)).toContain('everroom-context-skills/everroom-context/scripts/everroom-call.mjs')
    expect(Object.keys(zip.files)).toContain('everroom-context-skills/mcp.example.json')
    const hubText = await zip.file('everroom-context-skills/everroom-context/SKILL.md')!.async('string')
    expect(hubText).toBe('# hub')
  })

  it('openFolder 缺失时先自动打包再调用 revealInFolder 打开所在目录', async () => {
    const dataDir = makeDataDir()
    const reveal = vi.fn()
    const service = new AgentAccessSkillsBundleService(dataDir, reveal)

    const outcome = await service.openFolder(async () => fixtureBundle)
    expect(outcome.opened).toBe(true)
    expect(outcome.status.exists).toBe(true)
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(reveal).toHaveBeenCalledWith(outcome.zipPath)
  })

  it('saveBundleAs 重新打包并复制到目标路径后打开所在目录', async () => {
    const dataDir = makeDataDir()
    const downloadDir = makeDataDir()
    const targetZip = join(downloadDir, 'everroom-context-skills.zip')
    const reveal = vi.fn()
    const service = new AgentAccessSkillsBundleService(dataDir, reveal)

    const outcome = await service.saveBundleAs(
      async () => fixtureBundle,
      async (fileName) => {
        expect(fileName).toBe('everroom-context-skills.zip')
        return targetZip
      },
    )
    expect(outcome.saved).toBe(true)
    expect(outcome.savedPath).toBe(targetZip)
    expect(outcome.status.exists).toBe(true)
    expect(reveal).toHaveBeenCalledWith(targetZip)

    const zip = await JSZip.loadAsync(readFileSync(targetZip))
    expect(Object.keys(zip.files)).toContain('everroom-context-skills/everroom-context/SKILL.md')
  })

  it('saveBundleAs 取消保存时返回 cancelled=true 且不调用 revealInFolder', async () => {
    const dataDir = makeDataDir()
    const reveal = vi.fn()
    const service = new AgentAccessSkillsBundleService(dataDir, reveal)

    const outcome = await service.saveBundleAs(async () => fixtureBundle, async () => null)
    expect(outcome.saved).toBe(false)
    expect(outcome.cancelled).toBe(true)
    expect(outcome.savedPath).toBeNull()
    expect(reveal).not.toHaveBeenCalled()
  })
})
