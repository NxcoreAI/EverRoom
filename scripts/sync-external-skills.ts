import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";
import { buildPortableSkillsBundle } from "../apps/gateway/src/modules/agent-access/context-guides.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = resolve(root, "skills");
const check = process.argv.includes("--check");
const DEFAULT_GATEWAY_URL = "http://127.0.0.1:8790/v1/mcp/agents";
const DETERMINISTIC_DATE = new Date("2026-01-01T00:00:00.000Z");

const bundle = buildPortableSkillsBundle(DEFAULT_GATEWAY_URL);

for (const file of bundle.files) {
  const target = resolve(outDir, file.path);
  if (check) {
    if (!existsSync(target)) {
      throw new Error(`Missing generated skill file: ${target}`);
    }
    const existing = readFileSync(target, "utf8");
    if (existing !== file.content) {
      throw new Error(`External skill drift: ${target}`);
    }
    continue;
  }
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, file.content, {
    encoding: "utf8",
    mode: file.path.endsWith(".mjs") ? 0o755 : 0o644,
  });
}

async function main(): Promise<void> {
  const zipPath = resolve(outDir, bundle.archiveName);
  if (check) {
    if (!existsSync(zipPath)) {
      throw new Error(`Missing generated skills zip archive: ${zipPath}`);
    }
    return;
  }
  const zip = new JSZip();
  const rootFolder = zip.folder("everroom-context-skills") ?? zip;
  for (const file of bundle.files) {
    rootFolder.file(file.path, file.content, {
      date: DETERMINISTIC_DATE,
      ...(file.path.endsWith(".mjs") ? { unixPermissions: "755" } : {}),
    });
  }
  const zipBuffer = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    platform: "UNIX",
  });
  mkdirSync(dirname(zipPath), { recursive: true });
  writeFileSync(zipPath, zipBuffer);
  console.log(`Generated ${bundle.files.length} files + ${bundle.archiveName} in ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
