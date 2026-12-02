# 测试规范

## 分层

| 层 | 位置 | 何时跑 |
|---|---|---|
| 单元/集成 | `apps/gateway/tests/`（215 个）、`apps/desktop/tests/`（196 个）、packages 各自 tests/ | 改对应包后跑对应包全量 |
| CI 切片 | `pnpm test:ci`（5 个关键测试 + skill 生成检查） | 每个 PR 必绿 |
| 确定性冒烟 | `scripts/agent-debug-smoke.mjs` 等 3 个 | 改 agent 会话/run/归档后跑 |
| 生成物门禁 | `scripts/render-layout-skills.mjs --check` + `sync-slides-semantic-schemas.ts --check` | 改 slides spec / 语义契约 / 生成物后跑（两者均已进 CI） |

## 约定

- 文件名以被测模块/组件开头（`knowledge-*.test.ts`、`context-room-*.test.ts`、`office-*.test.tsx`）——[FEATURE-MAP](../FEATURE-MAP.md) 按前缀统计测试覆盖，命名错了等于覆盖率统计失真
- gateway 涉及 LLM 的路径用 FakeAgentRuntime（`@nxcore/agent-runtime`）保持确定性；真实模型连通性由 runtime-config 模块的 validate 端点负责，不进单测
- desktop 测 renderer 组件用 Vitest（参考 `tests/memory-onboarding*.test.tsx`），preload/IPC 桥有专门测试模式（参考 `tests/diary-gateway-bridge.test.ts`）
- 时间敏感逻辑（agent-scheduler 的时区计算、diary 调度）必须用注入时钟，不许依赖真实当前时间

## 冒烟脚本

| 脚本 | 验证什么 | 何时跑 |
|---|---|---|
| `scripts/agent-debug-smoke.mjs` | fake-runtime 网关端到端：鉴权/参数边界/并发 run/事件序/增量重放 | 改 agent 会话或 run 相关代码 |
| `scripts/agent-debug-offline-smoke.mjs` | 离线归档来源只读语义（自起 dev server） | 改 agent-debug 归档 |
| `scripts/agent-debug-archive-e2e.mjs` | Gateway 重启后归档找回与事件链回放（自起 Gateway） | 改归档/恢复逻辑 |

前置说明：`agent-debug-smoke.mjs` 不自起服务，需先按脚本头注释起 fake-runtime 网关再跑；另两个脚本自起自清。断言失败退出码非 0。

## 已知缺口（写新测试时优先补）

- CI 只跑 5/411 个测试文件；`pnpm test` 全量不在任何 workflow——改完跑全量是当前唯一保障。全量摸底（2026-11-23）：gateway 236 文件中 12 失败（16 用例），多与并行改动相关，修复中
- agent-contract、reality-contract 零测试（纯类型包，风险低但非常量导出无守护）
- 无 coverage 度量

## Lint 台账（存量 warn 治理）

`pnpm lint` 当前 0 error。存量 warn 是待清偿的债，**新代码不允许新增 warn**——review 时对新增文件零容忍：

| 区域 | warn 数 | 主要构成 |
|---|---|---|
| apps/desktop/src | 332 | react-hooks set-state-in-effect（54）、exhaustive-deps（23）、preserve-caught-error、no-explicit-any |
| apps/gateway/src | ~147 | preserve-caught-error（27）、no-useless-assignment、no-explicit-any |
| packages | 12 | 零星 |

规则只增不减：存量清零一类，就把该规则从 warn 升回 error（改 eslint.config.cjs 注释里的台账）。升格顺序建议：prefer-const / no-useless-escape（机械可修）→ no-irregular-whitespace → preserve-caught-error → no-explicit-any → react-hooks 系。
