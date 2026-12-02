# 桌面端依赖审计（2026-12-02）

范围：`apps/desktop` 的 dependencies / devDependencies，另查 `apps/gateway`。
方法：在 `src/`、`scripts/`、`tests/` 和各 vite / electron-vite / vitest 配置里搜 import、require、resolve；对没有引用的包查 git 历史确认来历；用手上安装包里的 app.asar 估体积。

## 不再使用、建议移除

| 包 | 找不到引用的位置 | 关联过的功能 | 建议 |
|---|---|---|---|
| `@codemirror/commands` | 全仓库只有 package.json | 8 月的目录 Vault 编辑器，10 月新 UI 迁移时整体删掉 | 移除，随包打进约 2MB |
| `@codemirror/lang-markdown` | 同上 | 同上 | 移除 |
| `@codemirror/state` | 同上 | 同上 | 移除 |
| `@codemirror/view` | 同上 | 同上 | 移除 |
| `prosemirror-changeset` | 加入时就没有 import | 文档审阅 / 导出，一直没接上 | 移除 |
| `@nxcore/connectors-module` | desktop 源码和配置都没有引用 | 9-03 子模块拆分时统一加进 desktop；连接器改造后桌面端不再直接用 | **先验证再移除**，见下 |
| `pino-pretty`（网关） | 8-17 那次提交删了 import，依赖声明留下了 | 网关开发环境日志格式化 | 移除，没进安装包 |

## 保留但打包可以收窄

| 包 | 情况 | 建议 |
|---|---|---|
| `ntn` | `prepare-ntn.mjs` 要靠它定位二进制，功能是 Notion 导出通道 | 保留依赖；安装包里带了 linux 两份用不到的二进制，`build.files` 加 `!node_modules/ntn/dist/ntn-linux-*/**`，mac 包约省 28MB |
| `npm` | `local-agent-paths.ts` 用它找 npm-cli.js，给 ACP 适配器装依赖 | 保留。`files` 里的 `!node_modules/npm/**` 和 `extraResources` 的 `Resources/npm` 同时存在，实际进包约 924KB，可以只留一处 |
| `pdfjs-dist`、`@napi-rs/canvas` | 在 app.asar.unpacked，经 `@nxcore/connectors-module` 进来 | 跟着上面那条一起处理 |

## 确认仍在用的（不用动）

`echarts`、`mermaid`（编辑区图表，动态 import）；`@antv/g6`、`d3-force`、`pixi.js`、`pixi-viewport`、`gsap`（知识图谱与演示画布）；`docx`、`@tiptap/*`（文档导出与编辑器）；`@sentry/*`、`vite`、`electron-vite`、`@electron/asar`、`@types/*`（构建与类型）。

## 清理顺序

1. 4 个 `@codemirror` + `prosemirror-changeset`：零引用，删完跑 `pnpm typecheck` 和 `pnpm --filter @nxcore/desktop test`。
2. `ntn` 打包过滤：只改 `build.files`，不动依赖。
3. 网关删 `pino-pretty`。
4. `@nxcore/connectors-module`：收益最大（连同 pdfjs-dist、canvas、exceljs、mammoth 约 70MB），但 desktop 的 tsconfig 里还有路径映射，删前要确认没有隐式加载；删后必须打一次包冒烟，确认网关侧不受影响。

## 没查清的部分

- `@nxcore/connectors-module` 当初留在 desktop 依赖里的原因查不到使用点，删除前问一下是否还有别的脚本或工作树用它。
- 以上体积是 app.asar 里的原始大小，压成 dmg 后的实际收益没测。