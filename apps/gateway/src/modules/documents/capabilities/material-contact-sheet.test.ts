import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { buildMaterialContactSheet } from "./material-contact-sheet.js";

async function solidPng(width: number, height: number, fill: string): Promise<Buffer> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, width, height);
  return Buffer.from(await canvas.encode("png"));
}

describe("buildMaterialContactSheet", () => {
  it("composites valid materials into a numbered JPEG contact sheet and reports metadata", async () => {
    const hashA = "a".repeat(64);
    const hashB = "b".repeat(64);
    const hashMissing = "c".repeat(64);
    const landscape = await solidPng(800, 400, "#C2592A");
    const portrait = await solidPng(300, 600, "#1F1B18");

    const store = new Map<string, { buffer: Buffer; mime: string }>([
      [hashA, { buffer: landscape, mime: "image/png" }],
      [hashB, { buffer: portrait, mime: "image/png" }],
    ]);

    const result = await buildMaterialContactSheet(
      [
        `everroom-material://${hashA}`,
        `everroom-material://${hashB}`,
        `everroom-material://${hashMissing}`,
        "invalid-ref",
      ],
      async (hash) => store.get(hash) ?? null,
      ["hero.jpg", "detail.jpg", "missing.jpg", "bad"],
    );

    expect(result.mimeType).toBe("image/jpeg");
    expect(result.imageBase64).toBeTruthy();
    const decoded = Buffer.from(result.imageBase64!, "base64");
    // JPEG SOI header 0xFF 0xD8
    expect(decoded[0]).toBe(0xff);
    expect(decoded[1]).toBe(0xd8);

    expect(result.items).toHaveLength(4);
    expect(result.items[0]).toMatchObject({
      index: 1,
      ok: true,
      width: 800,
      height: 400,
      orientation: "landscape",
      label: "hero.jpg",
    });
    expect(result.items[1]).toMatchObject({
      index: 2,
      ok: true,
      width: 300,
      height: 600,
      orientation: "portrait",
      label: "detail.jpg",
    });
    expect(result.items[2]).toMatchObject({ index: 3, ok: false });
    expect(result.items[3]).toMatchObject({ index: 4, ok: false });
  });

  it("returns imageBase64=null when no material can be loaded", async () => {
    const result = await buildMaterialContactSheet(
      ["bad-ref"],
      async () => null,
    );
    expect(result.imageBase64).toBeNull();
    expect(result.items).toEqual([
      { index: 1, ref: "bad-ref", ok: false, error: "无效 materialRef 格式" },
    ]);
  });
});
