# Gateway 开发规范

## 分层

- 业务代码全部在 `src/modules/<模块>/`，一个模块一个业务域（见 [FEATURE-MAP](../FEATURE-MAP.md) 的模块表）
- `src/server/create-server.ts` 是唯一组合根：建服务、注册路由。新模块 = 新目录 + 在组合根 register
- `src/infrastructure/` 只放与业务无关的基础设施（database/network/image）
- 路由只做参数校验和调 service；业务逻辑在 service.ts；`routes.ts` 超过 ~500 行时按子域拆分注册文件

## 数据库

- 表定义单一真源是 `src/infrastructure/database/schema.ts`（drizzle）。改表必须走 migration：
  ```bash
  pnpm --dir apps/gateway db:generate
  ```
  已发布的 migration 不改，只追加
- 跨模块共享的表（如 room_entity_facts 同时被 knowledge 和 context-rooms 用）改 schema 前先 grep 两边用法
- 新表默认带内容哈希或稳定 id，避免下游复制存储（"one asset, many references" 原则，见 README Architecture 节）

## 边界

- 业务模块**禁止直连模型 API**：拿 runtime 只能经 AgentResolver `resolve(agentId)`（见 `src/modules/agent/resolver.ts`）
- 出站 HTTP 用 `src/http/logged-axios.ts` 或 `src/infrastructure/network/proxy-fetch.ts`，不要裸 axios/fetch
- 外部副作用（写入/发送）与只读查询分路由，破坏性操作走确认制（参考 fa-archive 三张确认表的模式）

## 错误与日志

- service 抛领域错误类型，全局错误映射在 create-server.ts（AsrError/MemoryGatewayError/RealityError/DocumentServiceError 模式）
- 日志走 pino logger，禁止 console.*；敏感头与 token 必须脱敏（已有全局 hook，别绕过）

## 测试

- 测试放 `apps/gateway/tests/`，文件名以模块名开头（`knowledge-*.test.ts`、`context-room-*.test.ts`）——FEATURE-MAP 按前缀统计覆盖
- 涉及 LLM 的模块用 FakeAgentRuntime（`@nxcore/agent-runtime`）测确定性路径；真实模型路径不进单测
- 改完跑：`pnpm --filter @nxcore/gateway test`（全量）或至少 `pnpm --filter @nxcore/gateway exec vitest run tests/<模块前缀>`
