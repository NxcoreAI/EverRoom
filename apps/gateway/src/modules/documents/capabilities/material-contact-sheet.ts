/**
 * 候选配图拼图速览（Contact Sheet）：把 1~9 张 `everroom-material://<sha256>`
 * 素材合成一张带编号与尺寸标注的低分辨率 JPEG 网格图，让主 Agent 一次视觉调用即可
 * 精准识别画面主体、剔除无关 Logo/水印/拼图，并为 Hero/产品/技术槽位选对图。
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";

const MATERIAL_HASH_RE = /^everroom-material:\/\/([a-f0-9]{64})$/;

export const MAX_CONTACT_SHEET_ITEMS = 9;
const GRID_COLS = 3;
const CELL_W = 360;
const CELL_H = 240;
const HEADER_H = 28;
const PAD = 12;
const GAP = 10;
const JPEG_QUALITY = 82;

export interface ContactSheetItemResult {
  index: number;
  ref: string;
  label?: string;
  ok: boolean;
  width?: number;
  height?: number;
  orientation?: "landscape" | "portrait" | "square";
  error?: string;
}

export interface ContactSheetOutput {
  items: ContactSheetItemResult[];
  imageBase64: string | null;
  mimeType: "image/jpeg";
  width: number;
  height: number;
}

export type MaterialByteReader = (
  contentHash: string,
) => Promise<{ buffer: Buffer; mime: string } | null>;

function orientationOf(w: number, h: number): "landscape" | "portrait" | "square" {
  const ratio = w / h;
  if (ratio > 1.1) return "landscape";
  if (ratio < 0.9) return "portrait";
  return "square";
}

function truncateLabel(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export async function buildMaterialContactSheet(
  refs: readonly string[],
  readMaterial: MaterialByteReader,
  labels?: readonly string[],
): Promise<ContactSheetOutput> {
  const bounded = refs.slice(0, MAX_CONTACT_SHEET_ITEMS);
  const cols = Math.min(GRID_COLS, Math.max(1, bounded.length));
  const rows = Math.max(1, Math.ceil(bounded.length / cols));
  const canvasW = PAD * 2 + cols * CELL_W + (cols - 1) * GAP;
  const canvasH = PAD * 2 + rows * (CELL_H + HEADER_H) + (rows - 1) * GAP;

  const canvas = createCanvas(canvasW, canvasH);
  const ctx = canvas.getContext("2d");

  // 整体深灰底板，让浅底白图与透明 Logo 的边界清晰可见。
  ctx.fillStyle = "#1E242B";
  ctx.fillRect(0, 0, canvasW, canvasH);

  const items: ContactSheetItemResult[] = [];
  let loadedCount = 0;

  for (let i = 0; i < bounded.length; i += 1) {
    const ref = bounded[i]!.trim();
    const label = labels?.[i]?.trim() || undefined;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cellX = PAD + col * (CELL_W + GAP);
    const cellY = PAD + row * (CELL_H + HEADER_H + GAP);
    const imgY = cellY + HEADER_H;

    // 顶部编号条
    ctx.fillStyle = "#11161C";
    ctx.fillRect(cellX, cellY, CELL_W, HEADER_H);
    // 图像区中性浅灰底（方便识别透明底浅色/深色 Logo）
    ctx.fillStyle = "#E5E7EB";
    ctx.fillRect(cellX, imgY, CELL_W, CELL_H);

    const match = MATERIAL_HASH_RE.exec(ref);
    if (!match) {
      drawErrorCell(ctx, cellX, cellY, imgY, i + 1, "无效 materialRef", label);
      items.push({ index: i + 1, ref, ...(label ? { label } : {}), ok: false, error: "无效 materialRef 格式" });
      continue;
    }

    const material = await readMaterial(match[1]!).catch(() => null);
    if (!material) {
      drawErrorCell(ctx, cellX, cellY, imgY, i + 1, "素材未找到", label);
      items.push({ index: i + 1, ref, ...(label ? { label } : {}), ok: false, error: "素材不存在或已失效" });
      continue;
    }

    let img: Awaited<ReturnType<typeof loadImage>>;
    try {
      img = await loadImage(material.buffer);
    } catch {
      drawErrorCell(ctx, cellX, cellY, imgY, i + 1, "图片解码失败", label);
      items.push({ index: i + 1, ref, ...(label ? { label } : {}), ok: false, error: "图片解码失败" });
      continue;
    }

    const iw = img.width;
    const ih = img.height;
    if (!iw || !ih) {
      drawErrorCell(ctx, cellX, cellY, imgY, i + 1, "空尺寸图片", label);
      items.push({ index: i + 1, ref, ...(label ? { label } : {}), ok: false, error: "空尺寸图片" });
      continue;
    }

    // contain 缩放进图像区，保证完整画面不被裁掉（便于辨认边缘水印/文字/Logo）
    const scale = Math.min(CELL_W / iw, CELL_H / ih);
    const dw = Math.max(1, Math.round(iw * scale));
    const dh = Math.max(1, Math.round(ih * scale));
    const dx = cellX + Math.round((CELL_W - dw) / 2);
    const dy = imgY + Math.round((CELL_H - dh) / 2);
    ctx.drawImage(img, dx, dy, dw, dh);

    // 边框
    ctx.strokeStyle = "#334155";
    ctx.lineWidth = 1;
    ctx.strokeRect(cellX + 0.5, cellY + 0.5, CELL_W - 1, CELL_H + HEADER_H - 1);

    // 顶部标注：#1  2666x1777  label
    ctx.fillStyle = "#F97316";
    ctx.fillRect(cellX, cellY, 36, HEADER_H);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "bold 14px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(`#${i + 1}`, cellX + 8, cellY + HEADER_H / 2);

    const metaText = label
      ? `${iw}×${ih} · ${truncateLabel(label, 24)}`
      : `${iw}×${ih}`;
    ctx.fillStyle = "#E2E8F0";
    ctx.font = "12px sans-serif";
    ctx.fillText(metaText, cellX + 44, cellY + HEADER_H / 2);

    loadedCount += 1;
    items.push({
      index: i + 1,
      ref,
      ...(label ? { label } : {}),
      ok: true,
      width: iw,
      height: ih,
      orientation: orientationOf(iw, ih),
    });
  }

  if (loadedCount === 0) {
    return {
      items,
      imageBase64: null,
      mimeType: "image/jpeg",
      width: canvasW,
      height: canvasH,
    };
  }

  const jpegBuf = await canvas.encode("jpeg", JPEG_QUALITY);
  return {
    items,
    imageBase64: Buffer.from(jpegBuf).toString("base64"),
    mimeType: "image/jpeg",
    width: canvasW,
    height: canvasH,
  };
}

function drawErrorCell(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  cellX: number,
  cellY: number,
  imgY: number,
  index: number,
  reason: string,
  label?: string,
): void {
  ctx.fillStyle = "#EF4444";
  ctx.fillRect(cellX, cellY, 36, HEADER_H);
  ctx.fillStyle = "#FFFFFF";
  ctx.font = "bold 14px sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(`#${index}`, cellX + 8, cellY + HEADER_H / 2);
  ctx.fillStyle = "#FCA5A5";
  ctx.font = "12px sans-serif";
  ctx.fillText(label ? truncateLabel(label, 26) : reason, cellX + 44, cellY + HEADER_H / 2);

  ctx.fillStyle = "#374151";
  ctx.font = "13px sans-serif";
  ctx.fillText(reason, cellX + 16, imgY + CELL_H / 2);
}
