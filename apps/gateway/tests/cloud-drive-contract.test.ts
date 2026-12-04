import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  CLOUD_DRIVE_ERROR_CODES,
  CLOUD_DRIVE_READ_TEXT_LIMIT,
  CLOUD_DRIVE_UPLOAD_MAX_BYTES,
  classifyUpstreamStatus,
  statusOfError,
} from "../src/modules/cloud-drive/contract.js";

/**
 * 契约的唯一定义在网关 contract.ts；SaaS 仓库的 fa-cloud-drive.service.ts 里有一份副本。
 * 这个测试把两边的副本逐项比对，防止改了一边忘了另一边。
 */
const SAAS_SERVICE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../everroom_fa_saas/apps/api/src/fa/fa-cloud-drive.service.ts",
);

describe("云盘契约", () => {
  it("上游 404 归「不存在」，401/403/5xx 归「上游故障」", () => {
    expect(classifyUpstreamStatus(404)).toBe(CLOUD_DRIVE_ERROR_CODES.notFound);
    expect(classifyUpstreamStatus(401)).toBe(CLOUD_DRIVE_ERROR_CODES.upstream);
    expect(classifyUpstreamStatus(403)).toBe(CLOUD_DRIVE_ERROR_CODES.upstream);
    expect(classifyUpstreamStatus(502)).toBe(CLOUD_DRIVE_ERROR_CODES.upstream);
  });

  it("WebDAV 客户端抛的错误能从 status / response.status 里取到状态码", () => {
    expect(statusOfError({ status: 404 })).toBe(404);
    expect(statusOfError({ response: { status: 409 } })).toBe(409);
    expect(statusOfError(new Error("boom"))).toBeNull();
    expect(statusOfError(null)).toBeNull();
  });

  it("SaaS 副本与网关契约逐项一致（码表、上限、状态分类）", () => {
    const source = readFileSync(SAAS_SERVICE_PATH, "utf8");
    for (const code of Object.values(CLOUD_DRIVE_ERROR_CODES)) {
      expect(source, `SaaS 副本缺少错误码 ${code}`).toContain(code);
    }
    // 数值在 SaaS 副本里按算式写（512 * 1024 * 1024），在网关里是算好的常量：按数值比。
    const valueOf = (name: string) => {
      const match = source.match(new RegExp(`export const ${name}\\s*=\\s*([0-9_ *]+);`, 'u'));
      return match
        ? Number(match[1]!.replace(/_/gu, '').split('*').map((part) => Number(part.trim())).reduce((left, right) => left * right, 1))
        : null;
    };
    expect(valueOf('CLOUD_DRIVE_UPLOAD_MAX_BYTES')).toBe(CLOUD_DRIVE_UPLOAD_MAX_BYTES);
    expect(valueOf('CLOUD_DRIVE_READ_TEXT_LIMIT')).toBe(CLOUD_DRIVE_READ_TEXT_LIMIT);
    expect(source).toMatch(/classifyUpstreamStatus/u);
    expect(source).toMatch(/statusOfError/u);
  });
});