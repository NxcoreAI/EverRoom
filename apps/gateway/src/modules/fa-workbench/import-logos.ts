/**
 * 旧系统（线上 hkcap）项目头像补到本地：把 deal-files 里 logos/… 的文件下下来，
 * 存进本地文件库，项目表里的 logo_url 改成本地文件库的条目编号（file-…）。
 *
 * 旧库里的 logo_url 有两种写法：完整的 Supabase 公共地址，和相对路径 logos/<项目 uuid>/<时间>.<后缀>。
 * 两种都归成桶里的同一个路径，再按路径去重下载。本机不直连桶：下载转给桌面端起的一小段下载程序，
 * 桶的密钥只在那个程序里用；网关只负责整理路径、去重、入库和改项目行。
 */
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { GatewayDatabase } from "../../infrastructure/database/client.js";
import { faProjects } from "../../infrastructure/database/schema.js";
import { resourceOf } from "../fa-data/resources.js";
import type { FaRow } from "../fa-data/rows.js";
import { selectResourceAll } from "../fa-sync/read.js";

/** 按桶里的路径取一份字节；桶里没有时给 null。 */
export interface FaLogoFetcher {
  fetch(path: string): Promise<Buffer | null>;
}

interface LogoUploader {
  upload(input: { filename: string; buffer: Buffer; mime?: string; assetKind?: 'photo' | 'other' }): Promise<{ fileId: string }>;
}

export interface FaLogoImportItem {
  roomId: string;
  dealId: string;
  /** 从 logo_url 整理出来的桶内路径；不是线上的路径时为空。 */
  source: string | null;
  /** 这一步做完以后：本来就能显示（skipped）、补好了（imported）、桶里没有（missing）、出错（failed）。 */
  done: 'skipped' | 'imported' | 'missing' | 'failed';
  message: string | null;
}

export interface FaLogoImportSummary {
  /** 本地项目总数。 */
  total: number;
  /** 本来就能显示、不用处理的项目数。 */
  ready: number;
  /** 需要从桶里补的。 */
  wanted: number;
  imported: number;
  missing: number;
  failed: number;
  items: FaLogoImportItem[];
}

const LOGO_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic']);
const LOGO_PATH = /^logos\/[A-Za-z0-9._\-/]+\.(png|jpe?g|gif|webp|bmp|tiff?|heic)$/i;
const LOCAL_LOGO = /^file-[0-9a-f-]{12,}$/u;
const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
};

export function isLocalLogo(url: string): boolean {
  return LOCAL_LOGO.test(url.trim());
}

/**
 * 线上的 logo_url 换成桶内路径：完整的 Supabase 地址取 URL 里桶名后面那段，
 * 相对路径原样；空值、别的站点的完整地址都不算桶里的文件。
 */
export function logoSupabasePath(url: string | null | undefined): string | null {
  const text = url?.trim() ?? '';
  if (!text) return null;
  if (/^https?:/i.test(text)) {
    const match = /\/storage\/v1\/object\/(?:public|sign)\/[^/]+\/(.+?)(?:\?.*)?$/u.exec(text);
    return match?.[1] ? decodeURIComponent(match[1]) : null;
  }
  return /^logos\//u.test(text) ? text : null;
}

/** 按桶里的路径取本机已下好的文件；没有就返回 null。 */
export async function loadLocalLogos(directory: string): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full, prefix ? `${prefix}/${entry.name}` : entry.name); continue }
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (LOGO_PATH.test(path)) out.set(path, await readFile(full));
    }
  };
  await walk(directory, '');
  return out;
}

/** 项目表里要处理的几列。 */
function logoRows(db: GatewayDatabase): Array<{ roomId: string; dealId: string; shortName: string; logoUrl: string }> {
  return selectResourceAll(db, 'deals').map((row: FaRow) => ({
    roomId: String(row.room_id ?? ''),
    dealId: String(row.id ?? ''),
    shortName: String(row.short_name ?? ''),
    logoUrl: typeof row.logo_url === 'string' ? row.logo_url : '',
  }));
}

function extensionOf(path: string): string {
  const name = path.split('/').pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * 补头像。fetch 给了就进入下载这一步；没给只整理路径、报出要补多少。
 * 同一个桶内路径给多个项目用时只下一次；下载失败的只试一次。
 */
export async function importProjectLogos(
  db: GatewayDatabase,
  files: LogoUploader | null,
  fetch: FaLogoFetcher | null,
): Promise<FaLogoImportSummary> {
  const rows = logoRows(db);
  const summary: FaLogoImportSummary = { total: rows.length, ready: 0, wanted: 0, imported: 0, missing: 0, failed: 0, items: [] };
  const saved = new Map<string, string | null>();

  for (const row of rows) {
    const item: FaLogoImportItem = { roomId: row.roomId, dealId: row.dealId, source: null, done: 'skipped', message: null };
    const current = row.logoUrl.trim();
    if (!current) {
      summary.items.push(item);
      continue;
    }
    // 已经能在本地显示：本地文件库的条目，或别的站点上的完整地址。
    if (/^https?:\/\//i.test(current) && !logoSupabasePath(current)) {
      summary.ready += 1;
      summary.items.push(item);
      continue;
    }
    if (isLocalLogo(current)) {
      summary.ready += 1;
      summary.items.push(item);
      continue;
    }
    const source = logoSupabasePath(current);
    item.source = source;
    if (!source) {
      summary.items.push(item);
      continue;
    }
    summary.wanted += 1;
    if (!fetch || !files) {
      summary.items.push(item);
      continue;
    }
    const extension = extensionOf(source);
    if (!LOGO_EXTENSIONS.has(extension)) {
      item.done = 'failed';
      item.message = `头像的格式不认：.${extension || '（没有后缀）'}`;
      summary.failed += 1;
      summary.items.push(item);
      continue;
    }
    if (!saved.has(source)) {
      const buffer = await fetch.fetch(source).catch(() => null);
      saved.set(source, buffer ? await saveLogo(files, row.shortName, extension, buffer) : null);
    }
    const fileId = saved.get(source) ?? null;
    if (!fileId) {
      item.done = 'missing';
      item.message = '桶里没有这个文件';
      summary.missing += 1;
      summary.items.push(item);
      continue;
    }
    db.update(faProjects).set({ logoUrl: fileId, updatedAt: new Date() }).where(eq(faProjects.id, row.dealId)).run();
    item.done = 'imported';
    summary.imported += 1;
    summary.items.push(item);
  }
  return summary;
}

/** 一份头像存进本地文件库，返回条目编号。文件库按内容去重，同一份字节只存一次。 */
async function saveLogo(files: LogoUploader, shortName: string, extension: string, buffer: Buffer): Promise<string> {
  const filename = `${(shortName || 'logo').replace(/[\\/:*?"<>|]/g, '-')}-logo.${extension}`;
  const uploaded = await files.upload({ filename, buffer, mime: MIME_BY_EXTENSION[extension] ?? 'application/octet-stream', assetKind: 'photo' });
  return uploaded.fileId;
}

/** 下载转给桌面端的下载程序：它拿着桶的密钥去取。 */
export function fetcherViaBridge(baseUrl: string, token: string): FaLogoFetcher {
  return {
    fetch(path) {
      const url = new URL('/logo', baseUrl);
      url.searchParams.set('path', path);
      const requester = url.protocol === 'https:' ? httpsRequest : httpRequest;
      return new Promise<Buffer | null>((resolve, reject) => {
        const request = requester({
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers: { Authorization: `Bearer ${token}` },
          timeout: 30_000,
        }, (response: IncomingMessage) => {
          if (response.statusCode === 404) { response.resume(); resolve(null); return; }
          if ((response.statusCode ?? 500) >= 400) {
            response.resume();
            reject(new Error(`下载头像的服务返回 ${String(response.statusCode)}`));
            return;
          }
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => { chunks.push(chunk) });
          response.on('end', () => { resolve(Buffer.concat(chunks)) });
          response.on('error', reject);
        });
        request.on('timeout', () => { request.destroy(new Error('下载头像超时')) });
        request.on('error', reject);
        request.end();
      });
    },
  };
}