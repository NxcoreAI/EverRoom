// ESLint flat config —— EverRoom
// 分层 import 边界 + 大文件治理。规则报错信息写"根因 + 正确做法"（见 docs/standards）。
// 运行：pnpm lint（根）或 eslint <path>
//
// 依赖解析：eslint/typescript-eslint 按根 package.json devDependencies 安装后删除本段 hack。
// 当前 pnpm 临时目录在本机不可写，工具链暂以 npm 全局安装代替，用 NODE_PATH 兜底解析。
const path = require('node:path')
const fs = require('node:fs')
function resolveOrGlobal(name) {
  try { return require(name) } catch { /* fall through */ }
  const roots = (process.env.NODE_PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const root of roots) {
    const candidate = path.join(root, name)
    if (fs.existsSync(candidate)) return require(candidate)
  }
  throw new Error(`eslint.config.cjs: 无法解析 ${name}——先 pnpm add -D -w eslint typescript-eslint @eslint/js globals，并清掉 NODE_PATH hack`)
}
const js = resolveOrGlobal('@eslint/js')
const tseslint = resolveOrGlobal('typescript-eslint')
const globals = resolveOrGlobal('globals')
const reactHooks = resolveOrGlobal('eslint-plugin-react-hooks')

module.exports = tseslint.config(
  { ignores: [
    '**/node_modules/**',
    '**/dist/**',
    '**/out/**',
    '**/build/**',
    '**/vendor/**',
    '**/debug/**',
    '**/coverage/**',
    'apps/desktop/src/renderer/**/*.d.ts',
    'index.js',           // 根目录历史构建产物（待 git rm --cached）
    '.agents/**',
    'docs/**',
    'assets/**',
    'submodules/**',
  ] },

  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs['recommended-latest'],

  // 全仓通用基线：error 只留 import 边界与高风险项；
  // 存量问题（no-explicit-any / preserve-caught-error / no-useless-assignment 等）先降为 warn，
  // 待存量清零后逐条升回 error——规则只增不减（见 docs/standards/testing.md 的治理约定）。
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'preserve-caught-error': 'warn',
      'no-useless-assignment': 'warn',
      'no-empty': 'warn',
      // 以下为存量清理项（desktop 24 / gateway 53 处），目标清零后升 error；治理台账见 docs/standards/testing.md
      'preserve-caught-error': 'warn',
      'no-useless-escape': 'warn',
      'no-irregular-whitespace': 'warn',
      'prefer-const': 'warn',
      'no-control-regex': 'warn',
      'no-unsafe-finally': 'warn',
      'no-fallthrough': 'warn',
      'no-ex-assign': 'warn',
      'no-misleading-character-class': 'warn',
      '@typescript-eslint/no-empty-object-type': 'warn',
      // 存量 23 处，清零路径见 docs/standards/frontend 治理表；新代码不应再增
      'react-hooks/exhaustive-deps': 'warn',
      // latest-ref 惯用法（render 中写 ref.current 同步最新值）在此仓库是合法模式
      'react-hooks/refs': 'warn',
      // react-hooks v6 自带 React Compiler 系规则；这四类存量巨大（54+ 处），
      // 先降 warn 治理，新代码不应再增——清零后逐条升回 error
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/static-components': 'warn',
      'react-hooks/incompatible-library': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/component-hook-factories': 'warn',
      // React Compiler 无法保序的既有 memoization（2 处）与测试文件里的模块级变量改写
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/globals': 'warn',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/tests/**'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },

  // ── desktop 四层隔离 ──────────────────────────────────────────
  // renderer 不碰 main / 裸 electron：系统能力只经 preload 暴露的 window.nxcore。
  {
    files: ['apps/desktop/src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      'no-restricted-imports': ['error',
        {
          paths: [
            {
              name: 'electron',
              message: 'renderer 禁止 import electron：系统能力走 window.nxcore（preload 暴露）。见 AGENTS.md 硬边界 1。',
            },
          ],
          patterns: [
            {
              group: ['@sentry/electron/main'],
              message: 'renderer 只许 @sentry/electron/renderer（官方 renderer SDK，经 preload 桥接）；主进程包禁止入 renderer。',
            },
            {
              group: ['**/src/main/**', '../main/**', '../../main/**'],
              message: 'renderer 禁止 import 主进程代码（含类型）：共享的放 src/shared/。见 AGENTS.md 硬边界 1。',
            },
            {
              group: ['**/src/preload/**'],
              message: 'renderer 禁止 import preload：用全局 window.nxcore。见 AGENTS.md 硬边界 1。',
            },
          ],
        },
      ],
    },
  },
  // preload 只许白名单 electron API；不碰 renderer。
  {
    files: ['apps/desktop/src/preload/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: {
      'no-restricted-imports': ['error',
        {
          patterns: [
            {
              group: ['renderer/**', '../renderer/**', '../../renderer/**'],
              message: 'preload 不 import renderer。',
            },
          ],
        },
      ],
    },
  },
  // main 不 import renderer（连资产都不行——共享资产放 shared/ 或复制）。
  {
    files: ['apps/desktop/src/main/**/*.ts'],
    // desktop tsconfig 带 DOM lib（Electron main 操作 WebContentsView 时合法使用 window/document），
    // lint globals 与 tsconfig 保持同口径。
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: {
      'no-restricted-imports': ['error',
        {
          patterns: [
            {
              group: ['**/src/renderer/**', '../renderer/**', '../../renderer/**'],
              message: '主进程禁止 import renderer（含 png 等资产）：会让层级耦合复发。共享资产放 src/shared/ 或两处各自持有。见 AGENTS.md 硬边界 1。',
            },
          ],
        },
      ],
    },
  },

  // ── 大文件治理（CODEX.md 目标 300 行，先 1200 硬顶 + 800 警告）──
  {
    files: ['apps/desktop/src/**/*.{ts,tsx}', 'apps/gateway/src/**/*.ts', 'packages/*/src/**/*.ts'],
    rules: {
      'max-lines': ['warn', { max: 800, skipBlankLines: false, skipComments: false }],
    },
  },

  // gateway / packages / 脚本：node 环境；renderer 下零散调试 js 同样按 browser 处理
  {
    files: ['apps/gateway/**/*.ts', 'packages/*/src/**/*.ts', 'scripts/**/*.{ts,mjs}'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['apps/desktop/src/renderer/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
)
