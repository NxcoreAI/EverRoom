import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/main/logging/desktop-logger', () => ({ logDesktop: vi.fn() }))

const { convertOfficeFileToPdf, preparePresentation } = vi.hoisted(() => ({
  convertOfficeFileToPdf: vi.fn(),
  preparePresentation: vi.fn(),
}))

vi.mock('../src/main/office/legacy-convert', () => ({ convertOfficeFileToPdf }))
vi.mock('../src/main/office/slides-view-manager', () => ({ preparePresentation }))

import { AgentSlidesSessionManager } from '../src/main/office/office-agent-slides-session'
import { exportSlidesToPdf } from '../src/main/office/slides-pdf-export'

let directory = ''

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'everroom-slides-export-'))
  await writeFile(join(directory, 'storage.pptx'), Buffer.from('PK\u0003\u0004'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.clearAllMocks()
})

function makeRegistry(exportImpl: (fileId: string, outPath: string) => Promise<unknown>) {
  return {
    exportSlidesPdf: vi.fn(exportImpl),
  } as unknown as Parameters<typeof exportSlidesToPdf>[0]['registry']
}

describe('exportSlidesToPdf（genoffice 优先、LibreOffice 回退）', () => {
  it('genoffice 成功：直接返回，不碰 LibreOffice', async () => {
    const registry = makeRegistry(async (_id, outPath) => ({ ok: true, pdfPath: outPath }))

    const outcome = await exportSlidesToPdf({
      registry,
      fileId: 'file-1',
      storagePath: join(directory, 'storage.pptx'),
      originalName: 'Teaser.pptx',
      targetDir: join(directory, 'exports'),
    })

    expect(outcome).toEqual({
      ok: true,
      pdfPath: join(directory, 'exports', 'Teaser.pdf'),
      engine: 'genoffice',
    })
    expect(convertOfficeFileToPdf).not.toHaveBeenCalled()
  })

  it('genoffice 失败：回退 LibreOffice', async () => {
    const registry = makeRegistry(async () => ({
      ok: false,
      reason: 'open_failed',
      message: 'the renderer did not return the deck PNGs in time',
    }))
    const pdfPath = join(directory, 'exports', 'Teaser.pdf')
    convertOfficeFileToPdf.mockResolvedValue({ pdfPath })

    const outcome = await exportSlidesToPdf({
      registry,
      fileId: 'file-1',
      storagePath: join(directory, 'storage.pptx'),
      originalName: 'Teaser.pptx',
      targetDir: join(directory, 'exports'),
    })

    expect(outcome).toEqual({ ok: true, pdfPath, engine: 'libreoffice' })
    expect(convertOfficeFileToPdf).toHaveBeenCalledTimes(1)
  })

  it('registry 抛异常：回退 LibreOffice 而不是整体失败', async () => {
    const registry = makeRegistry(async () => {
      throw new Error('boom')
    })
    const pdfPath = join(directory, 'exports', 'Teaser.pdf')
    convertOfficeFileToPdf.mockResolvedValue({ pdfPath })

    const outcome = await exportSlidesToPdf({
      registry,
      fileId: 'file-1',
      storagePath: join(directory, 'storage.pptx'),
      originalName: 'Teaser.pptx',
      targetDir: join(directory, 'exports'),
    })

    expect(outcome).toEqual({ ok: true, pdfPath, engine: 'libreoffice' })
  })

  it('两条路都不可用：返回包含双边原因的失败信息', async () => {
    const registry = makeRegistry(async () => ({
      ok: false,
      reason: 'open_failed',
      message: 'renderer timeout',
    }))
    convertOfficeFileToPdf.mockResolvedValue({ unavailable: true })

    const outcome = await exportSlidesToPdf({
      registry,
      fileId: 'file-1',
      storagePath: join(directory, 'storage.pptx'),
      originalName: 'Teaser.pptx',
      targetDir: join(directory, 'exports'),
    })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.message).toContain('renderer timeout')
      expect(outcome.message).toContain('LibreOffice')
    }
  })
})

describe('AgentSlidesSessionManager（隐藏视图禁用后台节流）', () => {
  it('创建隐藏 slides 视图时调用 setBackgroundThrottling(false) 以防 rAF 挂起', async () => {
    const storagePath = join(directory, 'storage.pptx')
    preparePresentation.mockResolvedValue(storagePath)

    const setBackgroundThrottling = vi.fn()
    const setBounds = vi.fn()
    const setVisible = vi.fn()
    const view = {
      webContents: {
        id: 42,
        isDestroyed: () => false,
        once: vi.fn(),
        close: vi.fn(),
        setBackgroundThrottling,
      },
      setBounds,
      setVisible,
    }
    const window = {
      isDestroyed: () => false,
      contentView: {
        addChildView: vi.fn(),
        removeChildView: vi.fn(),
      },
    }
    const slides = {
      registerSlidesIpc: vi.fn(),
      createSlidesView: vi.fn(() => view),
      describeAgentDeck: vi.fn(() => ({ outline: { slides: [] }, opVocabulary: [] })),
      exportAgentDeckPdf: vi.fn(async (_wcId: number, outPath: string) => ({ ok: true as const, path: outPath })),
    }
    const manager = new AgentSlidesSessionManager({
      slides: slides as unknown as ConstructorParameters<typeof AgentSlidesSessionManager>[0]['slides'],
      getWindow: () => window as unknown as ReturnType<ConstructorParameters<typeof AgentSlidesSessionManager>[0]['getWindow']>,
      resolveFile: async () => ({
        fileId: 'file-1',
        originalName: 'Teaser.pptx',
        storagePath,
        contentHash: 'abc123',
      }),
      materialResolver: () => null,
      editSync: {
        register: vi.fn(() => () => undefined),
        drain: vi.fn(async () => null),
        release: vi.fn(async () => undefined),
      },
    })

    const outPath = join(directory, 'Teaser.pdf')
    const res = await manager.exportPdf('file-1', outPath)

    expect(res).toEqual({ ok: true, path: outPath })
    expect(setBackgroundThrottling).toHaveBeenCalledWith(false)
    expect(setVisible).toHaveBeenCalledWith(false)
    await manager.disposeAll()
  })
})
