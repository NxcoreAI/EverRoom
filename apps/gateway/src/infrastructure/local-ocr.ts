import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const TIMEOUT_MS = 60_000;

export interface LocalOcrLine {
  text: string;
  confidence: number;
  /** 相对图片宽高的比例，0 到 1，原点在左上角。 */
  box: { x: number; y: number; width: number; height: number };
}

export interface LocalOcrResult {
  width: number;
  height: number;
  lines: LocalOcrLine[];
}

/**
 * 随包的本机文字识别（macOS Vision 侧车 vision-ocr）。不联网。
 * 用“精确”档：快速档认中文会出乱码。
 */
export class LocalOcr {
  constructor(readonly executable: string | null) {}

  get available(): boolean {
    return Boolean(this.executable);
  }

  async recognizeFile(path: string): Promise<LocalOcrResult> {
    if (!this.executable) throw new Error("local_ocr_unavailable");
    const { stdout } = await execFileAsync(this.executable, [path], { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
    return parseOcrOutput(stdout);
  }

  async recognizeBuffer(buffer: Buffer, extension: string): Promise<LocalOcrResult> {
    if (!this.executable) throw new Error("local_ocr_unavailable");
    const directory = await mkdtemp(join(tmpdir(), "nxcore-ocr-"));
    const suffix = extension.startsWith(".") ? extension : `.${extension}`;
    const file = join(directory, `image${suffix}`);
    try {
      await writeFile(file, buffer);
      return await this.recognizeFile(file);
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

function parseOcrOutput(stdout: string): LocalOcrResult {
  const trimmed = stdout.trim();
  const start = trimmed.indexOf("{");
  if (start < 0) throw new Error(`local_ocr_invalid_output:${trimmed.slice(0, 120)}`);
  const payload = JSON.parse(trimmed.slice(start)) as {
    ok?: boolean;
    error?: string;
    result?: { width?: number; height?: number; lines?: Array<{ text?: string; confidence?: number; box?: number[] }> };
  };
  if (!payload.ok || !payload.result) throw new Error(`local_ocr_failed:${payload.error ?? "unknown"}`);
  const result = payload.result;
  const lines: LocalOcrLine[] = [];
  for (const line of result.lines ?? []) {
    const text = (line.text ?? "").trim();
    const [x = 0, y = 0, width = 0, height = 0] = line.box ?? [];
    if (!text) continue;
    // Vision 的原点在左下角，这里换成左上角。
    lines.push({ text, confidence: line.confidence ?? 0, box: { x, y: 1 - (y + height), width, height } });
  }
  return { width: result.width ?? 0, height: result.height ?? 0, lines };
}
