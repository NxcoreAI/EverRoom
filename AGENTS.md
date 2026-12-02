# AGENTS.md — EverRoom

本地优先的个人上下文工作区：Electron 桌面端 + Fastify Gateway + Agent 运行时。pnpm monorepo。

**先读 [docs/FEATURE-MAP.md](docs/FEATURE-MAP.md)**：功能 → 实现目录 → 验证判据的地图。改任何功能前先在地图上定位。

## 布局

```
apps/desktop/     Electron 主进程 / preload / React renderer（main→shared←renderer，禁止跨层 import）
apps/gateway/     Fastify 5 本地后端，src/modules/ 每模块一个业务域（见 FEATURE-MAP）
packages/         共享契约与运行时（agent-contract / agent-runtime / agent-runtime-pi /
                  document-model / reality-contract / migration-kit）
agents/           随产品发布的 Agent bundle（agent.yaml + SYSTEM.md + skills/ + schemas/）
scripts/          确定性检查与 e2e 冒烟脚本（见下）
docs/             设计文档堆积场；规范在 docs/standards/
```

## 命令（何时跑什么）

- `pnpm typecheck` — 8 包类型链。改任何 ts 后必跑。
- `pnpm lint` — ESLint（import 边界 error + 存量 warn 台账）。提交前跑，error 必须为零。
- `pnpm test:ci` — PR 门槛（5 个关键测试 + skill 生成一致性检查）。提交前跑。
- `pnpm --filter @nxcore/gateway test` / `--filter @nxcore/desktop test` — 全量测试。改 gateway/desktop 逻辑后跑对应包的。
- `node scripts/agent-debug-smoke.mjs` — agent 链路端到端断言（**前置：先按脚本头注释起 fake-runtime 网关**；另两个 agent-debug 脚本自起自清）。改 agent 会话或 run 相关代码后跑。
- `node scripts/render-layout-skills.mjs --check` — slides skill 与 spec 单一真源一致性。改 docs/slides-layout-tree-spec 或 agents/*/skills 后跑。
- `pnpm --filter @nxcore/gateway exec tsx ../../scripts/sync-slides-semantic-schemas.ts --check` — agents/*/schemas 与 gateway 语义契约一致性。改 slides-semantic-contract 或 agent schema 后跑（已进 CI）。
- `pnpm dev` — 起桌面端（Gateway 随 Electron 起动态端口）。
- `scripts/release-desktop-local.sh` — 出 mac / Windows 安装包并发布到阿里云和下载页。先读 [docs/standards/desktop-release.md](docs/standards/desktop-release.md)。

## 硬边界

1. **desktop 四层隔离**：`main/`、`preload/`、`renderer/`、`shared/`。renderer 不 import main 或裸 `electron`（必须走 preload API）；main 不 import renderer（含资源，连类型都不行——共享的放 `shared/`）。
2. **Gateway 业务模块禁直连模型 API**：只能通过 AgentResolver `resolve(agentId)` 拿 runtime。见 docs/subagent-framework-design.zh-CN.md。
3. **agents/*/SYSTEM.md 的公共段落（回复风格、硬边界模式）在 18 个 agent 里逐字重复**：改公共规则必须同步全部副本；只改一份会造成 agent 行为漂移。
4. **schema 变更走 drizzle**：改 apps/gateway/src/infrastructure/database/schema.ts 必须生成对应 migration，不能手改已发布的 migration。

## 规范（按域取用）

- 改 renderer 组件/样式 → [CODEX.md](CODEX.md)（前端三节：视觉真源、组件架构、样式）
- 改 Gateway / 数据库 → [docs/standards/gateway.md](docs/standards/gateway.md)
- 改 agents/ 或写新 agent → [docs/standards/agents.md](docs/standards/agents.md)
- 写测试 → [docs/standards/testing.md](docs/standards/testing.md)
- 打包发布（安装包、OSS、下载页）→ [docs/standards/desktop-release.md](docs/standards/desktop-release.md)
- 产品概念（Room / Evidence / Memory / Context Doc）→ [README.md](README.md) 的 Product model 节

## 提交

conventional commits（`feat(scope): …` / `fix(scope): …`），中文 subject 可。PR 目标 `main` 或 `dev`。改 `.github/`、lockfile、migrations、security、`.env` 相关会触发 AI review 的人工批准标记。
