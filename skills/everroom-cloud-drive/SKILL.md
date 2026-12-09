---
name: everroom-cloud-drive
description: 按 Room 挂载目录读写 EverRoom 云盘（AList/坚果云）中的文件、扫描配图目录并将图片登记为可引用素材。需要读取项目云盘资料、写入云盘文件或查找云盘配图时使用。
compatibility: 需要 MCP 客户端（HTTP 传输）；Claude Code、Cursor、Codex、Cherry Studio 等均支持。
metadata:
  connection: EverRoom Local Context
  gateway: http://127.0.0.1:8790/v1/mcp/agents
  topic: cloud_drive
---

# EverRoom 云盘层（AList / 坚果云）

## 1. 核心规则

- **以 Room 挂载目录为界**：云盘操作必须围绕已挂载云盘目录的 `roomId` 进行；若返回 `empty` 提示未挂载目录，请让用户在应用内为该项目挂载目录，不要猜测绝对路径。
- **相对路径格式**：除全库级列根目录外，云盘相对路径均以 Room 挂载目录为根，用 `/` 分层（例如 `4. 融资材料收集/六、财务数据/财务三表.xlsx`），不要以 `/` 开头，禁止包含 `..`。

## 2. 推荐调用顺序

1. **列目录**：`everroom_list { kind: "cloud_dir", roomId, path? }` 先看目录结构与真实文件名。
2. **读文件正文**：`everroom_fetch { uri: "everroom://cloud-drive/{roomId}/{encodedRelPath}" }`（支持 PDF、Word、Excel、PPT 与纯文本自动解析）。
3. **找配图并转素材**：
   - 先调 `everroom_list { kind: "cloud_images", roomId, maxDepth? }` 按目录分组列出图片。
   - **按上级目录名判断图片用途**（云盘图片文件名常为 `1.jpg` 等无意义数字，应以所在目录名如「产品图」「市场测算」为准）。
   - 选中后调用 `everroom_cloud_to_material { roomId, fileName }` 换回 `everroom-material://` 引用。
4. **写文件**：先 `everroom_list` 确认不会误覆盖已有文件，再调用 `everroom_cloud_write { roomId, fileName, text }`；需要覆盖时先向用户说明。

## 3. 异常与退避

- **错表提示**：若读取财务报表时正文头部出现 `【数据源异常提示】`（文件名与内部实际表头不一致），**不要重复重读同一文件**，直接依据现有数据推导并在缺口清单标注。
- **云端限流**：遇到限流错误（`rate_limited`）时等 1–2 分钟或缩小目录深度再试，禁止短时间连续重试。
