import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { collectImportCandidates, collectImportPlan, FilesGatewayBridge } from './files-gateway-bridge'
import type { GatewaySupervisor } from './gateway-supervisor'
import {
  HighRiskImportCoordinator,
} from '../high-risk-import-coordinator'
import type {
  HighRiskImportQueue,
  PendingManualImportBatch,
} from '../high-risk-import-coordinator'

const temporaryDirectories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('collectImportCandidates', () => {
  it('recursively collects supported files while ignoring hidden and unsupported entries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-'))
    temporaryDirectories.push(directory)
    await mkdir(join(directory, 'nested'))
    await mkdir(join(directory, '.hidden'))
    await writeFile(join(directory, 'root.md'), '# root')
    await writeFile(join(directory, 'nested', 'notes.txt'), 'notes')
    await writeFile(join(directory, 'nested', 'report.pdf'), 'pdf')
    await writeFile(join(directory, 'nested', 'export.json'), '{"a":1}')
    await writeFile(join(directory, 'nested', 'ignored.mp4'), 'video')
    await writeFile(join(directory, '.hidden', 'secret.md'), 'secret')

    // 系统导出的 JSON 也算资料（2026-11 起收）；音频、视频不收。
    await expect(collectImportCandidates([directory])).resolves.toEqual([
      { filePath: join(directory, 'nested', 'notes.txt'), filename: 'nested/notes.txt' },
      { filePath: join(directory, 'nested', 'export.json'), filename: 'nested/export.json' },
      { filePath: join(directory, 'nested', 'report.pdf'), filename: 'nested/report.pdf' },
      { filePath: join(directory, 'root.md'), filename: 'root.md' },
    ].sort((left, right) => left.filename.localeCompare(right.filename)))
  })

  it('drops a directly selected unsupported file before upload', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-unsupported-'))
    temporaryDirectories.push(directory)
    const videoPath = join(directory, 'clip.mp4')
    await writeFile(videoPath, 'video')

    await expect(collectImportCandidates([videoPath])).resolves.toEqual([])
  })

  it('ignores dependency and build directories during a one-time directory scan', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-ignored-'))
    temporaryDirectories.push(directory)
    await mkdir(join(directory, 'node_modules', 'dependency'), { recursive: true })
    await mkdir(join(directory, 'build'), { recursive: true })
    await mkdir(join(directory, 'notes'), { recursive: true })
    await writeFile(join(directory, 'node_modules', 'dependency', 'README.md'), '# dependency')
    await writeFile(join(directory, 'build', 'generated.txt'), 'generated')
    await writeFile(join(directory, 'notes', 'kept.md'), '# kept')

    await expect(collectImportCandidates([directory])).resolves.toEqual([
      { filePath: join(directory, 'notes', 'kept.md'), filename: 'notes/kept.md' },
    ])
  })

  it('deduplicates overlapping and missing selections', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-duplicate-'))
    temporaryDirectories.push(directory)
    const filePath = join(directory, 'notes.md')
    await writeFile(filePath, '# notes')

    await expect(collectImportCandidates([
      directory,
      filePath,
      filePath,
      join(directory, 'missing.md'),
    ])).resolves.toEqual([
      { filePath, filename: 'notes.md' },
    ])
  })

  it('collects image files by default (heic included on darwin)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-images-'))
    temporaryDirectories.push(directory)
    await writeFile(join(directory, 'photo.png'), 'png')
    await writeFile(join(directory, 'shot.bmp'), 'bmp')
    await writeFile(join(directory, 'camera.heic'), 'heic')

    const plan = await collectImportPlan([directory])
    const filenames = plan.candidates.map((candidate) => candidate.filename)
    expect(filenames).toContain('photo.png')
    expect(filenames).toContain('shot.bmp')
    if (process.platform === 'darwin') {
      expect(filenames).toContain('camera.heic')
    } else {
      expect(plan.unsupported.map((candidate) => candidate.filename)).toContain('camera.heic')
    }
  })

  it('counts supported non-Office/PDF files as high risk', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-risk-'))
    temporaryDirectories.push(directory)
    await writeFile(join(directory, 'proposal.docx'), 'office')
    await Promise.all(Array.from({ length: 101 }, (_, index) =>
      writeFile(join(directory, `note-${index}.md`), '# note')))

    await expect(collectImportPlan([directory])).resolves.toMatchObject({
      highRiskFileCount: 101,
      candidates: expect.arrayContaining([
        { filePath: join(directory, 'proposal.docx'), filename: 'proposal.docx' },
        { filePath: join(directory, 'note-0.md'), filename: 'note-0.md' },
      ]),
    })
  })
})

describe('FilesGatewayBridge.importPathsOnce', () => {
  it('imports an Obsidian project with stable project provenance and memory-only pipelines', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-obsidian-memory-'))
    temporaryDirectories.push(directory)
    await mkdir(join(directory, 'Project'))
    await writeFile(join(directory, 'Project', 'brief.md'), '# Brief')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({ items: [{ extension: '.md', manualImport: true }] }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const metadata = JSON.parse(String((init?.body as FormData).get('metadata'))) as Record<string, unknown>
      expect(metadata).toMatchObject({
        sourceKind: 'manual-upload',
        sourceKey: 'obsidian:vault-project:resource-brief',
        provider: 'Obsidian · Product Vault',
        connectionId: 'vault-project',
        relativePath: 'Project/brief.md',
        pipelines: { room: false, wiki: false, memory: true },
      })
      expect(metadata).not.toHaveProperty('roomId')
      return new Response(JSON.stringify({
        fileEntryId: 'file-obsidian', fileVersionId: 'version-obsidian',
        versionDeduped: false, jobId: 'job-obsidian',
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor

    await expect(new FilesGatewayBridge(supervisor).importObsidianProject({
      rootPath: directory,
      projectId: 'vault-project',
      projectName: 'Product Vault',
      pipelines: { room: false, wiki: false, memory: true },
      resourceIdsByRelativePath: { 'Project/brief.md': 'resource-brief' },
    })).resolves.toEqual([expect.objectContaining({ filename: 'Project/brief.md', error: null })])
  })

  it('does not put large Markdown-heavy Obsidian projects into high-risk review', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-obsidian-large-'))
    temporaryDirectories.push(directory)
    await Promise.all(Array.from({ length: 101 }, (_, index) => writeFile(join(directory, `note-${index}.md`), `# ${index}`)))
    const enqueueManual = vi.fn()
    const highRiskImports = {
      enqueueManual,
      enqueueAuto: vi.fn(),
      setManualResolver: vi.fn(),
      setAutoResolver: vi.fn(),
      discardAutoSource: vi.fn(),
      isSkippedManualPath: () => false,
    } satisfies HighRiskImportQueue
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({ items: [{ extension: '.md', manualImport: true }] }), { headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        fileEntryId: 'file-entry', fileVersionId: 'file-version', versionDeduped: false, jobId: 'job',
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = { getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }) } as unknown as GatewaySupervisor

    const outcomes = await new FilesGatewayBridge(supervisor, highRiskImports).importObsidianProject({
      rootPath: directory,
      projectId: 'large-vault',
      projectName: 'Large Vault',
      pipelines: { room: false, wiki: false, memory: true },
    })

    expect(outcomes).toHaveLength(101)
    expect(enqueueManual).not.toHaveBeenCalled()
  })

  it('filters with gateway capabilities and imports through the unified manual path', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-once-'))
    temporaryDirectories.push(directory)
    await mkdir(join(directory, 'notes'))
    await writeFile(join(directory, 'notes', 'kept.md'), '# kept')
    await writeFile(join(directory, 'ignored.pdf'), 'pdf')

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({
          items: [{ extension: '.md', manualImport: true }],
        }), { headers: { 'Content-Type': 'application/json' } })
      }
      expect(url).toBe('http://gateway.test/v1/file-imports')
      expect(init?.method).toBe('POST')
      const metadata = JSON.parse(String((init?.body as FormData).get('metadata'))) as Record<string, unknown>
      expect(metadata).toMatchObject({
        sourceKind: 'manual-upload',
        originalName: 'kept.md',
        relativePath: 'notes/kept.md',
      })
      expect(metadata.sourceKey).toMatch(/^manual:/)
      return new Response(JSON.stringify({
        fileEntryId: 'file-entry-1',
        fileVersionId: 'file-version-1',
        versionDeduped: false,
        jobId: 'job-1',
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor

    await expect(new FilesGatewayBridge(supervisor).importPathsOnce([directory])).resolves.toEqual([
      expect.objectContaining({
        filename: 'notes/kept.md',
        fileId: 'file-entry-1',
        fileVersionId: 'file-version-1',
        routeJobId: 'job-1',
        error: null,
        skippedReason: null,
      }),
      expect.objectContaining({
        filename: 'ignored.pdf',
        fileId: null,
        error: null,
        skippedReason: 'unsupported_format',
      }),
    ])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('queues a large high-risk batch without delaying low-risk files', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-high-risk-'))
    temporaryDirectories.push(directory)
    await writeFile(join(directory, 'proposal.pdf'), 'pdf')
    await Promise.all(Array.from({ length: 101 }, (_, index) =>
      writeFile(join(directory, `note-${index}.md`), '# note')))

    let manualResolver: ((batch: PendingManualImportBatch, accepted: boolean) => Promise<unknown>) | null = null
    const enqueueManual = vi.fn(async (batch: PendingManualImportBatch) => ({
      id: 'review-1', origin: 'manual-import' as const, sourceLabel: directory,
      fileCount: batch.files.length, createdAt: new Date().toISOString(),
    }))
    const highRiskImports = {
      enqueueManual,
      enqueueAuto: vi.fn(),
      setManualResolver: (resolver) => { manualResolver = resolver },
      setAutoResolver: vi.fn(),
      discardAutoSource: vi.fn(),
      isSkippedManualPath: () => false,
    } satisfies HighRiskImportQueue
    const importedNames: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({ items: [
          { extension: '.md', manualImport: true },
          { extension: '.pdf', manualImport: true },
        ] }), { headers: { 'Content-Type': 'application/json' } })
      }
      const metadata = JSON.parse(String((init?.body as FormData).get('metadata'))) as { originalName: string }
      importedNames.push(metadata.originalName)
      return new Response(JSON.stringify({
        fileEntryId: `file-${importedNames.length}`, fileVersionId: `version-${importedNames.length}`,
        versionDeduped: false, blobDeduped: false, contentHash: 'a'.repeat(64), jobId: `job-${importedNames.length}`,
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor

    const outcomes = await new FilesGatewayBridge(supervisor, highRiskImports).importPathsOnce([directory])
    // 低风险 pdf 立即导入；101 个高风险 md 以 pending_review 跳过行回报（不静默消失）
    expect(outcomes.filter((outcome) => outcome.fileId).map((outcome) => outcome.filename)).toEqual(['proposal.pdf'])
    expect(outcomes.filter((outcome) => outcome.skippedReason === 'pending_review')).toHaveLength(101)
    expect(importedNames).toEqual(['proposal.pdf'])
    expect(enqueueManual).toHaveBeenCalledWith(
      expect.objectContaining({ files: expect.arrayContaining([
        expect.objectContaining({ filename: 'note-0.md' }),
      ]) }),
      expect.any(String),
    )
    expect(manualResolver).not.toBeNull()
  })

  it('does not re-review skipped files when the same folder is retried', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-skip-retry-'))
    temporaryDirectories.push(directory)
    const stateDirectory = await mkdtemp(join(tmpdir(), 'everroom-import-skip-state-'))
    temporaryDirectories.push(stateDirectory)
    await writeFile(join(directory, 'proposal.pdf'), 'pdf')
    await Promise.all(Array.from({ length: 101 }, (_, index) =>
      writeFile(join(directory, `note-${index}.md`), '# note')))

    // 真实协调器：resolve(id, false) 应记住跳过的文件，重试同目录不再复审。
    const coordinator = new HighRiskImportCoordinator(join(stateDirectory, 'high-risk-imports.json'))
    await coordinator.initialize()
    const uploadedNames: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({ items: [
          { extension: '.md', manualImport: true },
          { extension: '.pdf', manualImport: true },
        ] }), { headers: { 'Content-Type': 'application/json' } })
      }
      const metadata = JSON.parse(String((init?.body as FormData).get('metadata'))) as { originalName: string }
      uploadedNames.push(metadata.originalName)
      return new Response(JSON.stringify({
        fileEntryId: `file-${uploadedNames.length}`, fileVersionId: `version-${uploadedNames.length}`,
        versionDeduped: false, blobDeduped: false, contentHash: 'a'.repeat(64), jobId: `job-${uploadedNames.length}`,
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor
    const bridge = new FilesGatewayBridge(supervisor, coordinator)

    // 首次导入：高风险批次进审查（pending_review 跳过行回报），低风险 pdf 立即导入。
    const firstOutcomes = await bridge.importPathsOnce([directory])
    expect(firstOutcomes.filter((outcome) => outcome.fileId)).toHaveLength(1)
    expect(firstOutcomes.filter((outcome) => outcome.skippedReason === 'pending_review')).toHaveLength(101)
    const review = coordinator.list()[0]!
    expect(review.fileCount).toBe(101)
    // 用户点「跳过」。
    await expect(coordinator.resolve(review.id, false)).resolves.toEqual({ accepted: false, imported: 0, failed: 0 })

    // 重试同一目录：101 个 md 不再进入审查（否则又会弹一次跳过确认），也不再回报跳过行。
    await expect(bridge.importPathsOnce([directory])).resolves.toHaveLength(1)
    expect(coordinator.list()).toEqual([])
    expect(uploadedNames).toEqual(['proposal.pdf', 'proposal.pdf'])
  })

  it('cancelImport stops the batch: remaining files are skipped and a cancelled progress event fires', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-import-cancel-'))
    temporaryDirectories.push(directory)
    // 6 个文件：第 2 个上传中触发取消 → 已完成的 2 个保留，其余 4 个不再导入。
    await Promise.all(Array.from({ length: 6 }, (_, index) =>
      writeFile(join(directory, `note-${index}.md`), '# note')))

    const uploadedNames: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.endsWith('/v1/files/capabilities')) {
        return new Response(JSON.stringify({ items: [{ extension: '.md', manualImport: true }] }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const metadata = JSON.parse(String((init?.body as FormData).get('metadata'))) as { originalName: string }
      uploadedNames.push(metadata.originalName)
      if (uploadedNames.length === 2) {
        // 第 2 个文件上传中用户点「取消」：当前文件完成后停批。
        const result = bridge.cancelImport()
        expect(result.cancelled).toBe(true)
      }
      return new Response(JSON.stringify({
        fileEntryId: `file-${uploadedNames.length}`, fileVersionId: `version-${uploadedNames.length}`,
        versionDeduped: false, jobId: `job-${uploadedNames.length}`,
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor
    const bridge = new FilesGatewayBridge(supervisor)
    const progressEvents: Array<{ status: string; batchId: string }> = []
    bridge.onImportProgress((event) => progressEvents.push({ status: event.status, batchId: event.batchId }))

    const outcomes = await bridge.importPathsOnce([directory])

    // 已导入的 2 个保留，其余 4 个未导入（无失败行——取消不是错误）。
    expect(outcomes).toHaveLength(2)
    expect(uploadedNames).toHaveLength(2)
    // 事件序：scanning → started → file-started/completed ×2 → cancelled（收口）。
    const statuses = progressEvents.map((event) => event.status)
    expect(statuses[0]).toBe('scanning')
    expect(statuses.at(-1)).toBe('cancelled')
    // 全部事件同一 batchId（UI 进度条对得上取消按钮的目标批）。
    expect(new Set(progressEvents.map((event) => event.batchId)).size).toBe(1)
    // 批结束后取消注册表已清：再取消返回 false。
    expect(bridge.cancelImport()).toMatchObject({ cancelled: false })
  })
})

describe('FilesGatewayBridge.readMarkdown', () => {
  it('waits for an asynchronously parsed file without surfacing intermediate 404s', async () => {
    let attempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      attempts += 1
      if (attempts === 1) return new Response(JSON.stringify({ error: 'file_not_parsed' }), { status: 404 })
      return new Response(JSON.stringify({ markdown: '# Parsed PDF' }), {
        headers: { 'Content-Type': 'application/json' },
      })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor

    await expect(new FilesGatewayBridge(supervisor).readMarkdown('file-1', { waitMs: 1_000, pollMs: 100 }))
      .resolves.toEqual({ markdown: '# Parsed PDF' })
    expect(attempts).toBe(2)
  })
})

describe('FilesGatewayBridge.createClipCapture', () => {
  it('forwards the structured capture to the dedicated Clipper endpoint', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('http://gateway.test/v1/clipper/captures')
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toMatchObject({
        captureId: 'capture-1', sourceUrl: 'https://example.com/article?utm_source=test',
        canonicalUrl: 'https://example.com/article', title: 'An article', markdown: '# An article',
        assets: [],
      })
      return new Response(JSON.stringify({
        fileEntryId: 'file-1', fileVersionId: 'version-1', jobId: 'job-1',
        contentHash: 'a'.repeat(64), blobDeduped: false, versionDeduped: false, pendingAssetIds: [], capture: {},
      }), { headers: { 'Content-Type': 'application/json' } })
    })
    const supervisor = {
      getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }),
    } as unknown as GatewaySupervisor

    await expect(new FilesGatewayBridge(supervisor).createClipCapture({
      markdown: '# An article', title: 'An article', url: 'https://example.com/article?utm_source=test',
      canonicalUrl: 'https://example.com/article', capturedAt: '2026-08-24T12:00:00.000Z', captureId: 'capture-1',
      extractionMode: 'article', extractorVersion: 'test-1', assets: [],
    })).resolves.toMatchObject({ fileEntryId: 'file-1', fileVersionId: 'version-1' })
  })
})

describe('FilesGatewayBridge.importAgentAttachments', () => {
  it('uploads chat image attachments then registers them with the visual library', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'everroom-agent-attach-'))
    temporaryDirectories.push(directory)
    await writeFile(join(directory, 'pic.png'), 'png-bytes')
    const calls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === 'http://gateway.test/v1/files') {
        calls.push('upload')
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        expect(body).toMatchObject({ filename: 'pic.png', assetKind: 'photo', originChannel: 'agent-composer' })
        return new Response(JSON.stringify({ id: 'upl-1', bytes: 9, originalName: 'pic.png' }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (url === 'http://gateway.test/v1/perception/visual-observations') {
        calls.push('register')
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>
        expect(body).toMatchObject({ fileId: 'upl-1', kind: 'photo' })
        return new Response(JSON.stringify({ observationId: 'obs-1' }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected fetch: ${url}`)
    })
    const supervisor = { getConnection: () => ({ baseUrl: 'http://gateway.test', token: 'token' }) } as unknown as GatewaySupervisor

    const attachments = await new FilesGatewayBridge(supervisor).importAgentAttachments([join(directory, 'pic.png')])

    expect(attachments).toEqual([expect.objectContaining({ fileId: 'upl-1', kind: 'image', mimeType: 'image/png' })])
    expect(calls).toEqual(['upload', 'register'])
  })
})
