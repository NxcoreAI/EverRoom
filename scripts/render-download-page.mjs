// 下载页渲染：给 release-desktop-local.sh 用。
// 入参走环境变量：VERSION / PRODUCT / OSSBASE（阿里云上的版本目录）/ OUT（写到哪里）。
// 只出当前版本有的那两个平台；任意一份缺失也行，页面只列存在的文件由调用方保证。
import { writeFileSync } from 'node:fs'

const { VERSION, PRODUCT, OSSBASE, OUT } = process.env
if (!VERSION || !PRODUCT || !OSSBASE || !OUT) {
  console.error('render-download-page: 需要 VERSION / PRODUCT / OSSBASE / OUT')
  process.exit(1)
}

const esc = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const groups = [
  ['macOS（Apple 芯片）', [
    [`${PRODUCT}-${VERSION}-arm64.dmg`, '安装包，已签名并公证'],
    [`${PRODUCT}-${VERSION}-arm64.zip`, '压缩包，解压后拖进「应用程序」'],
  ]],
  ['Windows（64 位）', [
    [`${PRODUCT}-${VERSION}-windows-x64.exe`, '安装包。未签名，首次运行会提示，选「仍要运行」'],
    [`${PRODUCT}-${VERSION}-windows-x64-portable.exe`, '免安装版，双击即用'],
    [`${PRODUCT}-${VERSION}-windows-x64-portable.zip`, '免安装版压缩包'],
  ]],
]

const sections = groups.map(([title, files]) => `
  <h2>${esc(title)}</h2>
  <ul>
${files.map(([file, note]) => `    <li>
      <span class="name">
        <span class="file">${esc(file)}</span>
        <span class="note">${esc(note)}</span>
      </span>
      <a class="dl" href="${esc(OSSBASE)}/${encodeURIComponent(file)}">下载</a>
    </li>`).join('\n')}
  </ul>`).join('\n')

writeFileSync(OUT, `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(PRODUCT)} ${esc(VERSION)} — 下载</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; font: 15px/1.6 -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif; background: #f6f6f4; color: #1c1c1a; }
  main { max-width: 640px; margin: 0 auto; padding: 48px 20px 64px; }
  h1 { margin: 0 0 4px; font-size: 22px; font-weight: 600; }
  .meta { margin: 0 0 28px; color: #6b6b66; font-size: 13px; }
  h2 { margin: 28px 0 8px; font-size: 14px; font-weight: 600; color: #6b6b66; }
  ul { margin: 0; padding: 0; list-style: none; border-top: 1px solid #e2e2de; }
  li { display: flex; align-items: center; gap: 12px; padding: 14px 0; border-bottom: 1px solid #e2e2de; }
  li .name { flex: 1; min-width: 0; }
  li .file { display: block; font-weight: 500; overflow-wrap: anywhere; }
  li .note { display: block; color: #6b6b66; font-size: 12.5px; }
  a.dl { flex: none; padding: 6px 14px; border-radius: 999px; background: #1c1c1a; color: #fff; text-decoration: none; font-size: 13px; }
  a.dl:hover { opacity: .85; }
  footer { margin-top: 28px; color: #6b6b66; font-size: 12.5px; }
  @media (prefers-color-scheme: dark) {
    body { background: #141413; color: #ecebe7; }
    ul, li { border-color: #2c2c2a; }
    a.dl { background: #ecebe7; color: #141413; }
    .meta, li .note, footer, h2 { color: #9c9c96; }
  }
</style>
</head>
<body>
<main>
  <h1>${esc(PRODUCT)} ${esc(VERSION)}</h1>
  <p class="meta">${new Date().toISOString().slice(0, 10)} 构建 · SHA256 校验和见 SHA256SUMS.txt</p>
${sections}
  <footer>文件放在阿里云对象存储上，链接长期有效。</footer>
</main>
</body>
</html>
`)
console.log(`下载页已写出：${OUT}`)