import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { MATERIAL_IMAGE_MAX_EDGE, prepareMaterialImage } from "../src/modules/cloud-drive/image-material.js";

function makePng(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#3366cc";
  context.fillRect(0, 0, width, height);
  return canvas.toBuffer("image/png");
}

describe("云盘图片进 PPT 前缩图", () => {
  it("超长边的原片缩到上限，重新编码后返回实际尺寸", async () => {
    const big = makePng(4000, 2000);
    const prepared = await prepareMaterialImage(big, "image/png");
    expect(prepared.resized).toBe(true);
    expect(prepared.width).toBe(MATERIAL_IMAGE_MAX_EDGE);
    expect(prepared.height).toBe(MATERIAL_IMAGE_MAX_EDGE / 2);
    expect(prepared.buffer.byteLength).toBeLessThan(big.byteLength);
  });

  it("本来就不大的图原样保留，不转码", async () => {
    const small = makePng(800, 600);
    const prepared = await prepareMaterialImage(small, "image/png");
    expect(prepared.resized).toBe(false);
    expect(prepared.buffer).toBe(small);
  });

  it("解码失败时原样返回，不挡配图", async () => {
    const notImage = Buffer.from("这不是图片", "utf8");
    const prepared = await prepareMaterialImage(notImage, "image/png");
    expect(prepared.resized).toBe(false);
    expect(prepared.buffer).toBe(notImage);
  });
});
