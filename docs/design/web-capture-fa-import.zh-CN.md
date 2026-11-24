# 企名片档案导入：浏览器扩展抓取 → FA 档案

> 状态：待审批（2026-11-24）。任务级别：大（跨 desktop、gateway、browser-extension，含一条迁移）。
> 审批通过后按第 12 节分阶段实施，每个阶段单独提交、单独验证。

## 1. 目标与范围

把企名片 Pro 网页上的机构档案批量导入 EverRoom，为机构匹配和会前简报提供数据。

已确认的范围：

1. 运行位置：EverRoom 浏览器扩展。用户在自己的浏览器里登录企名片。
2. 第一版范围：按用户设好的筛选条件，自动翻页抓完整个机构列表，再逐家抓详情。
3. 落地位置：基金进基金表，投资事件进投资表，状态为待确认。本地没有的机构自动建 Room，类型为机构。

不在本次范围：

1. 调用或解密企名片接口。
2. 处理验证码，伪装浏览器身份。
3. 建人物 Room，写任职表。
4. 修改机构匹配规则。

## 2. 需要你决定的事项

1. **基金状态怎么填。** 机构匹配规定：机构有基金但没有一条状态为"活跃"的基金，这家机构直接出局。导入的基金如果状态是"未知"，这家机构反而会被排除。
   - 页面显示基金状态（如"运作中"）：按页面文字填写。
   - 页面不显示基金状态：需要你选一条路。基金只存档、不进表；或者调整匹配规则，让"未知"不算出局。
   - 这一条等阶段 0 的页面样本来定。
2. **团队数据第一版只存档。** 整个列表会有上千个团队成员。批量建人物 Room 和任职关系会淹没关系待确认队列，所以团队只写进存档文件。
3. **默认上限。** 单任务最多 2000 家机构、200 页列表、运行 8 小时。
4. **重名处理。** 名称完全相同的机构复用已有 Room。名称相近的机构照样新建，由系统现有的重复检测事后标记。

## 3. 调研结论

企名片：

1. 网页是单页应用。页面可以按地址直达，例如 `/agencylist`（机构列表）、`/detailorg`（机构详情）。
2. 页面数据来自 `proapi.qimingpian.cn`。响应内容是加密的，页面脚本解密后才显示。
3. 登录带极验验证码。登录失效时跳转 `/login`，无权限时跳转 `/notavailable`。
4. 页面内有官方导出入口。账号是否有导出额度未知。

EverRoom：

1. 浏览器扩展（`apps/browser-extension`）和桌面端的本地桥接（`BrowserExtensionService`，`127.0.0.1:47831`）已有配对、令牌校验、来源校验。
2. FA 三张表已有来源字段（`sourceKind`、`sourceId`）和确认字段（`confirmedBy`、`confirmedAt`）。
3. `upsertFund` 遇到同名基金会整体覆盖旧行。`upsertInvestment` 在缺轮次或日期时不做去重。
4. 标准建 Room 流程每建一个会触发两个模型任务：Room 整理、Room 总览。
5. 机构匹配规则：机构有基金但没有一条状态为"活跃"的基金，这家机构出局。
6. 仓库里没有浏览器自动化库，也没有读取网络响应的代码。

## 4. 总体链路

企名片网页（用户浏览器）→ EverRoom 扩展（解析页面，执行翻页和跳转）→ 本地桥接（桌面主进程，已有）→ Gateway 新模块 `web-capture`（任务编排，入库）→ 机构 Room + FA 档案表 + 存档文件

## 5. 设计决定

### 5.1 只读页面上已经显示的内容

扩展从页面文本里取数，不请求接口。页面改版后解析会失败，任务标记"页面结构已变"并暂停。

### 5.2 任务编排在 Gateway，扩展只负责执行

1. 进度、下一步动作、限速都由 Gateway 决定并落库。浏览器关闭或扩展休眠后，任务从断点继续。
2. 编排逻辑不依赖浏览器，可以用单元测试覆盖。
3. 每一步的流程：扩展上报"页面就绪"或"已取到数据"，Gateway 返回下一个动作。动作有五种：取列表、取详情、翻页或跳转、等待、结束。
4. 详情页的打开方式由页面适配器决定。有直达地址就跳转；没有就点击行，在新标签页里抓取。

### 5.3 入库规则

1. **机构 Room。** 按名称匹配现有机构 Room（忽略大小写和空白）。命中则复用，未命中则新建，类型为机构。
2. **实体认领。** 新建 Room 后，认领同名的外部机构实体。这样用户已有资料里提到这家机构的关系，会自动接上。
3. **基金。** 同一来源的同一记录已存在时，只刷新未确认的行。同名基金来自其他来源或已确认时，跳过，不覆盖。
4. **投资事件。** 同一来源的同一记录已存在时跳过。同公司、同轮次、同日期的记录已存在时也跳过。其余新增。
5. **来源标记。** 所有导入行 `sourceKind = "qimingpian"`，保持未确认。
6. **字段填写。** 能确定解析的才写入结构字段（币种、金额、年份、日期、领投或跟投）。其余原文写入 `note`。

### 5.4 建 Room 不调模型

1. 给 `ContextRoomService.createRoom` 加一组内部选项：指定类型、跳过模型整理和总览、跳过重复审查。不传选项时行为不变。
2. 新建后调用 `KnowledgeService.ensureRoomRegistered`（现有逻辑，改为公开）登记到知识库。这条路径本来就不带全量关系重算等重操作。

### 5.5 机构简介与团队

每家机构生成一份存档文件「企名片档案-日期.md」，内容是简介、基金、投资事件、团队。文件放进该机构的 Room，不触发模型抽取。再次抓取同一家机构时，文件生成新版本。

### 5.6 限速与停止

1. 每步之间随机等待 6 到 14 秒。
2. 上限见第 2 节第 3 条。
3. 遇到以下情况暂停并提示：跳到登录页或无权限页；页面出现验证；连续 3 次解析失败；达到上限；用户点停止。
4. 用户处理完后，在企名片页面点扩展的"继续"，任务从断点继续。

### 5.7 撤销

每个任务记录自己新建的 Room、档案行和文件。任务卡片上的"撤销本次导入"按记录软删除。

## 6. 数据模型与迁移

新增一张表 `web_capture_sessions`：

| 字段 | 说明 |
|---|---|
| id | 任务 id |
| site | 站点标识，如 `qimingpian` |
| status | 列表中 / 抓取中 / 已完成 / 已暂停 / 受阻 / 已停止 / 已撤销 |
| list_url | 起始列表页地址 |
| title | 任务名（列表页标题） |
| state_json | 机构清单、游标、新建的 Room 和行的 id |
| stats_json | 各类计数、错误 |
| created_at / updated_at / finished_at | 时间 |

只新增表，不改现有表。迁移用 `pnpm --dir apps/gateway db:generate` 生成。

## 7. 改动清单

**browser-extension（`apps/browser-extension/`）**

| 文件 | 改动 |
|---|---|
| `site-adapters/qimingpian.js` | 新增。识别页面类型，从页面提取数据。纯函数，不调用浏览器接口 |
| `structured-capture.js` | 新增。内容脚本：上报页面就绪，执行提取、翻页、跳转 |
| `background.js` | 修改。新增消息类型和桥接请求 |
| `popup.html`、`popup.js`、`i18n.js` | 修改。"抓取整个列表""继续""停止"按钮和状态行 |
| `manifest.json` | 修改。注册新脚本，版本 0.2.8 → 0.3.0 |

**desktop main（`apps/desktop/src/main/`）**

| 文件 | 改动 |
|---|---|
| `browser-extension/browser-extension-service.ts` | 修改。新增任务和导入的本地端点 |
| `gateway/web-capture-gateway-bridge.ts` | 新增。转发到 Gateway，写法参照 `agent-scheduler-gateway-bridge.ts` |
| `index.ts` | 修改。接线两处 |

**desktop shared / preload**

| 文件 | 改动 |
|---|---|
| `shared/web-capture.ts` | 新增。记录和任务的数据类型 |
| `shared/sources.ts`、`preload/index.ts` | 修改。新增 `window.nxcore.webCapture`（查进度、停止、撤销） |

**desktop renderer**

| 文件 | 改动 |
|---|---|
| `pages/sources/QimingpianCaptureCard.tsx` | 新增。任务状态卡片，只显示真实数据：扩展配对状态、任务状态、进度、入库计数、更新时间 |
| `pages/SourcesPage.tsx` | 修改。挂载卡片 |
| i18n `surface.json`（中、英） | 修改 |

**gateway（`apps/gateway/src/`）**

| 文件 | 改动 |
|---|---|
| `modules/web-capture/routes.ts`、`service.ts`、`capture-import.ts` | 新增。接口、任务编排、入库 |
| `modules/web-capture/mappers/qimingpian.ts` | 新增。页面文字到结构字段的解析 |
| `modules/context-rooms/service.ts` | 修改。`createRoom` 内部选项 |
| `modules/knowledge/service.ts` | 修改。公开 `ensureRoomRegistered` |
| `infrastructure/database/schema.ts` | 修改。新增表定义 |
| `drizzle/0088_web_capture_sessions.sql` | 新增。迁移 |
| `server/create-server.ts` | 修改。注册模块 |

**文档与测试**

| 文件 | 改动 |
|---|---|
| `docs/FEATURE-MAP.md` | 更新数据源行、Gateway 模块表 |
| `apps/gateway/tests/web-capture-*.test.ts` | 新增 |
| `apps/desktop/tests/browser-extension-*.test.ts` | 新增 |

## 8. 接口

本地桥接（扩展调用，沿用令牌校验和来源校验）：

1. `POST /v1/browser/capture-records`：导入单家机构。
2. `POST /v1/browser/capture-sessions`：开始任务。
3. `POST /v1/browser/capture-sessions/:id/step`：上报一步，取下一个动作。
4. `POST /v1/browser/capture-sessions/:id/stop`：停止。

Gateway：

1. `POST /v1/web-capture/records`
2. `POST /v1/web-capture/sessions`
3. `POST /v1/web-capture/sessions/:id/step`、`/stop`、`/undo`
4. `GET /v1/web-capture/sessions/current`

## 9. 不兼容变更与依赖

1. 现有接口行为不变。`createRoom` 不传选项时行为不变。
2. 运行时没有新依赖。
3. 测试需要 `happy-dom` 来解析页面。Gateway 已经在用。desktop 把它加为开发依赖，会改 lockfile。
4. 迁移只新增一张表。
5. 扩展版本升级。正式版需要重新发布到商店，开发版加载未打包目录。

## 10. 风险

1. **账号风险。** 自动翻页可能触发企名片风控，可能导致账号受限。缓解：低速、有上限、遇验证即停。你已知悉并接受。
2. **Room 数量。** 一次任务会建几百到上千个 Room，Room 列表会变长。
3. **界面同步。** 打开 Room 页后，界面会把新 Room 逐个上报知识库。每次上报都触发一次全量关系重算。阶段 2 先测量耗时。超过预期时，给 `upsertRoom` 加一条判断：Room 没有变化时跳过重算。
4. **基金状态。** 见第 2 节第 1 条。
5. **数据质量。** 页面文字的格式多种多样。解析不了的值只留在 `note`，不进结构字段。所有行待确认。
6. **页面改版。** 企名片改版后解析失效，需要更新页面适配器。

## 11. 回滚

1. **代码。** 新模块、新端点、新卡片都是增量，整体还原即可。
2. **数据。** 按任务撤销，或按 `sourceKind = "qimingpian"` 软删除。
3. **迁移。** 回滚代码时保留新表，空表不影响运行。
4. **扩展。** 商店回退到上一版本。

## 12. 分阶段计划

| 阶段 | 内容 | 完成标准 |
|---|---|---|
| 0 采样 | 你提供登录后的页面样本：机构列表页（含翻页器）、机构详情页（基本信息、基金、投资事件、团队）。我据此确定页面适配器的选择器和字段，并定第 2 节第 1 条 | 样本齐全。基金状态来源已定 |
| 1 单家机构入库 | 详情页适配器、弹窗按钮"抓取本机构"、导入端点、建 Room、基金和投资入库、存档文件、测试 | 在一家机构的详情页点按钮，EverRoom 出现该机构的 Room、待确认的基金和投资行、一份存档文件。重复抓取不产生重复数据，不改已确认的行 |
| 2 整列表任务 | 任务表和迁移、任务编排、扩展执行循环、任务卡片、停止和继续、撤销、测试 | 在列表页点"抓取整个列表"，任务逐页推进，卡片显示进度。停止、继续、撤销都可用 |
| 3 以后再做 | 团队成员转人物 Room 和任职关系；应用内嵌窗口；让 Agent 能发起抓取 | — |

每个阶段结束都更新 `docs/FEATURE-MAP.md`。

## 13. 验证

自动化检查（每个阶段都跑）：

1. `pnpm typecheck`
2. `pnpm lint`，error 必须为零，不新增 warning
3. `pnpm --filter @nxcore/gateway exec vitest run tests/web-capture`
4. `pnpm --filter @nxcore/desktop exec vitest run tests/browser-extension`
5. 提交前跑 `pnpm test:ci`

单元测试覆盖：

1. 页面适配器：用脱敏后的页面片段做样本，验证列表、详情、翻页的提取结果。
2. 解析规则：金额、币种、日期、轮次、领投跟投。
3. 入库规则：重复导入不产生重复行；已确认的行和其他来源的行不被改动。
4. 建 Room：同名复用，新建不调模型。
5. 任务编排：用模拟的页面上报驱动，验证翻页、逐家抓取、各类暂停条件和断点继续。

手动验证（`pnpm dev`，真实账号，按第 12 节各阶段的完成标准逐项走查）。

## 14. 架构红线自查

本次新增：

1. **Gateway 端点**：`/v1/web-capture/*`，挂在现有 Fastify 网关上。
2. **本地桥接端点**：4 个，挂在桌面端已有的本地 HTTP 服务上（`127.0.0.1:47831`）。
3. **IPC**：桌面端新增一个命名空间 `webCapture`，界面只经 preload 调用。
4. **存储**：新增一张表。

对照结果：

1. 没有新增监听端口，没有新增进程。
2. EverRoom 不向企名片发出任何请求。所有企名片请求都来自用户自己的浏览器。
3. EverRoom 不保存企名片的登录凭据。
4. 不调用模型接口。
5. 运行时没有新依赖。
