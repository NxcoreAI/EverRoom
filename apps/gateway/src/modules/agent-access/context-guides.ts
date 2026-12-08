import {
  AGENT_ACCESS_CAPABILITIES,
  type AgentAccessCapability,
  type AgentConnectionView,
  type ResolvedAgentConnection,
} from "./types.js";

/**
 * 单一真源（Single Source of Truth）：1+N Context 聚合层 Skills 与 `everroom_guide` 共用。
 *
 * - 本地支持 Skills 的客户端（Claude Code / Cursor / Codex）：通过 `install.ts` 落盘为多个独立的
 *   `<skillName>/SKILL.md`（按连接 `scopes.capabilities` 动态裁剪安装）。
 * - 无本地文件系统的远程/HTTP MCP 客户端：通过 `everroom_guide(topic)` 按需读取同一份指南正文。
 */

export const CONTEXT_GUIDE_TOPICS = [
  "overview",
  "profile_memory",
  "knowledge_room",
  "cloud_drive",
  "timeline_reality",
  "fa_domain",
  "writeback",
] as const;
export type ContextGuideTopic = (typeof CONTEXT_GUIDE_TOPICS)[number];

export interface ContextSkillSpec {
  readonly topic: ContextGuideTopic;
  readonly skillName: string;
  readonly title: string;
  readonly description: string;
  readonly requiredCapabilities: readonly AgentAccessCapability[] | "always";
  readonly body: (context: { connectionName: string; gatewayUrl: string | null }) => string;
}

export const MANAGED_SKILL_DIRS = [
  "everroom-agent",
  "everroom-context",
  "everroom-profile-memory",
  "everroom-knowledge-room",
  "everroom-cloud-drive",
  "everroom-timeline-reality",
  "everroom-fa-domain",
  "everroom-writeback",
] as const;

const URI_SCHEMA_REFERENCE = `# EverRoom 统一寻址空间（everroom://）与能力对照

## 1. 核心 URI 模式（传给 \`everroom_fetch\`）

| 层 | URI 模式 | 所需能力 | 说明 |
|---|---|---|---|
| 用户画像 | \`everroom://profile/self\` | \`read_profile\` | 聚合 Core Memory、persona/instruction、写作风格与整理偏好 |
| 写作风格 | \`everroom://profile/writing-style\` | \`read_profile\` 或 \`read_rules\` | 风格正文、已确认洞察与开关配置 |
| 整理偏好 | \`everroom://profile/preferences\` | \`read_profile\` 或 \`read_rules\` | 用户整理偏好与规则开关 |
| 核心记忆 | \`everroom://memory/core\` | \`read_memory\` | 长期核心记忆文本与版本 |
| 场景记忆 | \`everroom://memory/scenarios/{path}\` | \`read_memory\` | 场景目录节点内容（path 需 URL 编码保留层级） |
| 原子记忆 | \`everroom://memory/{id}\` | \`search\` | Room 归属记忆快照 |
| 记忆溯源 | \`everroom://memory/atomic/{id}/provenance\` | \`read_memory\` | 原子记忆对应的原会话/文档锚点消息 |
| Room 概览 | \`everroom://rooms/{roomId}\` | \`read_metadata\` | Room 元信息与概览 projection |
| Wiki 页面 | \`everroom://wiki/{roomId}/{pagePath}\` | \`read_knowledge\` | Room 知识库单页 Markdown |
| 实体详情 | \`everroom://entities/{entityId}\` | \`read_knowledge\` | 实体名称、别名、摘要与可信事实 |
| Room 图谱 | \`everroom://graph/rooms/{roomId}\` | \`read_knowledge\` | Room 关系边（仅授权范围）与事实列表 |
| 会话原文 | \`everroom://conversations/{sessionId}\` | \`read_conversations\` | 会话消息分页精读 |
| 文档原文 | \`everroom://documents/{id}\` | \`read_documents\` | 文档 Markdown + 块锚点 |
| 文件库条目 | \`everroom://files/{id}\` | \`read_files\` | 源文件 Markdown 或 base64 内容 |
| 云盘文件 | \`everroom://cloud-drive/{roomId}/{relPath}\` | \`read_cloud_drive\` | Room 挂载云盘目录内的文件解析正文 |
| 日记 | \`everroom://diary/{YYYY-MM-DD}\` | \`read_timeline\` | 指定日期的结构化日记与来源归因 |
| 现实感知 | \`everroom://reality/{eventId}\` | \`read_timeline\` | 音频转写事件原文、摘要与洞察 |
| 屏幕记忆 | \`everroom://screen-memory/{intervalId}\` | \`read_timeline\` | 屏幕活动区间文本、摘要与关键帧数 |
| FA 指南/字段 | \`everroom://fa/{guide,schema}/{key}\` | \`read_fa_data\` / \`write_fa_data\` | FA 业务域操作指南与字段说明 |

人类可打开位置（Deep Link）：\`everroom://open/{kind}/{id}\`。

## 2. 工具速查（按连接 capabilities 动态暴露）

- \`everroom_get_status\` — 连接信息、各 Context 层可用性与已启用的 guide topic（常驻）
- \`everroom_guide\` { topic? } — 按需读取本连接已授权各层的方法指南（常驻）
- \`everroom_list\` { kind, roomId?, path?, pathPrefix?, memoryType?, start?, end?, bundleId?, maxDepth?, limit?, offset? } — 统一列目录（rooms / scenarios / atomic_memories / wiki_pages / cloud_dir / cloud_images / diary_days / reality_events / screen_intervals）
- \`everroom_list_rooms\` { } — 授权范围内的 Room 清单 [read_metadata]
- \`everroom_search\` { query, kinds?: room|conversation|document|file|artifact|memory|wiki|entity|diary|reality|screen, limit?, offset? } [search]
- \`everroom_fetch\` { uri, basedOnVersion?, offset?, limit?, variant? } — 按 \`everroom://\` URI 精读
- \`everroom_get_profile\` { aspects?: core|persona|instructions|writing_style|preferences } [read_profile]
- \`everroom_query_graph\` { roomId, includeFacts?, includeWikiGraph?, limit? } [read_knowledge]
- \`everroom_read_file\` { fileId, variant?: markdown|content } [read_files]
- \`everroom_get_rules\` { } — 写作风格与整理偏好底料 [read_rules]
- \`everroom_cloud_write\` { roomId, fileName, text } [write_cloud_drive]
- \`everroom_cloud_to_material\` { roomId, fileName } [write_cloud_drive]
- \`everroom_fa_call\` { listTools?, tool?, args?, roomId? } [read_fa_data|write_fa_data]
- \`everroom_register_file\` { filename, contentBase64, roomId? } [register_files]
- \`everroom_submit\` { submissionId, items[] } — 幂等回写 [write_session|write_candidates]
- \`everroom_submit_status\` { submissionId } — 查询提交结果（常驻）
`;

export const CONTEXT_SKILL_SPECS: readonly ContextSkillSpec[] = [
  {
    topic: "overview",
    skillName: "everroom-context",
    title: "EverRoom Context 总入口与路由指南",
    description:
      "将 EverRoom 作为个人 Context 聚合层的总入口：按意图路由到用户画像、记忆层、知识管理/Room、文档文件、云盘或受控回写。当任务需要访问 EverRoom 中的个人积累、核查出处、复用上下文或保存结果时使用。",
    requiredCapabilities: "always",
    body: ({ connectionName, gatewayUrl }) => `# EverRoom Context 聚合层（总入口）

你已接入 EverRoom（连接名「${connectionName}」）${gatewayUrl ? `，MCP 服务器地址 \`${gatewayUrl}\`` : ""}。

## 1. 路由决策树（先选层，再调工具）

1. **确认权限与服务状态**：首次接入或遇到失败时，先调用 \`everroom_get_status\` 查看已授予的 \`capabilities\`、授权 Room 数以及各层可用性。
2. **了解用户是谁 / 写作风格 / 个人偏好** → 优先使用 \`everroom_get_profile\`（并结合 \`everroom-profile-memory\` 指南 / \`everroom_guide { topic: "profile_memory" }\`）。
3. **回忆过去讨论、核心记忆或场景记忆** → \`everroom_list(kind="scenarios"|"atomic_memories")\`、\`everroom_search(kinds=["memory","conversation"])\`、\`everroom_fetch("everroom://memory/...")\`。
4. **查项目/主题/机构资料、Wiki 与关系图谱** → \`everroom_list(kind="rooms")\` → \`everroom_fetch("everroom://rooms/{id}")\` → \`everroom_list(kind="wiki_pages")\` / \`everroom_query_graph\` / \`everroom_search\`（详见 \`everroom-knowledge-room\` / \`everroom_guide { topic: "knowledge_room" }\`）。
5. **读写项目挂载云盘（坚果云/AList）文件或配图** → \`everroom_list(kind="cloud_dir"|"cloud_images", roomId)\` → \`everroom_fetch("everroom://cloud-drive/{roomId}/{relPath}")\`（详见 \`everroom-cloud-drive\` / \`everroom_guide { topic: "cloud_drive" }\`）。
6. **查近期日程回顾、录音转写或屏幕活动记录** → \`everroom_list(kind="diary_days"|"reality_events"|"screen_intervals")\` / \`everroom_search(kinds=["diary","reality","screen"])\` → \`everroom_fetch\`（详见 \`everroom-timeline-reality\` / \`everroom_guide { topic: "timeline_reality" }\`）。
7. **读写 FA 结构化业务数据（项目/工作项/机构/投资人/待办/日程）** → \`everroom_fa_call({ listTools: true })\` → 读 \`everroom://fa/guide/*\` 与 \`everroom://fa/schema/*\` → \`everroom_fa_call\`（详见 \`everroom-fa-domain\` / \`everroom_guide { topic: "fa_domain" }\`）。
8. **保存成果、会话增量或提交记忆/画像候选** → \`everroom_submit\` / \`everroom_register_file\`（详见 \`everroom-writeback\` / \`everroom_guide { topic: "writeback" }\`）。

## 2. 统一状态语义（\`structuredContent.status\`）

- \`ok\`：正常返回结果。
- \`empty\`：授权范围内无命中（换关键词、放宽 \`kinds\` 或向用户补问）。
- \`no_permission\`：超出本连接的 Room 或能力范围（附 \`requiredCapability\`）。
- \`source_lost\`：来源已删除或不存在（改用其他来源）。
- \`parse_failed\`：内容解析失败或上游暂不可用（查看 \`message\` 与 \`everroom_get_status\`，勿盲目原样重试）。
- \`stale\`：你传入的 \`basedOnVersion\` 已过期，\`data\` 已返回最新版，请更新本地引用。
- \`duplicate\`：同一 \`submissionId\` 重放提交，已返回原始结果。
- \`pending_review\`：候选已进入待确认队列，等待用户审核。

## 3. 核心约束

- 引用 EverRoom 内容时必须给出对象 URI / ID 与 \`version\`，方便用户回溯原文。
- 未经授权的能力不要猜测或绕过，遇到 \`no_permission\` 如实告知用户所需能力。
- 完整 URI 模式与工具参数速查见 \`references/uri-schema.md\`（或调用 \`everroom_guide\`）。

## 4. 无 MCP 配置时的 CLI 兜底脚本

如果宿主工具尚未配置 EverRoom MCP 服务器，可直接通过本技能内置的零依赖脚本 \`scripts/everroom-call.mjs\`（需设置环境变量 \`EVERROOM_URL\` 与 \`EVERROOM_TOKEN\`）调用：
- \`node scripts/everroom-call.mjs tools\` / \`resources\` / \`read <uri>\` / \`call <toolName> '<jsonArgs>'\``,
  },
  {
    topic: "profile_memory",
    skillName: "everroom-profile-memory",
    title: "用户画像与记忆层指南",
    description:
      "读取 EverRoom 的用户画像（Core Memory、persona/instruction 记忆、写作风格正文与已确认洞察、整理偏好）以及分层记忆与消息溯源。在需要贴合用户风格写作、对齐个人偏好或追溯过往记忆依据时使用。",
    requiredCapabilities: ["read_profile", "read_memory", "read_rules"],
    body: () => `# EverRoom 用户画像与记忆层

## 1. 先读画像，再动笔

- **聚合画像（首选）**：调用 \`everroom_get_profile\`（默认返回 \`core\`、\`persona\`、\`instructions\`、\`writing_style\`、\`preferences\` 五个维度；也可按 \`aspects\` 精选）。
- **单维度 URI 精读**：
  - \`everroom://profile/self\`（完整画像聚合）
  - \`everroom://profile/writing-style\`（写作风格正文与已确认洞察）
  - \`everroom://profile/preferences\`（整理偏好与学习开关）
  - \`everroom://memory/core\`（长期核心记忆）

## 2. 分层记忆检索与溯源

1. **列场景目录**：\`everroom_list { kind: "scenarios", pathPrefix? }\` 查看记忆场景树，再用 \`everroom_fetch { uri: "everroom://memory/scenarios/{encodedPath}" }\` 读场景详情。
2. **列原子记忆**：\`everroom_list { kind: "atomic_memories", roomId?, memoryType?: "episodic"|"persona"|"instruction", limit?, offset? }\`。
3. **语义/关键词搜索**：\`everroom_search { query, kinds: ["memory", "conversation"] }\`。
4. **出处溯源**：拿到原子记忆 ID 后，用 \`everroom_fetch { uri: "everroom://memory/atomic/{id}/provenance" }\` 追查它来自哪段会话或文档锚点。

## 3. 边界与降级

- 若 \`everroom_get_profile\` 的 \`degraded\` 字段包含 \`memory\`，说明本机 MemoryCore 服务暂未开启或不可达；此时仍可正常使用写作风格与整理偏好，请向用户如实说明记忆服务状态，不要编造过往记忆。
- 若通过 \`everroom_submit\` 提交了 \`memory\` / \`profile\` / \`preference\` 候选，它们只进入待确认队列（\`pending_review\`），**绝不要对用户声称"我已经记住了"**。`,
  },
  {
    topic: "knowledge_room",
    skillName: "everroom-knowledge-room",
    title: "知识管理层与 Context Room 指南",
    description:
      "在授权 Context Room 内发现、收敛并精读知识库：Room 概览、Wiki 页面与内链、实体详情、Room 关系图谱、可信事实（room_entity_facts）以及绑定文档和源文件。",
    requiredCapabilities: ["read_knowledge", "read_documents", "read_files", "read_metadata"],
    body: () => `# EverRoom 知识管理层（Room / Wiki / 图谱 / 文档）

## 1. Room 作用域收敛顺序（勿直接全库盲扫）

1. **发现范围**：调用 \`everroom_list { kind: "rooms" }\`（或 \`everroom_list_rooms\`）拿到 \`roomId\`、标题和 \`revision\`。
2. **读 Room 概览**：\`everroom_fetch { uri: "everroom://rooms/{roomId}" }\` 获取当前 Room 的结构化概览（goal/status/people/decisions 等）。
3. **看知识结构与关系**：
   - 列 Wiki 页面：\`everroom_list { kind: "wiki_pages", roomId }\` → 用 \`everroom_fetch { uri: "everroom://wiki/{roomId}/{encodedPagePath}" }\` 读单页 Markdown。
   - 查图谱与可信事实：\`everroom_query_graph { roomId, includeFacts: true, includeWikiGraph: true }\`（或 \`everroom_fetch { uri: "everroom://graph/rooms/{roomId}" }\`）。图谱已自动过滤未授权的对端 Room，事实列表已自动剔除生成产物文件，避免自我背书污染。
4. **精确检索与原文精读**：
   - \`everroom_search { query, kinds: ["wiki", "entity", "document", "file", "conversation"] }\`
   - 命中后按 URI 用 \`everroom_fetch\` 精读原文，或用 \`everroom_read_file { fileId, variant }\` 读文件原文/base64。

## 2. 版本新鲜度校验

- 再次读取已知版本对象时传入 \`basedOnVersion\`；若返回 \`status: "stale"\`，\`data\` 中已是最新内容，请同步更新你的引用版本号。
- 事实（\`facts\`）带有 \`grade\`（\`fact | analysis | forecast | opinion | unknown\`）与 \`numeric\` 元数据，引用数据时注意区分已核验事实与主观判断。`,
  },
  {
    topic: "cloud_drive",
    skillName: "everroom-cloud-drive",
    title: "云盘层（AList / 坚果云）读写指南",
    description:
      "按 Room 挂载目录读写 EverRoom 云盘（AList/坚果云）中的文件、扫描配图目录并将图片登记为可引用素材。需要读取项目云盘资料、写入云盘文件或查找云盘配图时使用。",
    requiredCapabilities: ["read_cloud_drive", "write_cloud_drive"],
    body: () => `# EverRoom 云盘层（AList / 坚果云）

## 1. 核心规则

- **以 Room 挂载目录为界**：云盘操作必须围绕已挂载云盘目录的 \`roomId\` 进行；若返回 \`empty\` 提示未挂载目录，请让用户在应用内为该项目挂载目录，不要猜测绝对路径。
- **相对路径格式**：除全库级列根目录外，云盘相对路径均以 Room 挂载目录为根，用 \`/\` 分层（例如 \`4. 融资材料收集/六、财务数据/财务三表.xlsx\`），不要以 \`/\` 开头，禁止包含 \`..\`。

## 2. 推荐调用顺序

1. **列目录**：\`everroom_list { kind: "cloud_dir", roomId, path? }\` 先看目录结构与真实文件名。
2. **读文件正文**：\`everroom_fetch { uri: "everroom://cloud-drive/{roomId}/{encodedRelPath}" }\`（支持 PDF、Word、Excel、PPT 与纯文本自动解析）。
3. **找配图并转素材**：
   - 先调 \`everroom_list { kind: "cloud_images", roomId, maxDepth? }\` 按目录分组列出图片。
   - **按上级目录名判断图片用途**（云盘图片文件名常为 \`1.jpg\` 等无意义数字，应以所在目录名如「产品图」「市场测算」为准）。
   - 选中后调用 \`everroom_cloud_to_material { roomId, fileName }\` 换回 \`everroom-material://\` 引用。
4. **写文件**：先 \`everroom_list\` 确认不会误覆盖已有文件，再调用 \`everroom_cloud_write { roomId, fileName, text }\`；需要覆盖时先向用户说明。

## 3. 异常与退避

- **错表提示**：若读取财务报表时正文头部出现 \`【数据源异常提示】\`（文件名与内部实际表头不一致），**不要重复重读同一文件**，直接依据现有数据推导并在缺口清单标注。
- **云端限流**：遇到限流错误（\`rate_limited\`）时等 1–2 分钟或缩小目录深度再试，禁止短时间连续重试。`,
  },
  {
    topic: "timeline_reality",
    skillName: "everroom-timeline-reality",
    title: "现实感知与时间轴层指南",
    description:
      "查询 EverRoom 的时间轴与现实感知记录：每日日记（diary）、录音/会议转写（reality）与屏幕记忆（screen-memory）。当用户询问最近做了什么、某天发生了什么或某场线下对话/屏幕活动细节时使用。",
    requiredCapabilities: ["read_timeline"],
    body: () => `# EverRoom 现实感知与时间轴层

## 1. 适用场景与调用顺序

1. **按时间范围概览（“最近/某天做了什么”）**：
   - 列日记：\`everroom_list { kind: "diary_days", start?: "YYYY-MM-DD", end?: "YYYY-MM-DD" }\`
   - 精读单日：\`everroom_fetch { uri: "everroom://diary/{YYYY-MM-DD}", basedOnVersion? }\`
2. **查现场录音 / 会议转写**：
   - 列事件：\`everroom_list { kind: "reality_events" }\` 或 \`everroom_search { query, kinds: ["reality"] }\`
   - 精读转写与洞察：\`everroom_fetch { uri: "everroom://reality/{eventId}", basedOnVersion? }\`
3. **查屏幕活动与 OCR 记忆**：
   - 列区间：\`everroom_list { kind: "screen_intervals", start?: ISO8601, end?: ISO8601, bundleId? }\`
   - 搜索屏幕文字：\`everroom_search { query, kinds: ["screen"] }\`
   - 精读区间：\`everroom_fetch { uri: "everroom://screen-memory/{intervalId}" }\`

## 2. 边界说明

- 日记中的 \`sources\` 会自动按连接授权的 Room 范围过滤，未授权 Room 的来源引用不会透出。
- 录音转写正文字数较多时会自动截断，引用时请注明事件 ID 与 \`version\`。`,
  },
  {
    topic: "fa_domain",
    skillName: "everroom-fa-domain",
    title: "FA 结构化业务域指南",
    description:
      "通过渐进式代理访问 EverRoom FA 业务数据底座（项目、工作项、对接记录、立项评估、交割、待办、会议、机构、投资人等）。在需要读写 FA 结构化台账或查询项目进度时使用。",
    requiredCapabilities: ["read_fa_data", "write_fa_data"],
    body: () => `# EverRoom FA 业务域（渐进式调用）

## 1. 四层渐进加载规范（勿盲猜字段）

1. **发现可用工具**：先调 \`everroom_fa_call { listTools: true }\` 获取本连接权限内可见的 FA 工具清单、服务说明与可用指南 URI。
2. **按需读指南与字段说明**：
   - 读操作指南：\`everroom_fetch { uri: "everroom://fa/guide/{topic}" }\`（如 \`everroom://fa/guide/catalog\`）
   - 写之前必查字段：\`everroom_fetch { uri: "everroom://fa/schema/{resource}" }\`（如 \`everroom://fa/schema/projects\`）
3. **执行调用**：\`everroom_fa_call { tool: "<工具名>", args: { ... }, roomId?: "<RoomID>" }\`。

## 2. 权限与作用域约束

- 仅授予 \`read_fa_data\` 时，写工具与 \`generalOnly\` 工具不可调用；尝试写入会返回 \`no_permission\`。
- 当连接限定了部分 Room（非 \`roomIds="all"\`）时，调用自动锁定在目标 \`roomId\`（多 Room 授权需显式传 \`roomId\`），且仅限首页的全局工具不可用。`,
  },
  {
    topic: "writeback",
    skillName: "everroom-writeback",
    title: "受控回写与产物登记指南",
    description:
      "将外部 Agent 的会话增量、结论文本、产物文件、出处引用或记忆/Wiki/偏好/画像候选安全回写到 EverRoom。需要持久化产出、记录引用或提交待审核候选时使用。",
    requiredCapabilities: ["write_session", "write_candidates", "register_files"],
    body: () => `# EverRoom 受控回写与治理边界

## 1. 幂等提交规范（\`everroom_submit\`）

- 每次提交前由你生成稳定的 \`submissionId\`（仅含 \`A-Za-z0-9._:-\`，例如 \`task-20261207-1\`）。
- **重试必须复用同一个 \`submissionId\`**：服务端按 \`(connectionId, submissionId)\` 幂等去重，重放会返回 \`status: "duplicate"\` 及原始结果，绝不会重复入库。
- 提交后可用 \`everroom_submit_status { submissionId }\` 核查落库状态。

## 2. 五类提交载荷（\`items[]\`）

| kind | 作用 | 处理结果 |
|---|---|---|
| \`session_increment\` | 外部会话增量（\`platform\`, \`threadId\`, \`messages[]\`） | 幂等记录（\`recorded\`） |
| \`result_text\` | Markdown 结论正文（\`title\`, \`content\`, \`roomId?\`） | 作为 \`agent-generated\` 产物入库（\`saved\`） |
| \`artifact_file\` | 二进制/文本产物附件（\`filename\`, \`contentBase64\`, \`roomId?\`） | 校验白名单与 sha256 后入库（\`saved\`） |
| \`citation\` | 出处引用链（\`targetUri\`, \`quote?\`, \`note?\`） | 记录引用证据（\`recorded\`） |
| \`candidate\` | \`memory\` / \`wiki\` / \`preference\` / \`profile\` 候选 | 进入待确认队列（\`pending_review\`） |

## 3. 文件登记与防回流守卫

- 大文件或单独交付物也可直接调用 \`everroom_register_file { filename, contentBase64, roomId? }\`（上限 20MB）。
- 所有通过外部 Agent 写入的产物均标记为 \`sourceKind="agent-generated"\`：它们在 Room 文件列表可见，但不会自动进入 \`room_entity_facts\` 抽取链，防止生成内容反向污染事实库。
- \`candidate\` 在用户确认前始终处于 \`pending_review\`，禁止声称已写入长期记忆或已修改用户画像。`,
  },
];

export function isSkillEnabledForCapabilities(
  spec: ContextSkillSpec,
  capabilities: readonly AgentAccessCapability[],
): boolean {
  if (spec.requiredCapabilities === "always") return true;
  return spec.requiredCapabilities.some((cap) => capabilities.includes(cap));
}

export function enabledGuideTopics(capabilities: readonly AgentAccessCapability[]): ContextGuideTopic[] {
  return CONTEXT_SKILL_SPECS
    .filter((spec) => isSkillEnabledForCapabilities(spec, capabilities))
    .map((spec) => spec.topic);
}

function renderSkillMarkdown(
  spec: ContextSkillSpec,
  connection: Pick<AgentConnectionView, "name">,
  gatewayUrl: string,
): string {
  return `---
name: ${spec.skillName}
description: ${spec.description}
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: ${connection.name}
  gateway: ${gatewayUrl}
  topic: ${spec.topic}
---

${spec.body({ connectionName: connection.name, gatewayUrl })}
`;
}

/**
 * 为连接生成按 `scopes.capabilities` 裁剪后的 1+N Skills 文件集合。
 * 路径均相对于目标客户端的 skills 根目录（如 `~/.claude/skills/`）。
 */
export function buildContextSkillFiles(
  connection: Pick<AgentConnectionView, "name" | "scopes">,
  gatewayUrl: string,
): { skillDirs: string[]; skillFiles: Array<{ path: string; content: string }> } {
  const enabled = CONTEXT_SKILL_SPECS.filter((spec) =>
    isSkillEnabledForCapabilities(spec, connection.scopes.capabilities),
  );
  const skillDirs = enabled.map((spec) => spec.skillName);
  const skillFiles: Array<{ path: string; content: string }> = [];
  for (const spec of enabled) {
    skillFiles.push({
      path: `${spec.skillName}/SKILL.md`,
      content: renderSkillMarkdown(spec, connection, gatewayUrl),
    });
    if (spec.topic === "overview") {
      skillFiles.push({
        path: `${spec.skillName}/references/uri-schema.md`,
        content: URI_SCHEMA_REFERENCE,
      });
    }
  }
  return { skillDirs, skillFiles };
}

export type GuideLookupResult =
  | {
      status: "ok";
      data: {
        topic: ContextGuideTopic;
        skillName: string;
        title: string;
        content: string;
        uriSchemaReference?: string;
        availableTopics: Array<{ topic: ContextGuideTopic; skillName: string; title: string; description: string }>;
      };
    }
  | {
      status: "no_permission";
      requiredCapability: AgentAccessCapability;
      message: string;
    };

export function getGuideForConnection(
  connection: ResolvedAgentConnection,
  requestedTopic?: ContextGuideTopic,
): GuideLookupResult {
  const topic = requestedTopic ?? "overview";
  const spec = CONTEXT_SKILL_SPECS.find((item) => item.topic === topic) ?? CONTEXT_SKILL_SPECS[0]!;
  if (!isSkillEnabledForCapabilities(spec, connection.scopes.capabilities)) {
    const requiredCapability = spec.requiredCapabilities === "always"
      ? "read_metadata"
      : spec.requiredCapabilities[0]!;
    return {
      status: "no_permission",
      requiredCapability,
      message: `本次连接未授予访问 ${spec.title} 所需的 ${requiredCapability} 能力`,
    };
  }
  const availableTopics = CONTEXT_SKILL_SPECS
    .filter((item) => isSkillEnabledForCapabilities(item, connection.scopes.capabilities))
    .map((item) => ({
      topic: item.topic,
      skillName: item.skillName,
      title: item.title,
      description: item.description,
    }));
  return {
    status: "ok",
    data: {
      topic: spec.topic,
      skillName: spec.skillName,
      title: spec.title,
      content: spec.body({ connectionName: connection.name, gatewayUrl: null }),
      ...(spec.topic === "overview" ? { uriSchemaReference: URI_SCHEMA_REFERENCE } : {}),
      availableTopics,
    },
  };
}

/** 供 MCP `resources/list` 与 `resources/read` 暴露的 `skill://everroom/*` 资源清单。 */
export function listSkillResourcesForConnection(
  connection: ResolvedAgentConnection,
): Array<{ uri: string; name: string; description: string; text: string }> {
  const resources: Array<{ uri: string; name: string; description: string; text: string }> = [];
  for (const spec of CONTEXT_SKILL_SPECS) {
    if (!isSkillEnabledForCapabilities(spec, connection.scopes.capabilities)) continue;
    resources.push({
      uri: `skill://everroom/${spec.skillName}`,
      name: spec.title,
      description: spec.description,
      text: spec.body({ connectionName: connection.name, gatewayUrl: null }),
    });
    if (spec.topic === "overview") {
      resources.push({
        uri: "skill://everroom/uri-schema",
        name: "EverRoom 统一 URI 与工具速查",
        description: "everroom:// 寻址模式、所需能力与全量工具参数速查",
        text: URI_SCHEMA_REFERENCE,
      });
    }
  }
  return resources;
}

function buildEverroomCallScript(defaultUrl: string): string {
  return `#!/usr/bin/env node
/**
 * 零依赖 EverRoom MCP JSON-RPC 客户端脚本（Node.js >= 20）。
 * 用法：
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs tools
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs call everroom_get_profile '{}'
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs resources
 *   EVERROOM_TOKEN=evr_xxx node everroom-call.mjs read everroom://diary/2026-12-07
 */

const url = process.env.EVERROOM_URL || ${JSON.stringify(defaultUrl)};
const token = process.env.EVERROOM_TOKEN || "";

if (!token) {
  console.error("Error: EVERROOM_TOKEN environment variable is required.");
  console.error("Example: EVERROOM_TOKEN=evr_... EVERROOM_URL=" + url + " node everroom-call.mjs tools");
  process.exit(2);
}

const [, , cmd, arg1, arg2] = process.argv;

function buildRequest() {
  if (cmd === "tools") {
    return { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
  }
  if (cmd === "resources") {
    return { jsonrpc: "2.0", id: 1, method: "resources/list", params: {} };
  }
  if (cmd === "read") {
    if (!arg1) {
      console.error("Usage: everroom-call.mjs read <uri>");
      process.exit(2);
    }
    return { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: arg1 } };
  }
  if (cmd === "call") {
    if (!arg1) {
      console.error("Usage: everroom-call.mjs call <toolName> [jsonArgs]");
      process.exit(2);
    }
    let parsedArgs = {};
    if (arg2) {
      try {
        parsedArgs = JSON.parse(arg2);
      } catch (err) {
        console.error("Invalid JSON args:", err instanceof Error ? err.message : String(err));
        process.exit(2);
      }
    }
    return {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: arg1, arguments: parsedArgs },
    };
  }
  console.error("Unknown command. Use: tools | call <toolName> [jsonArgs] | resources | read <uri>");
  process.exit(2);
}

const body = buildRequest();
const response = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Authorization: \`Bearer \${token}\`,
  },
  body: JSON.stringify(body),
});

const raw = await response.text();
if (!response.ok) {
  console.error(\`HTTP \${response.status}: \${raw}\`);
  process.exit(1);
}

let payload;
try {
  payload = JSON.parse(raw);
} catch {
  console.log(raw);
  process.exit(0);
}

const message = Array.isArray(payload) ? payload[0] : payload;
if (message && message.error) {
  console.error(JSON.stringify(message.error, null, 2));
  process.exit(1);
}
const result = message && typeof message === "object" && "result" in message ? message.result : message;
if (result && typeof result === "object" && "structuredContent" in result && result.structuredContent !== undefined) {
  console.log(JSON.stringify(result.structuredContent, null, 2));
  if (result.isError) process.exit(1);
} else {
  console.log(JSON.stringify(result, null, 2));
}
`;
}

function buildPortableReadme(gatewayUrl: string, skillDirs: readonly string[]): string {
  return `# EverRoom Context Skills 便携包

本目录（或压缩包）包含 EverRoom 全部 Context 聚合层的标准 Skills（${skillDirs.length} 个）、MCP 配置模板与零依赖 CLI 调用脚本，可用于 Claude Code、Cursor、Codex、OpenClaw 等外部 Agent。

## 目录结构

${skillDirs.map((dir) => `- \`${dir}/SKILL.md\``).join("\n")}
- \`everroom-context/references/uri-schema.md\` — 全量 \`everroom://\` URI 寻址与工具参数速查
- \`everroom-context/scripts/everroom-call.mjs\` — 无 MCP 时的兜底 CLI 调用脚本
- \`mcp.example.json\` — MCP 客户端配置示例
- \`README.md\` — 本说明

## 快速接入（3 步）

1. **安装 Skills**：将 \`everroom-*\` 子目录复制（或软链）到外部 Agent 的技能目录：
   - Claude Code：\`~/.claude/skills/\`
   - Cursor：\`~/.cursor/skills/\`
   - Codex：\`~/.codex/skills/\`
   - 通用 Agent 目录：\`~/.agents/skills/\`
2. **获取连接 Token**：在 EverRoom「设置 → 外部 Agent 技能包」或「Agent 连接」页创建一个连接并复制 \`evr_...\` token（建议在「Agent 连接」页设置固定端口，如 \`8790\`）。
3. **连接网关（二选一）**：
   - **方式 A（推荐，MCP 客户端）**：参考 \`mcp.example.json\` 将 \`url\`（\`${gatewayUrl}\`）和 \`Bearer <YOUR_EVR_TOKEN>\` 填入客户端配置。
   - **方式 B（无需 MCP 配置，纯 CLI）**：设置环境变量后直接用内置脚本：
     \`\`\`bash
     export EVERROOM_URL="${gatewayUrl}"
     export EVERROOM_TOKEN="evr_你的token"
     node ~/.claude/skills/everroom-context/scripts/everroom-call.mjs tools
     \`\`\`
`;
}

export interface PortableSkillsBundle {
  archiveName: string;
  gatewayUrl: string;
  skillDirs: string[];
  files: Array<{ path: string; content: string }>;
}

/** 生成全量便携 Skills 包（供桌面端打 zip 与仓内 `skills/` 目录同步脚本共用）。 */
export function buildPortableSkillsBundle(gatewayUrl: string): PortableSkillsBundle {
  const { skillDirs, skillFiles } = buildContextSkillFiles(
    {
      name: "EverRoom Local Context",
      scopes: {
        roomIds: "all",
        capabilities: [...AGENT_ACCESS_CAPABILITIES],
        writebackRoomId: null,
      },
    },
    gatewayUrl,
  );
  const mcpExample = JSON.stringify(
    {
      mcpServers: {
        everroom: {
          type: "http",
          url: gatewayUrl,
          headers: {
            Authorization: "Bearer <YOUR_EVR_TOKEN>",
          },
        },
      },
    },
    null,
    2,
  );
  return {
    archiveName: "everroom-context-skills.zip",
    gatewayUrl,
    skillDirs,
    files: [
      ...skillFiles,
      { path: "everroom-context/scripts/everroom-call.mjs", content: buildEverroomCallScript(gatewayUrl) },
      { path: "mcp.example.json", content: `${mcpExample}\n` },
      { path: "README.md", content: buildPortableReadme(gatewayUrl, skillDirs) },
    ],
  };
}
