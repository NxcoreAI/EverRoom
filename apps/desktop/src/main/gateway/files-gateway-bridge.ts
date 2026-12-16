import { app, dialog, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import type { AgentAttachmentReference } from '@nxcore/agent-contract'
import type {
  FileDto,
  FileCatalogDto,
  FileFormatCapabilityDto,
  FileImportAcceptedDto,
  FileImportOutcome,
  FileImportProgressEvent,
  HighRiskImportResolution,
  IngestPipelines,
} from '../../shared/ingest'
import type {
  BrowserExtensionCapture,
  BrowserExtensionCaptureResult,
  BrowserExtensionClipperCapture,
  BrowserExtensionClipperListInput,
  BrowserExtensionClipperListResult,
} from '../../shared/browser-extension'
import type { GatewaySupervisor } from './gateway-supervisor'
import { desktopText } from '../desktop-locale'
import { isArtifactImportFileName } from '../../shared/sources'
import {
  HIGH_RISK_FILE_BATCH_THRESHOLD,
  isIgnoredLocalDirectory,
  isLowRiskFileExtension,
} from '../file-format-policy'
import type {
  HighRiskImportQueue,
  PendingManualImportBatch,
} from '../high-risk-import-coordinator'

export interface ImportCandidate {
  filePath: string
  filename: string
}

const DOCUMENT_IMPORT_EXTENSIONS = new Set([
  '.7z', '.csv', '.doc', '.docx', '.docm', '.dot', '.dotx', '.dotm', '.eml', '.html', '.htm', '.json',
  '.jsonl', '.md', '.markdown', '.mht', '.mhtml', '.mdx', '.msg', '.ods', '.odp', '.pdf', '.pot', '.potx',
  '.potm', '.pps', '.ppsx', '.ppsm', '.ppt', '.pptx', '.pptm', '.rar', '.rtf', '.sldx', '.sldm', '.tsv',
  '.text', '.txt', '.xls', '.xla', '.xlam', '.xlsb', '.xlsx', '.xlsm', '.xlt', '.xltx', '.xltm', '.xml', '.zip',
])
/** 手动导入图片；heic 仅 macOS（导入时 sips 转成 jpg 再上传，因为应用里显示不了 heic）。 */
const IMAGE_FILE_EXTENSIONS = new Set([
  '.bmp', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp',
  ...(process.platform === 'darwin' ? ['.heic'] : []),
])
const HEIC_EXTENSION = '.heic'
const DEFAULT_IMPORT_EXTENSIONS = new Set([...DOCUMENT_IMPORT_EXTENSIONS, ...IMAGE_FILE_EXTENSIONS])
const AGENT_IMAGE_EXTENSIONS = new Set(['.gif', '.jpeg', '.jpg', '.png', '.webp', '.bmp'])
const AGENT_MAX_ATTACHMENTS = 5
const AGENT_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024

function imageMime(extension: string): string {
  return extension === '.jpg' || extension === '.jpeg' ? 'image/jpeg'
    : extension === '.png' ? 'image/png'
      : extension === '.gif' ? 'image/gif'
        : extension === '.bmp' ? 'image/bmp' : 'image/webp'
}

/** heic 转 jpg（临时文件）：应用里显示不了 heic。 */
async function convertHeicToJpg(filePath: string): Promise<{ filePath: string; filename: string }> {
  const base = basename(filePath).replace(/\.heic$/i, '')
  const directory = await mkdtemp(join(tmpdir(), 'everroom-heic-'))
  const target = join(directory, `${base}.jpg`)
  execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', filePath, '--out', target], { stdio: 'pipe' })
  return { filePath: target, filename: `${base}.jpg` }
}

interface ImportCollectionPlan {
  candidates: ImportCandidate[]
  /** 白名单外文件（点文件/忽略目录不算——那是主动剪枝）：用于「跳过」回报。 */
  unsupported: ImportCandidate[]
}

function isSupportedImportFile(filePath: string, extensions: ReadonlySet<string>): boolean {
  return extensions.has(extname(filePath).toLowerCase())
}

async function collectDirectoryFiles(directory: string, extensions: ReadonlySet<string>, isCancelled?: () => boolean): Promise<ImportCollectionPlan> {
  const rootPath = resolve(directory)
  const candidates: ImportCandidate[] = []
  const unsupported: ImportCandidate[] = []
  const visit = async (currentDirectory: string, isRoot = false): Promise<void> => {
    let entries
    try {
      entries = await readdir(currentDirectory, { withFileTypes: true })
    } catch (error) {
      if (isRoot) throw error
      return
    }
    for (const entry of entries) {
      // 目录展开可被取消：取消后不再继续 walk（已收集的文件由调用方决定去留）。
      if (isCancelled?.()) return
      if (entry.name.startsWith('.')) continue
      const filePath = resolve(currentDirectory, entry.name)
      if (entry.isDirectory()) {
        if (isIgnoredLocalDirectory(entry.name)) continue
        await visit(filePath)
      } else if (entry.isFile()) {
        const relativeName = relative(rootPath, filePath).split(sep).join('/')
        if (isSupportedImportFile(filePath, extensions)) {
          candidates.push({ filePath, filename: relativeName })
        } else {
          unsupported.push({ filePath, filename: relativeName })
        }
      }
    }
  }
  await visit(rootPath, true)
  candidates.sort((left, right) => left.filename.localeCompare(right.filename))
  unsupported.sort((left, right) => left.filename.localeCompare(right.filename))
  return { candidates, unsupported }
}

function uniqueCandidates(candidates: ImportCandidate[]): ImportCandidate[] {
  return [...new Map(candidates.map((candidate) => [resolve(candidate.filePath), candidate])).values()]
}

export async function collectImportPlan(
  selectedPaths: string[],
  extensions: ReadonlySet<string> = DEFAULT_IMPORT_EXTENSIONS,
  isCancelled?: () => boolean,
): Promise<{ candidates: ImportCandidate[]; unsupported: ImportCandidate[]; highRiskFileCount: number }> {
  const candidates: ImportCandidate[] = []
  const unsupported: ImportCandidate[] = []
  const seen = new Set<string>()
  for (const selectedPath of selectedPaths) {
    if (isCancelled?.()) break
    const resolvedPath = resolve(selectedPath)
    if (seen.has(resolvedPath)) continue
    seen.add(resolvedPath)
    let selectedStat
    try {
      selectedStat = await stat(resolvedPath)
    } catch {
      continue
    }
    if (selectedStat.isDirectory()) {
      const plan = await collectDirectoryFiles(resolvedPath, extensions, isCancelled)
      candidates.push(...plan.candidates)
      unsupported.push(...plan.unsupported)
    }
    else if (selectedStat.isFile()) {
      if (isSupportedImportFile(resolvedPath, extensions)) {
        candidates.push({ filePath: resolvedPath, filename: basename(resolvedPath) })
      } else {
        unsupported.push({ filePath: resolvedPath, filename: basename(resolvedPath) })
      }
    }
  }
  const dedupedCandidates = uniqueCandidates(candidates)
  const candidatePaths = new Set(dedupedCandidates.map((candidate) => resolve(candidate.filePath)))
  const dedupedUnsupported = uniqueCandidates(unsupported)
    .filter((candidate) => !candidatePaths.has(resolve(candidate.filePath)))
  return {
    candidates: dedupedCandidates,
    unsupported: dedupedUnsupported,
    highRiskFileCount: dedupedCandidates.filter((candidate) => !isLowRiskFileExtension(extname(candidate.filePath))).length,
  }
}

/** 非错误性跳过行：不发起上传，只进入结果清单供「成功/跳过/失败」回报。 */
function skippedOutcome(filename: string, skippedReason: 'unsupported_format' | 'pending_review'): FileImportOutcome {
  return {
    filename,
    fileId: null,
    fileVersionId: null,
    eventId: null,
    dataType: null,
    deduped: false,
    skippedReason,
    pipelines: null,
    memoryResult: null,
    routeJobId: null,
    error: null,
  }
}

export async function collectImportCandidates(
  selectedPaths: string[],
  extensions: ReadonlySet<string> = DEFAULT_IMPORT_EXTENSIONS,
): Promise<ImportCandidate[]> {
  return (await collectImportPlan(selectedPaths, extensions)).candidates
}

/**
 * 文件中心桥（unified-ingest-plan §8-§9）：modules/files 的管理面 +
 * 统一导入主路径（选文件 → /v1/files 唯一字节入口 → /v1/ingest 进链路）。
 * 与 KnowledgeGatewayBridge 同构（Bearer token 只在主进程）。
 */
/** 进行中的导入批（issue: 文件导入无法中断）：batchId → 取消标记。 */
export interface ActiveImportBatch {
  batchId: string
  cancel(): void
}

export class FilesGatewayBridge {
  private readonly importProgressListeners = new Set<(event: FileImportProgressEvent) => void>()
  /** 进行中的手动导入批：cancelImport 按 batchId 置取消标记，导入循环逐文件检查。 */
  private readonly activeImportBatches = new Map<string, () => void>()

  constructor(
    private readonly supervisor: GatewaySupervisor,
    private readonly highRiskImports: HighRiskImportQueue | null = null,
  ) {
    this.highRiskImports?.setManualResolver((batch, accepted) => this.resolveManualBatch(batch, accepted))
  }

  onImportProgress(listener: (event: FileImportProgressEvent) => void): () => void {
    this.importProgressListeners.add(listener)
    return () => this.importProgressListeners.delete(listener)
  }

  /** 取消进行中的导入批：已开始的单文件上传不中断（可能已入库），其余文件不再导入。 */
  cancelImport(batchId?: string): { cancelled: boolean; batchId: string | null } {
    const cancelBatch = (id: string): boolean => {
      const cancel = this.activeImportBatches.get(id)
      if (!cancel) return false
      cancel()
      return true
    }
    if (batchId) {
      const cancelled = cancelBatch(batchId)
      return { cancelled, batchId: cancelled ? batchId : null }
    }
    // 未指定 batchId（渲染端进度条取消按钮）：取消最早启动的一批（同刻多批只有一个人工触发源）。
    const [firstId] = this.activeImportBatches.keys()
    if (firstId && cancelBatch(firstId)) return { cancelled: true, batchId: firstId }
    return { cancelled: false, batchId: null }
  }

  list(limit = 100, offset = 0): Promise<{ items: FileCatalogDto[]; total: number }> {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    return this.request(`/v1/files/catalog?${query}`)
  }

  listClipCaptures(inputOrLimit: BrowserExtensionClipperListInput | number = {}, legacyOffset = 0): Promise<BrowserExtensionClipperListResult> {
    const input: BrowserExtensionClipperListInput = typeof inputOrLimit === 'number'
      ? { limit: inputOrLimit, offset: legacyOffset }
      : inputOrLimit
    const query = new URLSearchParams()
    if (input.query) query.set('query', input.query)
    if (input.filter) query.set('filter', input.filter)
    if (input.sort) query.set('sort', input.sort)
    query.set('limit', String(input.limit ?? 100))
    query.set('offset', String(input.offset ?? 0))
    return this.request(`/v1/clipper/captures?${query}`)
  }

  setClipCaptureFavorite(captureId: string, favorite: boolean): Promise<BrowserExtensionClipperCapture> {
    return this.request(`/v1/clipper/captures/${encodeURIComponent(captureId)}/favorite`, {
      method: 'PATCH',
      body: JSON.stringify({ favorite }),
    })
  }

  getClipCaptureDetail(captureId: string): Promise<BrowserExtensionClipperCapture> {
    return this.request(`/v1/clipper/captures/${encodeURIComponent(captureId)}`)
  }

  catalog(limit = 100, offset = 0): Promise<{ items: FileCatalogDto[]; total: number }> {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) })
    return this.request(`/v1/files/catalog?${query}`)
  }

  /** 单个 catalog 条目（@ 文件引用解析当前版本用）。 */
  catalogEntry(fileId: string): Promise<FileCatalogDto> {
    return this.request(`/v1/files/catalog/${encodeURIComponent(fileId)}`)
  }

  capabilities(): Promise<{ items: FileFormatCapabilityDto[] }> {
    return this.request('/v1/files/capabilities')
  }

  get(fileId: string): Promise<FileDto & { storagePath: string; currentParsedId: string | null }> {
    return this.request(`/v1/files/${encodeURIComponent(fileId)}`)
  }

  /** 文件当前解析产物的 markdown（渲染器预览用；未进过链路 404）。 */
  async readMarkdown(fileId: string, options?: { waitMs?: number; pollMs?: number }): Promise<{ markdown: string }> {
    const waitMs = Math.min(Math.max(options?.waitMs ?? 0, 0), 120_000)
    const pollMs = Math.min(Math.max(options?.pollMs ?? 500, 100), 5_000)
    const deadline = Date.now() + waitMs
    while (true) {
      try {
        return await this.request(`/v1/files/${encodeURIComponent(fileId)}/markdown`)
      } catch (error) {
        if (Date.now() >= deadline || !(error instanceof Error) || !/file_not_parsed/i.test(error.message)) throw error
        await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(1, deadline - Date.now()))))
      }
    }
  }

  async readDataUrl(fileId: string): Promise<{ dataUrl: string }> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}/v1/files/${encodeURIComponent(fileId)}/content`, {
      headers: { Authorization: `Bearer ${connection.token}` },
    })
    if (!response.ok) throw new Error(`图片读取失败（${response.status}）`)
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
    const bytes = Buffer.from(await response.arrayBuffer())
    return { dataUrl: `data:${mime};base64,${bytes.toString('base64')}` }
  }

  /** 本地素材库按内容哈希取图（PPT 打包 everroom-material:// 回源用）；404/失败返回 null。 */
  async readMaterial(hash: string): Promise<{ buffer: Buffer; mime: string } | null> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}/v1/materials/${encodeURIComponent(hash)}`, {
      headers: { Authorization: `Bearer ${connection.token}` },
    })
    if (!response.ok) return null
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream'
    const buffer = Buffer.from(await response.arrayBuffer())
    return { buffer, mime }
  }

  async importAgentAttachments(selectedPaths: string[]): Promise<AgentAttachmentReference[]> {
    const candidates = await collectImportCandidates(
      selectedPaths,
      new Set([...DEFAULT_IMPORT_EXTENSIONS, ...AGENT_IMAGE_EXTENSIONS]),
    )
    if (candidates.length > AGENT_MAX_ATTACHMENTS) throw new Error('最多只能添加 5 个附件')
    const attachments: AgentAttachmentReference[] = []
    for (const candidate of candidates) {
      const fileStat = await stat(candidate.filePath)
      if (fileStat.size > AGENT_MAX_ATTACHMENT_BYTES) throw new Error(`附件超过 10 MB：${candidate.filename}`)
      const extension = extname(candidate.filename).toLowerCase()
      if (AGENT_IMAGE_EXTENSIONS.has(extension)) {
        const uploaded = await this.request<{ id: string; bytes: number; originalName: string }>('/v1/files', {
          method: 'POST',
          body: JSON.stringify({
            filename: basename(candidate.filename),
            contentBase64: (await readFile(candidate.filePath)).toString('base64'),
            mime: imageMime(extension),
            assetKind: 'photo',
            originChannel: 'agent-composer',
            visibility: 'private',
          }),
        })
        // 与截图管线同款两步：上传后注册视觉库（VLM 出描述，素材检索才能命中）；
        // 注册失败不阻断附件发送。
        await this.registerVisualObservation({ fileId: uploaded.id }).catch(() => {})
        attachments.push({
          fileId: uploaded.id,
          filename: uploaded.originalName,
          mimeType: imageMime(extension),
          size: uploaded.bytes,
          kind: 'image',
        })
      } else {
        const imported = await this.importPath({
          filePath: candidate.filePath,
          sourceKind: 'manual-upload',
          sourceKey: `agent:${randomUUID()}`,
          originalName: basename(candidate.filename),
          relativePath: candidate.filename,
        })
        await this.waitForMarkdown(imported.fileEntryId)
        attachments.push({
          fileId: imported.fileEntryId,
          filename: basename(candidate.filename),
          mimeType: 'text/plain',
          size: fileStat.size,
          kind: 'document',
        })
      }
    }
    return attachments
  }

  rename(fileId: string, displayName: string): Promise<FileCatalogDto> {
    return this.request(`/v1/file-entries/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ displayName }),
    })
  }

  pinClusterTitle(clusterId: string, sharedTitle: string): Promise<{ id: string; canonicalTitle: string; titlePinned: boolean }> {
    return this.request(`/v1/file-clusters/${encodeURIComponent(clusterId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ sharedTitle }),
    })
  }

  delete(fileId: string): Promise<{
    deleted: boolean
    knowledgeCleanup: boolean
    deletedMemoryDocuments: string[]
    blobCollected: boolean
  }> {
    return this.request(`/v1/files/${encodeURIComponent(fileId)}`, { method: 'DELETE' })
  }

  /** 在系统文件管理器中定位文件本体（对象库 files/sha256/…）。 */
  async reveal(fileId: string): Promise<void> {
    const storagePath = await this.storagePath(fileId)
    shell.showItemInFolder(storagePath)
  }

  async storagePath(fileId: string): Promise<string> {
    const result = await this.request<{ storagePath: string }>(
      `/v1/files/${encodeURIComponent(fileId)}/storage`,
    )
    return result.storagePath
  }

  /**
   * 使用操作系统为该文件类型配置的默认查看器打开文件本体。
   * CAS 对象库路径（files/sha256/...）没有扩展名，直接交给系统预览器会无法识别文件类型；
   * 缺少扩展名时先按原始文件名复制到临时预览目录再打开（避免污染只读 CAS 对象）。
   */
  async openOriginal(fileId: string, originalName?: string): Promise<void> {
    const storagePath = await this.storagePath(fileId)
    let openTarget = storagePath
    if (!extname(storagePath)) {
      let resolvedName = originalName?.trim() || ''
      if (!resolvedName) {
        const entry = await this.catalogEntry(fileId).catch(() => null)
        resolvedName = entry?.originalName?.trim() || ''
      }
      if (resolvedName && extname(resolvedName)) {
        const safeName = resolvedName.replace(/[/\\:*?"<>|]/g, '_').trim() || 'file'
        const hashKey = basename(storagePath).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'blob'
        const dir = join(tmpdir(), 'perago-open', hashKey)
        await mkdir(dir, { recursive: true })
        const staged = join(dir, safeName)
        await copyFile(storagePath, staged)
        openTarget = staged
      }
    }
    const error = await shell.openPath(openTarget)
    if (error) throw new Error(error)
  }

  /** 把文件本体按原始文件名复制到 ~/Downloads/EverRoom/（同名覆盖）并在系统文件管理器中定位。 */
  async exportReveal(fileId: string, originalName: string): Promise<void> {
    const storagePath = await this.storagePath(fileId)
    const safeName = originalName.replace(/[/\\]/g, '_').trim() || 'export.bin'
    const dir = join(app.getPath('downloads'), 'EverRoom')
    await mkdir(dir, { recursive: true })
    const target = join(dir, safeName)
    await copyFile(storagePath, target)
    shell.showItemInFolder(target)
  }

  /**
   * 统一导入（用户主路径）：系统选择框 → 逐文件 multipart 上传（唯一字节
   * 入口）→ ref 形态进引擎。失败互不影响，逐行回报。
   * roomId（Room 内上传）→ /v1/ingest 的显式归属：入口直达该 Room。
   */
  async pickAndImport(options?: {
    pipelines?: IngestPipelines
    roomId?: string
    /** 只列这几类文件，也不能选文件夹。项目文件（分发用的）只收 PDF，走这一条。 */
    extensions?: string[]
  }): Promise<FileImportOutcome[]> {
    const only = options?.extensions;
    const picked = await dialog.showOpenDialog({
      title: only ? desktopText('dialog.faSave.pdf') : desktopText('dialog.importFiles.title'),
      // Allow the same import action to select individual files or directories.
      // Directories are expanded by importPathsOnce, so they retain the same
      // allowlist, ignored-directory rules, and high-risk review behavior.
      properties: only ? ['openFile', 'multiSelections'] : ['openFile', 'openDirectory', 'multiSelections'],
      filters: only
        ? [{ name: desktopText('dialog.faSave.pdf'), extensions: only }]
        : [
          {
            name: desktopText('dialog.importFiles.documents'),
            extensions: [...DOCUMENT_IMPORT_EXTENSIONS].map((extension) => extension.slice(1)),
          },
          {
            name: desktopText('dialog.importFiles.images'),
            extensions: [...IMAGE_FILE_EXTENSIONS].map((extension) => extension.slice(1)),
          },
        ],
    })
    if (picked.canceled || picked.filePaths.length === 0) return []

    return this.importPathsOnce(picked.filePaths, options)
  }

  /**
   * 仅选择：系统选择框返回文件/文件夹路径，不立即导入。创建 Room 弹窗
   * 先暂存选择，用户提交后才由 importPathsOnce 开始导入。
   */
  async pickImportPaths(): Promise<string[]> {
    const picked = await dialog.showOpenDialog({
      title: desktopText('dialog.importFiles.title'),
      properties: ['openFile', 'openDirectory', 'multiSelections'],
      filters: [
        {
          name: desktopText('dialog.importFiles.documents'),
          extensions: [...DOCUMENT_IMPORT_EXTENSIONS].map((extension) => extension.slice(1)),
        },
        {
          name: desktopText('dialog.importFiles.images'),
          extensions: [...IMAGE_FILE_EXTENSIONS].map((extension) => extension.slice(1)),
        },
      ],
    })
    return picked.canceled ? [] : picked.filePaths
  }

  /**
   * 一次性手动采集：展开本次明确选择的文件/目录并导入。不会注册本地
   * 数据源或 watcher，后续文件变化也不会触发自动重扫。白名单外与转
   * 人工确认的文件以 skippedReason 回报（error=null、fileId=null），
   * 便于调用方区分「成功/跳过/失败」。
   */
  async importPathsOnce(selectedPaths: string[], options?: {
    pipelines?: IngestPipelines
    roomId?: string
  }): Promise<FileImportOutcome[]> {
    if (!Array.isArray(selectedPaths) || selectedPaths.length === 0) return []

    const manualExtensions = await this.manualImportExtensions()
    // 取消标记先注册（scanning 阶段即可取消）；目录展开是大头，逐目录检查。
    // 注意 cancelToken（置位）与 isCancelled（只读）必须分开：collectImportPlan
    // 每步「调用并检查返回值」，把置位函数传进去会把标志自己点亮。
    let cancelled = false
    const batchId = randomUUID()
    this.activeImportBatches.set(batchId, () => { cancelled = true })
    const isCancelled = () => cancelled
    try {
    // 目录展开阶段先发 scanning：大目录 walk 可能数分钟且无文件计数，
    // 不发则界面停在 0/0 且无法区分「扫描中」与「卡死」。
    this.emitImportProgress({ batchId, status: 'scanning', total: 0, completed: 0, filename: null, succeeded: 0, failed: 0 })
    const scanStartedAt = Date.now()
    const importPlan = await collectImportPlan(
      selectedPaths.filter((filePath): filePath is string => typeof filePath === 'string' && filePath.length > 0),
      manualExtensions,
      isCancelled,
    )
    console.info('[files] import plan ready', {
      paths: selectedPaths.length,
      candidates: importPlan.candidates.length,
      unsupported: importPlan.unsupported.length,
      cancelled,
      scanMs: Date.now() - scanStartedAt,
    })
    if (cancelled) {
      this.emitImportProgress({ batchId, status: 'cancelled', total: 0, completed: 0, filename: null, succeeded: 0, failed: 0 })
      return []
    }
    // 本会话已明确跳过的文件直接排除：重试/再导入同一目录不再重复进入高风险审查。
    const highRiskImports = this.highRiskImports
    let candidates = highRiskImports
      ? importPlan.candidates.filter((candidate) => !highRiskImports.isSkippedManualPath(candidate.filePath))
      : importPlan.candidates
    const highRiskFileCount = candidates
      .filter((candidate) => !isLowRiskFileExtension(extname(candidate.filePath))).length
    let heldForReview: ImportCandidate[] = []
    if (highRiskFileCount > HIGH_RISK_FILE_BATCH_THRESHOLD && this.highRiskImports) {
      const lowRiskCandidates = candidates.filter((candidate) => isLowRiskFileExtension(extname(candidate.filePath)))
      const highRiskCandidates = candidates.filter((candidate) => !isLowRiskFileExtension(extname(candidate.filePath)))
      await this.highRiskImports.enqueueManual({
        files: highRiskCandidates,
        ...(options?.pipelines ? { pipelines: options.pipelines } : {}),
        ...(options?.roomId ? { roomId: options.roomId } : {}),
      }, basename(resolve(selectedPaths[0]!)))
      candidates = lowRiskCandidates
      heldForReview = highRiskCandidates
    }

    const outcomes = await this.importCandidates(candidates, options, { batchId, isCancelled: () => cancelled })
    return [
      ...outcomes,
      ...importPlan.unsupported.map((candidate) => skippedOutcome(candidate.filename, 'unsupported_format')),
      ...heldForReview.map((candidate) => skippedOutcome(candidate.filename, 'pending_review')),
    ]
    } finally {
      this.activeImportBatches.delete(batchId)
    }
  }

  async importObsidianProject(input: {
    rootPath: string
    projectId: string
    projectName: string
    pipelines: IngestPipelines
    roomId?: string
    resourceIdsByRelativePath?: Readonly<Record<string, string>>
  }): Promise<FileImportOutcome[]> {
    const manualExtensions = await this.manualImportExtensions()
    const collected = await collectImportCandidates([input.rootPath], manualExtensions)
    const candidates = input.resourceIdsByRelativePath
      ? collected.filter((candidate) => Object.hasOwn(input.resourceIdsByRelativePath!, candidate.filename))
      : collected
    return this.importCandidates(candidates, {
      pipelines: input.pipelines,
      ...(input.roomId ? { roomId: input.roomId } : {}),
      source: {
        id: input.projectId,
        label: `Obsidian · ${input.projectName}`,
        ...(input.resourceIdsByRelativePath ? { resourceIdsByRelativePath: input.resourceIdsByRelativePath } : {}),
      },
    })
  }

  /** 图片注册进看图理解（perception VLM 出描述）：导入链路本身不看图，只有
   *  截图管线会注册 observation——vault 图片附件走记忆同步入库后需补注册，
   *  PPT 素材检索才能按中文描述搜到。同一 fileId 重复注册幂等（服务端命中
   *  既有 observation 直接返回）。 */
  /** 网关 manualImport 集；darwin 下补 heic（导入前转成 jpg）。 */
  private async manualImportExtensions(): Promise<Set<string>> {
    const extensions = new Set((await this.capabilities()).items
      .filter((item) => item.manualImport).map((item) => item.extension))
    if (process.platform === 'darwin') extensions.add(HEIC_EXTENSION)
    return extensions
  }

  async registerVisualObservation(input: { fileId: string; capturedAt?: Date }): Promise<void> {
    await this.request('/v1/perception/visual-observations', {
      method: 'POST',
      body: JSON.stringify({
        fileId: input.fileId,
        kind: 'photo',
        capturedAt: (input.capturedAt ?? new Date()).toISOString(),
      }),
    })
  }

  async importMigrationFile(input: {
    filePath: string
    sourceKey: string
    originalName: string
    relativePath: string
    provider: 'notion' | 'cherry' | 'hermes'
    sourceId: string
  }): Promise<FileImportAcceptedDto> {
    return this.importPath({
      filePath: input.filePath,
      sourceKind: 'migration',
      sourceKey: input.sourceKey,
      originalName: input.originalName,
      relativePath: input.relativePath,
      provider: input.provider,
      connectionId: input.sourceId,
      pipelines: { room: true, wiki: true, memory: true },
    })
  }

  private async resolveManualBatch(
    batch: PendingManualImportBatch,
    accepted: boolean,
  ): Promise<HighRiskImportResolution> {
    if (!accepted) return { accepted: false, imported: 0, failed: 0 }
    const outcomes = await this.importCandidates(batch.files, {
      ...(batch.pipelines ? { pipelines: batch.pipelines } : {}),
      ...(batch.roomId ? { roomId: batch.roomId } : {}),
    })
    return {
      accepted: true,
      imported: outcomes.filter((outcome) => outcome.fileId !== null).length,
      failed: outcomes.filter((outcome) => outcome.error !== null).length,
    }
  }

  private async importCandidates(candidates: ImportCandidate[], options?: {
    pipelines?: IngestPipelines
    roomId?: string
    source?: { id: string; label: string; resourceIdsByRelativePath?: Readonly<Record<string, string>> }
  }, cancel?: { batchId: string; isCancelled: () => boolean }): Promise<FileImportOutcome[]> {
    const outcomes: FileImportOutcome[] = []
    // 取消上下文：importPathsOnce 传入（scanning 与 started 同批 id，UI 才能对上进度条）。
    // 独立调用（obsidian / 人工确认批）没有取消入口，自铸 batchId 且永不取消。
    const batchId = cancel?.batchId ?? randomUUID()
    const isCancelled = cancel?.isCancelled ?? (() => false)
    let succeeded = 0
    let failed = 0
    this.emitImportProgress({ batchId, status: 'started', total: candidates.length, completed: 0, filename: null, succeeded, failed })
    for (const { filePath, filename } of candidates) {
      if (isCancelled()) {
        // 已取消：剩余文件不再导入，整批以 cancelled 收口（UI 关进度条并提示）。
        this.emitImportProgress({ batchId, status: 'cancelled', total: candidates.length, completed: outcomes.length, filename: null, succeeded, failed })
        return outcomes
      }
      this.emitImportProgress({ batchId, status: 'file-started', total: candidates.length, completed: outcomes.length, filename, succeeded, failed })
      try {
        let uploadPath = filePath
        let originalName = basename(filePath)
        let sourceModifiedAt: string | undefined
        if (extname(filePath).toLowerCase() === HEIC_EXTENSION && process.platform === 'darwin') {
          const originalStat = await stat(filePath)
          const converted = await convertHeicToJpg(filePath)
          uploadPath = converted.filePath
          originalName = converted.filename
          sourceModifiedAt = originalStat.mtime.toISOString()
        }
        const uploaded = await this.importPath({
          filePath: uploadPath,
          sourceKind: 'manual-upload',
          sourceKey: options?.source
            ? `obsidian:${options.source.id}:${options.source.resourceIdsByRelativePath?.[filename] ?? filename}`
            // 确定性 key（同路径重导入命中同一 entry）：版本级去重才生效，
            // 否则每次重导入都铸新 entry + 重复排队路由，决策也挂到新 id 上。
            : `manual:path:${createHash('sha256').update(filePath).digest('hex').slice(0, 40)}`,
          originalName,
          relativePath: filename,
          ...(sourceModifiedAt ? { sourceModifiedAt } : {}),
          ...(options?.source ? { provider: options.source.label, connectionId: options.source.id } : {}),
          ...(options?.pipelines ? { pipelines: options.pipelines } : {}),
          ...(options?.roomId ? { roomId: options.roomId } : {}),
        })
        outcomes.push({
          filename,
          fileId: uploaded.fileEntryId,
          fileVersionId: uploaded.fileVersionId,
          eventId: null,
          dataType: null,
          deduped: uploaded.versionDeduped,
          skippedReason: null,
          pipelines: options?.pipelines ?? null,
          memoryResult: null,
          routeJobId: uploaded.jobId,
          error: null,
        })
        succeeded += 1
      } catch (error) {
        console.warn('[files] manual import failed', {
          filename,
          error: error instanceof Error ? error.message : String(error),
        })
        outcomes.push({
          filename,
          fileId: null,
          fileVersionId: null,
          eventId: null,
          dataType: null,
          deduped: false,
          skippedReason: null,
          pipelines: null,
          memoryResult: null,
          routeJobId: null,
          error: error instanceof Error ? error.message : String(error),
        })
        failed += 1
      }
      this.emitImportProgress({ batchId, status: 'file-completed', total: candidates.length, completed: outcomes.length, filename, succeeded, failed })
    }
    this.emitImportProgress({ batchId, status: 'completed', total: candidates.length, completed: outcomes.length, filename: null, succeeded, failed })
    return outcomes
  }

  private emitImportProgress(event: FileImportProgressEvent): void {
    for (const listener of this.importProgressListeners) listener(event)
  }

  async importLocalFile(input: {
    filePath: string
    contentHash: string
    byteSize: number
    sourceKey: string
    originalName: string
    localSourceId: string
    localItemId: string
    relativePath: string
    sourceModifiedAt: string
    roomId?: string
  }): Promise<FileImportAcceptedDto> {
    return this.request('/v1/local-file-references', {
      method: 'POST',
      body: JSON.stringify({
        sourceKey: input.sourceKey,
        originalName: input.originalName,
        sourcePath: input.filePath,
        contentHash: input.contentHash,
        byteSize: input.byteSize,
        localSourceId: input.localSourceId,
        localItemId: input.localItemId,
        relativePath: input.relativePath,
        sourceModifiedAt: input.sourceModifiedAt,
      }),
    })
  }

  markLocalFileMissing(input: { localSourceId: string; localItemId: string }): Promise<{ updated: boolean }> {
    return this.request('/v1/local-file-references/status', {
      method: 'PATCH',
      body: JSON.stringify({ ...input, status: 'missing' }),
    })
  }

  /** 整源级联清理：该源在理解引擎的全部文件条目 + 记忆/台账/Room 归属。 */
  purgeLocalSource(localSourceId: string): Promise<{ entries: number; deletedMemoryDocuments: string[] }> {
    const query = new URLSearchParams({ localSourceId })
    return this.request(`/v1/local-file-references?${query.toString()}`, { method: 'DELETE' })
  }

  async projectVaultNote(input: {
    filePath: string
    vaultId: string
    resourceId: string
    relativePath: string
    sourceModifiedAt: string
    roomId: string
  }): Promise<FileImportAcceptedDto> {
    const buffer = await readFile(input.filePath)
    return this.importLocalFile({
      filePath: input.filePath,
      sourceKey: `obsidian:${input.vaultId}:${input.resourceId}`,
      originalName: basename(input.relativePath),
      localSourceId: input.vaultId,
      localItemId: input.resourceId,
      relativePath: input.relativePath,
      sourceModifiedAt: input.sourceModifiedAt,
      contentHash: createHash('sha256').update(buffer).digest('hex'),
      byteSize: buffer.byteLength,
      roomId: input.roomId,
    })
  }

  async importConnectorFile(input: {
    filePath: string
    sourceKey: string
    originalName: string
    provider: string
    connectionId: string
    relativePath: string
    sourceUri: string
    sourceModifiedAt: string
  }): Promise<FileImportAcceptedDto> {
    return this.importPath({ ...input, sourceKind: 'connector' })
  }

  createClipCapture(input: BrowserExtensionCapture): Promise<BrowserExtensionCaptureResult> {
    return this.request('/v1/clipper/captures', { method: 'POST', body: JSON.stringify({
      captureId: input.captureId,
      sourceUrl: input.url,
      canonicalUrl: input.canonicalUrl,
      title: input.title,
      author: input.author,
      publishedAt: input.publishedAt,
      capturedAt: input.capturedAt,
      extractionMode: input.extractionMode,
      markdown: input.markdown,
      extractorVersion: input.extractorVersion,
      assets: input.assets,
    }) })
  }

  uploadClipAsset(captureId: string, assetId: string, data: string): Promise<BrowserExtensionClipperCapture['assets'][number]> {
    return this.request(`/v1/clipper/captures/${encodeURIComponent(captureId)}/assets/${encodeURIComponent(assetId)}`, {
      method: 'PUT', body: JSON.stringify({ data }),
    })
  }

  finalizeClipCapture(captureId: string, failures: Array<{ assetId: string; code?: string }>): Promise<BrowserExtensionClipperCapture> {
    return this.request(`/v1/clipper/captures/${encodeURIComponent(captureId)}/finalize`, {
      method: 'POST', body: JSON.stringify({ failures }),
    })
  }

  retryClipCapture(captureId: string): Promise<{ capture: BrowserExtensionClipperCapture; pendingAssetIds: string[] }> {
    return this.request(`/v1/clipper/captures/${encodeURIComponent(captureId)}/retry`, { method: 'POST' })
  }

  getClipCapture(fileEntryId: string): Promise<BrowserExtensionClipperCapture> {
    return this.request(`/v1/clipper/files/${encodeURIComponent(fileEntryId)}`)
  }

  async readClipAsset(assetId: string): Promise<{ buffer: Buffer; mime: string }> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}/v1/clipper/assets/${encodeURIComponent(assetId)}/content`, {
      headers: { Authorization: `Bearer ${connection.token}` },
    })
    if (!response.ok) throw new Error(`网页剪藏图片读取失败（${response.status}）`)
    return {
      buffer: Buffer.from(await response.arrayBuffer()),
      mime: response.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream',
    }
  }

  private async importPath(input: {
    filePath: string
    sourceKind: 'manual-upload' | 'local-folder' | 'connector' | 'migration' | 'agent-generated' | 'artifact-imported'
    sourceKey: string
    originalName: string
    localSourceId?: string
    localItemId?: string
    relativePath?: string
    sourceModifiedAt?: string
    pipelines?: IngestPipelines
    roomId?: string
    provider?: string
    connectionId?: string
    sourceUri?: string
    /** 钉住既有条目（编辑回填走版本链）而不是按 (sourceKind, sourceKey) 分组。 */
    fileEntryId?: string
  }): Promise<FileImportAcceptedDto> {
    const before = await stat(input.filePath)
    const buffer = await readFile(input.filePath)
    const after = await stat(input.filePath)
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error('文件在导入过程中发生变化，请稍后重试。')
    }
    const form = new FormData()
    form.append('metadata', JSON.stringify({
      sourceKind: input.sourceKind,
      sourceKey: input.sourceKey,
      originalName: input.originalName,
      ...(input.localSourceId ? { localSourceId: input.localSourceId } : {}),
      ...(input.localItemId ? { localItemId: input.localItemId } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.connectionId ? { connectionId: input.connectionId } : {}),
      ...(input.sourceUri ? { sourceUri: input.sourceUri } : {}),
      ...(input.relativePath ? { relativePath: input.relativePath } : {}),
      sourceModifiedAt: input.sourceModifiedAt ?? after.mtime.toISOString(),
      ...(input.pipelines ? { pipelines: input.pipelines } : {}),
      ...(input.roomId ? { roomId: input.roomId } : {}),
      ...(input.fileEntryId ? { fileEntryId: input.fileEntryId } : {}),
    }))
    const uploadMime = imageMime(extname(input.originalName).toLowerCase())
    form.append('file', new Blob([new Uint8Array(buffer)], uploadMime ? { type: uploadMime } : undefined), input.originalName)
    const connection = this.supervisor.getConnection()
    // 上传必须有超时：网关侧或连接异常挂起时，无超时的 fetch 会把整个
    // 目录导入循环无声冻结（2026-10-14 实证：扫描完成后 30 分钟零上传）。
    const response = await fetch(`${connection.baseUrl}/v1/file-imports`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${connection.token}` },
      body: form,
      signal: AbortSignal.timeout(180_000),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: unknown } | null
      throw new Error(typeof body?.error === 'string' ? body.error : `文件上传失败（${response.status}）`)
    }
    return response.json() as Promise<FileImportAcceptedDto>
  }

  /**
   * Agent 生成的 Office 文档入库（office-bridge 调用）。sourceKey 由调用方
   * 携带 idempotencyKey：同键同内容去重、同键新内容走版本链。fileEntryId
   * 钉住条目（人手编辑回填）：跨会话也能落回原条目。
   */
  importAgentGeneratedFile(input: {
    filePath: string
    originalName: string
    sourceKey: string
    roomId?: string
    fileEntryId?: string
  }): Promise<FileImportAcceptedDto> {
    return this.importPath({
      filePath: input.filePath,
      sourceKind: 'agent-generated',
      sourceKey: input.sourceKey,
      originalName: input.originalName,
      // 产物归属 Room（Room 内可见、可引用），但不进 Room 抽取链路：Agent 写出来的
      // 文件不是"收到的资料"，抽成事实会回流污染 room_entity_facts（fa-ts-eval 实测
      // TS 里的算术错误被标成 grade=fact）。gateway 入口与消费端另有同名守卫，这里
      // 是源头默认。memory 保留：它是"我们写过什么"的记忆。
      ...(input.roomId
        ? { roomId: input.roomId, pipelines: { room: false, wiki: false, memory: true } }
        : {}),
      ...(input.fileEntryId ? { fileEntryId: input.fileEntryId } : {}),
    })
  }

  /**
   * 产物库「导入本地 Office 文件」（渲染端经 webUtils 取路径后调用）：
   * 以 sourceKind=artifact-imported 入库并显式归属 Room（room+memory 管线，
   * 与 Agent 产物同组——Room Agent 可引用，不进 wiki）。单文件、用户显式
   * 意图，不走统一导入的高风险审查队列。同路径重复导入命中同一 entry 走版本链。
   * 逐文件互不影响，仅回报成功项（fileId 供渲染端选中打开）。
   */
  async importArtifactFiles(selectedPaths: string[], roomId: string): Promise<Array<{ fileId: string; originalName: string }>> {
    if (!roomId || typeof roomId !== 'string') throw new Error('缺少目标 Room。')
    const imported: Array<{ fileId: string; originalName: string }> = []
    for (const filePath of selectedPaths) {
      if (typeof filePath !== 'string' || !filePath) continue
      const filename = basename(filePath)
      if (!isArtifactImportFileName(filename)) {
        console.warn('[files] artifact import skipped (unsupported format)', { filename })
        continue
      }
      try {
        const uploaded = await this.importPath({
          filePath,
          sourceKind: 'artifact-imported',
          // 确定性 key（同路径重导入命中同一 entry，内容变化走版本链）。
          sourceKey: `artifact:path:${createHash('sha256').update(filePath).digest('hex').slice(0, 40)}`,
          originalName: filename,
          roomId,
          pipelines: { room: true, wiki: false, memory: true },
        })
        imported.push({ fileId: uploaded.fileEntryId, originalName: filename })
      } catch (error) {
        console.warn('[files] artifact import failed', {
          filename,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return imported
  }

  private async waitForMarkdown(fileId: string): Promise<void> {
    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      try {
        await this.readMarkdown(fileId)
        return
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'file_not_parsed') {
          throw new Error(`附件解析失败：${error instanceof Error ? error.message : String(error)}`, { cause: error })
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))
      }
    }
    throw new Error(`附件解析超时：${fileId}`)
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const connection = this.supervisor.getConnection()
    const response = await fetch(`${connection.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${connection.token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
      signal: init?.signal ?? AbortSignal.timeout(60_000),
    })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { message?: unknown; error?: unknown } | null
      const message = typeof body?.message === 'string' && body.message
        ? body.message
        : typeof body?.error === 'string' ? body.error : `文件服务请求失败（${response.status}）`
      throw new Error(message)
    }
    if (response.status === 204) return undefined as T
    return response.json() as Promise<T>
  }
}
