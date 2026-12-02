import { chmod, copyFile, mkdir, access } from 'node:fs/promises'
import { constants } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// 预装 tmeet（腾讯会议数据源通道）。npm 包 @tencentcloud/tmeet 自带五平台
// Go 二进制（dist/tmeet-<platform>），这里在构建/开发准备阶段把当前平台
// 产物拷贝到 build/tmeet/<platform>-<arch>/，产品运行时不做任何网络安装
//（与 prepare-lark-cli.mjs 同模式）。直接调用原生二进制，不走包内的
// Node shim（shim 会尝试写 os.tmpdir() 兜底，产品内不需要）。

const require = createRequire(import.meta.url)
const packageDirectory = dirname(require.resolve('@tencentcloud/tmeet/package.json'))

const PLATFORM_BINARY = {
  'darwin-x64': 'tmeet-macOS-Intel',
  'darwin-arm64': 'tmeet-macOS-AppleSilicon',
  'linux-x64': 'tmeet-Linux-x86_64',
  'linux-arm64': 'tmeet-Linux-ARM64',
  'win32-x64': 'tmeet-Windows-x86_64.exe',
}

const key = `${process.platform}-${process.arch}`
const binaryName = PLATFORM_BINARY[key]
if (!binaryName) {
  throw new Error(`tmeet 不支持当前平台：${key}`)
}
const source = join(packageDirectory, 'dist', binaryName)

async function exists(path) {
  try {
    await access(path, constants.F_OK)
    return true
  } catch {
    return false
  }
}

if (!(await exists(source))) {
  throw new Error(`tmeet binary missing: ${source}（请确认 @tencentcloud/tmeet 已安装）`)
}

const targetDirectory = join(dirname(import.meta.dirname), 'build', 'tmeet', key)
const target = join(targetDirectory, binaryName)
await mkdir(targetDirectory, { recursive: true })
await copyFile(source, target)
if (process.platform !== 'win32') await chmod(target, 0o755)

const version = spawnSync(target, ['--version'], { encoding: 'utf8', timeout: 15_000 })
const versionText = version.status === 0 ? (version.stdout || '').trim() : `exit ${String(version.status)}`
console.log(`Prepared tmeet: ${target} (${versionText})`)
