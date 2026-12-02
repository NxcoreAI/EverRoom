import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative } from "node:path";
import { promisify } from "node:util";
import JSZip from "jszip";
import type { ReaderBuilder } from "./builder.js";
import type { ReadAttachment } from "./index.js";
import { extensionOf, supportedExtension } from "./kinds.js";

const execFileAsync = promisify(execFile);
const MAX_MEMBERS = 500;
const MAX_MEMBER_BYTES = 200 * 1024 * 1024;
const MAX_TOTAL_BYTES = 1024 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 120_000;

interface Member {
  path: string;
  bytes: number;
  data: Buffer | null;
}

/**
 * 压缩包：包本身只读成一份清单，里面的文件原样交回去，由调用方逐个入库。
 * zip 在进程里解。rar 和 7z 用系统自带的解压程序（macOS 和常见 Linux 都有 tar），
 * 这台电脑上没有就如实记下来。
 */
export async function readArchive(
  filename: string,
  buffer: Buffer,
  builder: ReaderBuilder,
): Promise<{ attachments: ReadAttachment[] }> {
  const extension = extensionOf(filename);
  const members = extension === "zip" ? await zipMembers(buffer) : await extractedMembers(filename, buffer);
  const attachments: ReadAttachment[] = [];
  builder.page(1, { textLayerStatus: "absent", ocrStatus: "not-needed" });
  builder.block("heading", `压缩包，共 ${String(members.length)} 个文件`, { nativeRef: "archive:summary" });
  members.forEach((member, index) => {
    builder.block("list-item", `${member.path}（${String(Math.round(member.bytes / 1024))} KB）`, {
      nativeRef: `archive:entry:${String(index + 1)}`,
    });
    if (!member.data) {
      builder.warn("archive-member-unread", member.path);
      return;
    }
    if (supportedExtension(extensionOf(member.path))) {
      attachments.push({ filename: basename(member.path), buffer: member.data });
    } else {
      builder.warn("archive-member-unsupported", member.path);
    }
  });
  return { attachments };
}

/** 里面的文件按路径排序。目录、系统生成的垃圾文件、隐藏文件不要。 */
function wanted(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  return !normalized.endsWith("/")
    && !normalized.startsWith("__MACOSX/")
    && !normalized.split("/").some((segment) => segment.startsWith(".") || segment === "__MACOSX");
}

async function zipMembers(buffer: Buffer): Promise<Member[]> {
  const zip = await JSZip.loadAsync(buffer);
  const members: Member[] = [];
  let total = 0;
  for (const path of Object.keys(zip.files).sort()) {
    const entry = zip.files[path]!;
    if (entry.dir || !wanted(path)) continue;
    if (members.length >= MAX_MEMBERS) break;
    const declared = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (declared > MAX_MEMBER_BYTES || total + declared > MAX_TOTAL_BYTES) {
      members.push({ path, bytes: declared, data: null });
      continue;
    }
    try {
      const data = Buffer.from(await entry.async("uint8array"));
      total += data.length;
      members.push({ path, bytes: data.length, data });
    } catch {
      // 加了密的、坏了的：记下名字，不耽误别的。
      members.push({ path, bytes: declared, data: null });
    }
  }
  return members;
}

async function extractedMembers(filename: string, buffer: Buffer): Promise<Member[]> {
  const directory = await mkdtemp(join(tmpdir(), "nxcore-archive-"));
  try {
    const archivePath = join(directory, `archive${filename.slice(filename.lastIndexOf("."))}`);
    await writeFile(archivePath, buffer);
    const output = join(directory, "out");
    await mkdir(output);
    try {
      await execFileAsync("tar", ["-xf", archivePath, "-C", output], { timeout: EXTRACT_TIMEOUT_MS });
    } catch (error) {
      throw new Error(`archive_extract_failed:${error instanceof Error ? error.message.split("\n")[0] : String(error)}`, { cause: error });
    }
    const members = await collect(output, output);
    // 整包解出来以后才知道大小。太大了不交回去。
    return members.reduce((total, member) => total + member.bytes, 0) <= MAX_TOTAL_BYTES ? members : members.map((member) => ({ ...member, data: null }));
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function collect(root: string, directory: string): Promise<Member[]> {
  const members: Member[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (members.length >= MAX_MEMBERS) break;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      members.push(...await collect(root, full));
      continue;
    }
    if (!entry.isFile() || !wanted(relative(root, full))) continue;
    const { size } = await stat(full);
    if (size > MAX_MEMBER_BYTES) {
      members.push({ path: relative(root, full), bytes: size, data: null });
      continue;
    }
    members.push({ path: relative(root, full), bytes: size, data: Buffer.from(await readFile(full)) });
  }
  return members;
}
