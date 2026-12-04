/**
 * 云盘图片进 PPT 之前先压到合适的尺寸。
 * 真实项目里的产品原片单张常到 20~40 MB、四五千像素宽；原样塞进 PPT 会让文件又大又慢，
 * 放映尺寸也用不到那个像素密度。这里按 16:9 宽屏 200 DPI 的上限缩图并重新编码；
 * 本来就不大的图原样保留，不做无谓的转码。
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";

/** 最长边像素上限：13.33 英寸宽的幻灯片按 200 DPI 约 2666 像素，再大屏幕上分辨不出来。 */
export const MATERIAL_IMAGE_MAX_EDGE = 2666;

/** 原始字节小于这个数且尺寸不超限时原样保留：转码没有收益，还可能让画质变差。 */
const KEEP_ORIGINAL_MAX_BYTES = 8 * 1024 * 1024;

/** 缩放后重新编码的 JPEG 质量：照片类素材在这个质量下肉眼几乎看不出差别。 */
const JPEG_QUALITY = 88;

export interface PreparedMaterialImage {
  readonly buffer: Buffer;
  readonly mime: string;
  readonly width: number | null;
  readonly height: number | null;
  /** 是否缩过（看结果说明用）。 */
  readonly resized: boolean;
}

/**
 * 按上限缩图：照片重编码成 JPEG，其它（截图、图表）重编码成 PNG 保持清晰。
 * 解码失败时返回原图，由调用方按原字节处理（不因为一次解码失败挡掉配图）。
 */
export async function prepareMaterialImage(buffer: Buffer, mime: string): Promise<PreparedMaterialImage> {
  let image: Awaited<ReturnType<typeof loadImage>>;
  try {
    image = await loadImage(buffer);
  } catch {
    return { buffer, mime, width: null, height: null, resized: false };
  }
  const sourceWidth = image.width;
  const sourceHeight = image.height;
  if (!sourceWidth || !sourceHeight) {
    return { buffer, mime, width: null, height: null, resized: false };
  }
  const longest = Math.max(sourceWidth, sourceHeight);
  const needsResize = longest > MATERIAL_IMAGE_MAX_EDGE;
  if (!needsResize && buffer.byteLength <= KEEP_ORIGINAL_MAX_BYTES) {
    return { buffer, mime, width: sourceWidth, height: sourceHeight, resized: false };
  }
  const scale = needsResize ? MATERIAL_IMAGE_MAX_EDGE / longest : 1;
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = createCanvas(width, height);
  canvas.getContext("2d").drawImage(image, 0, 0, width, height);
  // 照片保留 JPEG；PNG 素材（截图、测算图、带透明底的产品渲染）重编码成 PNG，避免底色变黑。
  const jpeg = mime === "image/jpeg";
  const outMime = jpeg ? "image/jpeg" : "image/png";
  const encoded = jpeg
    ? canvas.encode("jpeg", JPEG_QUALITY)
    : canvas.encode("png");
  const outBuffer = await encoded;
  // 缩图后反而更大的情况（极少）：保留原图，至少不会变差。
  if (outBuffer.byteLength >= buffer.byteLength && !needsResize) {
    return { buffer, mime, width: sourceWidth, height: sourceHeight, resized: false };
  }
  return { buffer: Buffer.from(outBuffer), mime: outMime, width, height, resized: true };
}