import { mkdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

import { logDesktop } from '../logging/desktop-logger'
import type { OfficePreviewRegistry } from './office-preview-registry'
import { convertOfficeFileToPdf } from './legacy-convert'

/**
 * slides_export_pdf 导出编排（与 docx-pdf-export.ts 同构）：
 * 优先走 genoffice 进程内整册栅格化 + printToPDF（无外部依赖、与编辑器视图像素一致）；
 * 若渲染层异常失败或不可用，回退 LibreOffice（soffice）转换，避免阻断 Teaser/BP 交付。
 */

export type SlidesPdfExportOutcome =
  | { ok: true; pdfPath: string; engine: 'genoffice' | 'libreoffice' }
  | { ok: false; message: string }

export async function exportSlidesToPdf(options: {
  registry: OfficePreviewRegistry
  fileId: string
  storagePath: string
  originalName: string
  targetDir: string
}): Promise<SlidesPdfExportOutcome> {
  const { registry, fileId, storagePath, originalName, targetDir } = options
  mkdirSync(targetDir, { recursive: true })

  const inProcess = await exportViaGenoffice(registry, fileId, originalName, targetDir)
  if (inProcess.ok) return inProcess

  const fallback = await exportViaLibreOffice(storagePath, originalName, targetDir)
  if (fallback.ok) return fallback
  return {
    ok: false,
    message: inProcess.message ? `${inProcess.message}；${fallback.message}` : fallback.message,
  }
}

async function exportViaGenoffice(
  registry: OfficePreviewRegistry,
  fileId: string,
  originalName: string,
  targetDir: string,
): Promise<{ ok: true; pdfPath: string; engine: 'genoffice' } | { ok: false; message?: string }> {
  const base = basename(originalName, extname(originalName)) || 'presentation'
  const target = join(targetDir, `${base}.pdf`)
  let outcome: Awaited<ReturnType<OfficePreviewRegistry['exportSlidesPdf']>>
  try {
    outcome = await registry.exportSlidesPdf(fileId, target)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logDesktop('office', 'warn', {
      event: 'office.slides-export-pdf.genoffice-threw',
      fileId,
      message,
    })
    return { ok: false, message }
  }
  if (outcome.ok) {
    logDesktop('office', 'info', {
      event: 'office.slides-export-pdf.genoffice-ok',
      fileId,
      path: outcome.pdfPath,
    })
    return { ok: true, pdfPath: outcome.pdfPath, engine: 'genoffice' }
  }
  logDesktop('office', 'warn', {
    event: 'office.slides-export-pdf.genoffice-failed',
    fileId,
    reason: outcome.reason,
    message: outcome.message,
  })
  return { ok: false, message: outcome.message }
}

async function exportViaLibreOffice(
  storagePath: string,
  originalName: string,
  targetDir: string,
): Promise<SlidesPdfExportOutcome> {
  try {
    const converted = await convertOfficeFileToPdf(storagePath, originalName, targetDir)
    if ('unavailable' in converted) {
      return {
        ok: false,
        message: '本机未安装 LibreOffice，且内置 PPT 导出引擎失败，无法导出 PDF。',
      }
    }
    logDesktop('office', 'info', {
      event: 'office.slides-export-pdf.libreoffice-ok',
      originalName,
      path: converted.pdfPath,
    })
    return { ok: true, pdfPath: converted.pdfPath, engine: 'libreoffice' }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}
