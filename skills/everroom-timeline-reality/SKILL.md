---
name: everroom-timeline-reality
description: 查询 EverRoom 的时间轴与现实感知记录：每日日记（diary）、录音/会议转写（reality）与屏幕记忆（screen-memory）。当用户询问最近做了什么、某天发生了什么或某场线下对话/屏幕活动细节时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: timeline_reality
---

# EverRoom 现实感知与时间轴层

## 1. 适用场景与调用顺序

1. **按时间范围概览（“最近/某天做了什么”）**：
   - 列日记：`everroom_list { kind: "diary_days", start?: "YYYY-MM-DD", end?: "YYYY-MM-DD" }`
   - 精读单日：`everroom_fetch { uri: "everroom://diary/{YYYY-MM-DD}", basedOnVersion? }`
2. **查现场录音 / 会议转写**：
   - 列事件：`everroom_list { kind: "reality_events" }` 或 `everroom_search { query, kinds: ["reality"] }`
   - 精读转写与洞察：`everroom_fetch { uri: "everroom://reality/{eventId}", basedOnVersion? }`
3. **查屏幕活动与 OCR 记忆**：
   - 列区间：`everroom_list { kind: "screen_intervals", start?: ISO8601, end?: ISO8601, bundleId? }`
   - 搜索屏幕文字：`everroom_search { query, kinds: ["screen"] }`
   - 精读区间：`everroom_fetch { uri: "everroom://screen-memory/{intervalId}" }`

## 2. 边界说明

- 日记中的 `sources` 会自动按连接授权的 Room 范围过滤，未授权 Room 的来源引用不会透出。
- 录音转写正文字数较多时会自动截断，引用时请注明事件 ID 与 `version`。
