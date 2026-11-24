# Agent Bundle 开发规范

`agents/` 是随产品发布的 Agent bundle，Gateway 构建时复制到 `apps/gateway/dist/agents`。目录结构：`agent.yaml + SYSTEM.md + skills/ + schemas/`。体系设计见 [subagent-framework-design](../subagent-framework-design.zh-CN.md)。

## agent.yaml

- `kind: builtin`：Gateway 内置 LLM 入口的定义，声明 capabilities + tools 白名单——**权限只认这里，SYSTEM.md 里写的工具如果不在白名单等于不存在**
- `kind: dispatch_only`：开发者子代理，只能被主 Agent 的 `agent_dispatch` 调用，不与用户直接对话
- 涉及并发的加 policy（参考 slides-layouter 的 maxConcurrency/timeoutSeconds，其注释记录了并发窗口与池容量的匹配关系）

## SYSTEM.md

- **公共段落（回复风格 ASD-STE100 块、硬边界"不可信数据"块）在 18 个 agent 里逐字重复**：改公共规则必须 grep 全部副本同步改（`grep -l ASD-STE100 agents/*/SYSTEM.md`），只改一份 = agent 行为漂移
- 只写该 agent 独有的裁决规则；工具路由、参数语义以工具自身 description 为准，不要在 SYSTEM.md 复述
- 检查长度：main 24.8KB 已接近实际可用的注意力上限，新增规则先考虑删旧规则

## skills 与 schemas

- 生成物类 skill 用单一真源：slides 的 layout-tree skill 由 `scripts/render-layout-skills.mjs` 从 `docs/slides-layout-tree-spec.zh-CN.md` 生成，改 spec 后重新生成，**不要手改生成物**
  ```bash
  node scripts/render-layout-skills.mjs && node scripts/render-layout-skills.mjs --check
  ```
- `schemas/input.schema.json` 是提交契约：SYSTEM.md 要求子代理按 `subagent_submit_result` 的输出 Schema 提交
- **语义 schema 禁止手改**：`agents/slides-*/schemas/` 的语义字段由 `scripts/sync-slides-semantic-schemas.ts` 从 `slides-semantic-contract.ts` 生成，`--check` 已进 CI。改语义契约 = 改 gateway 契约文件后跑生成脚本，直接改 json 会被 CI 拦下（2026-11-23 曾发现手改漂移：脚本期望双分支 allOf、手改版单分支，测试固化了手改态——现已把"放宽 content 必填"的正确语义写回脚本）

## 新增 agent 检查单

1. 建目录 + agent.yaml（先定 kind、capabilities、tools 白名单）
2. SYSTEM.md 只写独有规则；公共块从现有 agent 复制并保持逐字一致
3. 需要输入/输出契约就写 schemas/*.schema.json
4. 在 FEATURE-MAP 的对应视图行登记涉及 agent
5. 跑 `node scripts/agent-debug-smoke.mjs` 确认会话链路无回归
