# EverRoom 统一寻址空间（everroom://）与能力对照

## 1. 核心 URI 模式（传给 `everroom_fetch`）

| 层 | URI 模式 | 所需能力 | 说明 |
|---|---|---|---|
| 用户画像 | `everroom://profile/self` | `read_profile` | 聚合 Core Memory、persona/instruction、写作风格与整理偏好 |
| 写作风格 | `everroom://profile/writing-style` | `read_profile` 或 `read_rules` | 风格正文、已确认洞察与开关配置 |
| 整理偏好 | `everroom://profile/preferences` | `read_profile` 或 `read_rules` | 用户整理偏好与规则开关 |
| 核心记忆 | `everroom://memory/core` | `read_memory` | 长期核心记忆文本与版本 |
| 场景记忆 | `everroom://memory/scenarios/{path}` | `read_memory` | 场景目录节点内容（path 需 URL 编码保留层级） |
| 原子记忆 | `everroom://memory/{id}` | `search` | Room 归属记忆快照 |
| 记忆溯源 | `everroom://memory/atomic/{id}/provenance` | `read_memory` | 原子记忆对应的原会话/文档锚点消息 |
| Room 概览 | `everroom://rooms/{roomId}` | `read_metadata` | Room 元信息与概览 projection |
| Wiki 页面 | `everroom://wiki/{roomId}/{pagePath}` | `read_knowledge` | Room 知识库单页 Markdown |
| 实体详情 | `everroom://entities/{entityId}` | `read_knowledge` | 实体名称、别名、摘要与可信事实 |
| Room 图谱 | `everroom://graph/rooms/{roomId}` | `read_knowledge` | Room 关系边（仅授权范围）与事实列表 |
| 会话原文 | `everroom://conversations/{sessionId}` | `read_conversations` | 会话消息分页精读 |
| 文档原文 | `everroom://documents/{id}` | `read_documents` | 文档 Markdown + 块锚点 |
| 文件库条目 | `everroom://files/{id}` | `read_files` | 源文件 Markdown 或 base64 内容 |
| 云盘文件 | `everroom://cloud-drive/{roomId}/{relPath}` | `read_cloud_drive` | Room 挂载云盘目录内的文件解析正文 |
| 日记 | `everroom://diary/{YYYY-MM-DD}` | `read_timeline` | 指定日期的结构化日记与来源归因 |
| 现实感知 | `everroom://reality/{eventId}` | `read_timeline` | 音频转写事件原文、摘要与洞察 |
| 屏幕记忆 | `everroom://screen-memory/{intervalId}` | `read_timeline` | 屏幕活动区间文本、摘要与关键帧数 |
| FA 指南/字段 | `everroom://fa/{guide,schema}/{key}` | `read_fa_data` / `write_fa_data` | FA 业务域操作指南与字段说明 |

人类可打开位置（Deep Link）：`everroom://open/{kind}/{id}`。

## 2. 工具速查（按连接 capabilities 动态暴露）

- `everroom_get_status` — 连接信息、各 Context 层可用性与已启用的 guide topic（常驻）
- `everroom_guide` { topic? } — 按需读取本连接已授权各层的方法指南（常驻）
- `everroom_list` { kind, roomId?, path?, pathPrefix?, memoryType?, start?, end?, bundleId?, maxDepth?, limit?, offset? } — 统一列目录（rooms / scenarios / atomic_memories / wiki_pages / cloud_dir / cloud_images / diary_days / reality_events / screen_intervals）
- `everroom_list_rooms` { } — 授权范围内的 Room 清单 [read_metadata]
- `everroom_search` { query, kinds?: room|conversation|document|file|artifact|memory|wiki|entity|diary|reality|screen, limit?, offset? } [search]
- `everroom_fetch` { uri, basedOnVersion?, offset?, limit?, variant? } — 按 `everroom://` URI 精读
- `everroom_get_profile` { aspects?: core|persona|instructions|writing_style|preferences } [read_profile]
- `everroom_query_graph` { roomId, includeFacts?, includeWikiGraph?, limit? } [read_knowledge]
- `everroom_read_file` { fileId, variant?: markdown|content } [read_files]
- `everroom_get_rules` { } — 写作风格与整理偏好底料 [read_rules]
- `everroom_cloud_write` { roomId, fileName, text } [write_cloud_drive]
- `everroom_cloud_to_material` { roomId, fileName } [write_cloud_drive]
- `everroom_fa_call` { listTools?, tool?, args?, roomId? } [read_fa_data|write_fa_data]
- `everroom_register_file` { filename, contentBase64, roomId? } [register_files]
- `everroom_submit` { submissionId, items[] } — 幂等回写 [write_session|write_candidates]
- `everroom_submit_status` { submissionId } — 查询提交结果（常驻）
