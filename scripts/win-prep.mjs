// Windows 安装包的整理：去掉 macOS 专属侧车、确认原生二进制是 win32 的。由 scripts/release-desktop-local.sh 在 win 构建目录里调用。
import { cpSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
if (!existsSync(join(root, 'apps/desktop/build/packaged-env.json'))) {
  console.error('win-prep: 先跑 apps/desktop 的 generate-packaged-env.mjs（release-desktop-local.sh 会自己跑）')
  process.exit(1)
}
const desktop = join(root, 'apps/desktop')
const build = join(desktop, 'build')
const gatewayNodeModules = join(root, 'apps/gateway/dist/node_modules')

// 渠道照 mac 本机包
const envPath = join(build, 'packaged-env.json')
const env = JSON.parse(readFileSync(envPath, 'utf8'))
env.NXCORE_UPDATE_CHANNEL = 'stable'
env.NXCORE_UPDATE_FALLBACK_URL = 'https://everroom-hu.oss-cn-beijing.aliyuncs.com/stable/'
writeFileSync(envPath, `${JSON.stringify(env, null, 2)}\n`)
console.log('packaged-env: channel =', env.NXCORE_UPDATE_CHANNEL)

// 1. canvas：换成 win32-x64 的同版本原生包，去掉 mac 的
const winCanvas = join(root, '.win-native/node_modules/@napi-rs/canvas-win32-x64-msvc')
const canvasDest = join(gatewayNodeModules, '@napi-rs/canvas-win32-x64-msvc')
rmSync(canvasDest, { recursive: true, force: true })
cpSync(winCanvas, canvasDest, { recursive: true, force: true })
rmSync(join(gatewayNodeModules, '@napi-rs/canvas-darwin-arm64'), { recursive: true, force: true })
console.log('canvas win32-x64:', existsSync(join(canvasDest, 'skia.win32-x64-msvc.node')))

// 2. sqlite-vec：electron-builder 的 files 从 apps/desktop/node_modules 解析
const vecSrc = join(root, '.win-native/node_modules/sqlite-vec-windows-x64')
const vecDest = join(desktop, 'node_modules/sqlite-vec-windows-x64')
rmSync(vecDest, { recursive: true, force: true })
cpSync(vecSrc, vecDest, { recursive: true, force: true })
console.log('sqlite-vec windows-x64:', existsSync(join(vecDest, 'vec0.dll')))

// 3. 去掉 mac 专属：vision-ocr 侧车、各运行时的 darwin 目录、xlsx 侧车
rmSync(join(build, 'vision-ocr'), { recursive: true, force: true })
for (const dir of ['oo', 'lark-cli', 'ntn']) {
  rmSync(join(build, dir, 'darwin-arm64'), { recursive: true, force: true })
  rmSync(join(build, dir, 'darwin-x64'), { recursive: true, force: true })
}
rmSync(join(build, 'genoffice-runtime/native/xlsx-sidecar'), { force: true })

// 4. ACP 适配器里的 mac 专属二进制与依赖（不存在就跳过）
const adapters = join(build, 'acp-adapters')
for (const dir of [
  'claude/node_modules/@img',
  'claude/node_modules/@anthropic-ai/claude-agent-sdk/vendor',
  'codex/node_modules/@openai/codex-darwin-arm64',
]) {
  rmSync(join(adapters, dir), { recursive: true, force: true })
}

// 5. 自查：按文件内容找 Mach-O
function walk(dir, out = []) {
  let entries = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (/\.(node|dylib)$/.test(entry.name)) out.push(path)
  }
  return out
}
const candidates = [
  ...walk(join(root, 'apps/gateway/dist')),
  ...walk(join(root, 'apps/desktop/out')),
  ...walk(build),
]
const { execFileSync } = await import('node:child_process')
const machO = []
for (const file of candidates) {
  try {
    const out = execFileSync('file', ['-b', file], { encoding: 'utf8' })
    if (out.includes('Mach-O')) machO.push(file)
  } catch {
    // 读不了的文件跳过
  }
}
console.log(`候选二进制 ${candidates.length} 个，Mach-O ${machO.length} 个`)
for (const file of machO) console.log(' ', file)