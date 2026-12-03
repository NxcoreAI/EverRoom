# 云盘（坚果云）集成

## 架构（最终形态）

坚果云 ←WebDAV← SaaS（fa-cloud-drive 控制器）←REST← 本地网关 cloud-drive 模块 → 界面 + Agent 工具。

- 凭证只存两处：坚果云应用密码在 SaaS 服务器的 `.env`（CLOUD_DRIVE_WEBDAV_USERNAME / _PASSWORD，URL 默认坚果云）；桌面端零配置，走 fa-sync 交给网关的云端登录态（FaCloudSession），每 5 分钟的同步循环会自动补推。
- 中间件 AList 已部署在 SaaS 服务器（docker，127.0.0.1:5244），但**不在本链路里**：实测 AList 的 WebDav 驱动解析坚果云小写百分号编码的 href 有缺陷，列任何子目录都退回挂载根（抓包证实 PROPFIND 打到地址根）；v3.52/v3.66 两版复现。SaaS 改用 webdav npm 包直连坚果云，子目录/上传/下载全部正常。AList 留作以后接其它网盘。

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
