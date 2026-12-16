# 云盘（坚果云）集成

## 架构（最终形态）

双模路由：
1. **本机已装坚果云（主力，0 限流）**：桌面端自动探测并直连本机坚果云目录（`LocalNutstoreClient`），0 次网络请求、支持坚果云原生按需同步/云桥。
2. **未装坚果云（云端兜底）**：坚果云 ←WebDAV← AList（`127.0.0.1:5244`，`vendor: "other"`，30 分钟目录缓存）←REST← SaaS（`fa-cloud-drive`，全团队匀速排队 + 90s 目录缓存 + 128MB 热文件 LRU + 429 自动重试）←REST← 本地网关 `cloud-drive` 模块（按需读穿缓存至 `<dataDir>/cloud-mirror/<完整云盘路径>`，不预拉未访问文件）→ 界面 + Agent 工具。

- 凭证只存两处：坚果云应用密码在 AList / SaaS 服务器的 `.env`；桌面端零配置，走 fa-sync 交给网关的云端登录态（FaCloudSession）。
- 2026-12-16 实测确认：AList `v3.52.0` 配置 `vendor: "other"` + `address: "https://dav.jianguoyun.com/dav/"` + `root_folder_path: "/"` 时，多层中文含空格子目录（如 `/谦恒资本/1. Live Deal/CYPLORE_天使轮`）全部 200 正常返回；此前“退回根目录”系参数配置误判。线上过去 7 天日志显示 94.4% 的 429 来自列目录，因此用 AList 30 分钟目录缓存 + 文件本体按需读穿缓存即可根治限流，不做后台全量预拉。

## 网关（EverRoom，apps/gateway/src/modules/cloud-drive/）
- `alist-client.ts` 直连 AList 的客户端（保留给元数据直连的开发覆盖路径）。
- `saas-client.ts` 走 SaaS 的客户端（生产路径，Bearer 登录态）。
- `service.ts` 客户端选择：gateway_metadata 的 cloud_drive_config（开发覆盖）→ 云端会话；挂载表 project_cloud_mounts（project_id 主键，一个项目一条）；建议按项目简称/公司全名扫头两层。
- `routes.ts`：status / config / list / suggest / mount / multipart 上传（512MB 上限）。
- `tools.ts` + `mcp-routes.ts`（POST /v1/mcp/cloud-drive）+ `pi-tools.ts`：五个工具（cloud_drive_status / list / mount_info / read / write），读写限项目挂载目录。
- 迁移 0107（手写 SQL + journal idx 108；第一版 id 主键曾落过库，开发机真实库已按新版重建）。

## SaaS（everroom_fa_saas，apps/api/src/fa/）
- `fa-cloud-drive.controller.ts` + `fa-cloud-drive.service.ts`：/fa/cloud-drive/*，FaAuthGuard 保护，webdav 包直连坚果云；raw 下载走 /fa/cloud-drive/fs/raw（服务器端流式转发）。
- `apps/api/src/config/env.ts`：zod 环境白名单加 CLOUD_DRIVE_WEBDAV_URL / _USERNAME / _PASSWORD（Nest validateEnv 是白名单式，不加 schema 变量会被丢弃——已踩过）。
- 部署：rsync 改动文件到 /home/lighthouse/everroom_fa_saas → pnpm install + `pnpm --filter @everroom/api build` → systemctl restart everroom-fa-api（端口 4110）。

## 桌面端（EverRoom）
- shared/cloud-drive.ts → main bridge（含 multipart upload）→ IPC → preload cloudDrive 面。
- content/CloudBlock.tsx：项目内容区第七个标签「云盘」。**没有连接表单**——未登录云端时一句状态行；连上后显示挂载、备选目录（正则建议）、目录浏览器（面包屑下钻、挂载任意目录、上传文件）。
- 主进程/预加载改动要重启应用生效。

## 已验证（2026-12-03，真实链路）
- 网关→SaaS→坚果云：status（configured/reachable/用户名）、根目录与多层子目录列表、真实项目（闪电兔智能）挂载→查询→取消、multipart 上传落到挂载目录。
- EverRoom：typecheck / test:ci / lint 0 error / cloud-drive 9 用例；SaaS：typecheck / 579 用例全过。
- 真实窗口（云盘标签页 UI）未走查——等应用重启。

## 遗留
- jianguoyun 根上的空目录 alist-test：坚果云 WebDAV 不许删目录（403），客户端里删。
- 界面上传/导出对接挂载目录之外的文件链路（会前简报导出等）未做。
- 坚果云应用密码出现在聊天记录里，建议之后在网页里轮换。
