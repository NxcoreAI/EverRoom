---
title: 本地自动发版（本地 CI/CD）设计
audience: agent
status: draft
updated: 2026-12-03
owners: [desktop, release]
---

# 本地自动发版（本地 CI/CD）

目标：一条命令完成“构建 → 打包 → 签名公证 → 校验 → 上传 OSS → 发布下载页 → 本地安装启动验证 → 飞书机器人通知”，全程不需要人守着电脑、不需要任何授权弹窗。
这份文档讲清楚架构、版本规则、组件选型和落地步骤。第一次落地用 1.0.0 发版做一次真实验证。

## 不变量（必须满足）

1. **零人力介入**：钥匙串、证书、公证凭据、OSS、服务器、飞书机器人全部预置。任何一步缺件都在开跑前的“预检”里报出来并停下，不在中途等人点“允许”。
2. **不打断开发**：脚本从 git 提交打包，不碰当前工作区。工作区可以随时有未提交改动、可以边改边发。
3. **可重复**：同一提交重复发版，产物可复现；版本号重复要拒绝，不能静默覆盖。
4. **失败可见但无人值守**：任何一步失败都发飞书消息，写明失败步骤和日志路径。
5. **成功必须经过真实启动验证**：本机安装新包并实际启动，能打开主界面才算成功。

## 版本规则

以星期一为分界，每周一个中版本：

| 段 | 规则 | 谁决定 |
|---|---|---|
| 大版本 `MAJOR` | 手动写在 `apps/desktop/package.json`，或发版时显式指定 | 只有用户能决定 |
| 中版本 `MINOR` | 每周（周一 00:00 起算，Asia/Shanghai）第一次发版 +1 | 自动 |
| 小版本 `PATCH` | 同周内每次发版 +1 | 自动 |

实现方式：仓库里放一个版本记账文件 `release-config/version-ledger.json`，记录上一版号和发布周的周键。

```json
{
  "current": "1.0.0",
  "weekKey": "2026-12-01",
  "releasedAt": "2026-12-03T01:00:00+08:00",
  "gitCommit": "f15cc5373"
}
```

计算规则（脚本 `scripts/release/next-version.mjs` 实现）：

1. 取当前实际时间，换算 Asia/Shanghai 的周键（该周星期一的日期）。
2. 读书里的 `current` 和 `weekKey`。
3. 周键相同：`PATCH + 1`。
4. 周键不同：`MINOR + 1`，`PATCH` 归零。
5. 显式给 `--major 2.0.0` 时直接采用。
6. 新版本号写回 `package.json`、提交一个 `chore(release): 1.1.0` 提交、打 tag `desktop-v1.1.0`。

记账文件以 git 为准（提交进仓库），不使用本机临时文件。这样换机器、换工作树，版本判断一致。

## 选型

不用一个新的重型框架，用现成组件的组合：

| 需求 | 组件 | 理由 |
|---|---|---|
| 任务编排、断点续跑、日志 | 现有 `scripts/release-desktop-local.sh` 改造 | 已经跑通；只需补齐预检、锁、版本、验证、通知 |
| 版本号计算与记账 | 自写 `scripts/release/next-version.mjs`（约 100 行） | 规则很具体，现成库（semantic-release 等）默认规则不匹配“周一中版本” |
| 失败重试与定时 | `launchd`（本机常驻）或 GitHub Actions `schedule` | 本机没有常驻 CI 时用 launchd；需要在页面上看历史就用 GitHub Actions |
| 桌面安装、启动验证 | 现有 Electron 应用 + `open`/`osascript` + 日志断言 | 已验证可行：日志里必须出现主界面就绪标记 |
| 消息通知 | 飞书自定义机器人 Webhook | 已提供地址 |
| 并发保护 | `flock` 文件锁 | 防止两个发版同时跑 |

不引入 Docker 或 Jenkins：本机就是 mac，签名证书和公证凭据都在本机钥匙串里，用容器反而要把证书搬来搬去。

## 流程

```
预检 → 取版本号 → 从提交创建构建副本 → 构建 → mac 打包签名公证
     → Windows 交叉打包 → 收集产物与校验和 → 上传 OSS → 发布下载页
     → 本机安装 → 启动验证 → 写发版记录 → 飞书通知
```

每一步说明：

### 1. 预检（约 10 秒，任何一项失败立即停下并发飞书）

1. 钥匙串：构建目录的签名钥匙串存在、可解锁、有 Developer ID 证书且在有效期内。
2. 公证凭据：`AuthKey.p8` 存在且 `notarytool history` 能返回。
3. 环境配置：`.env.signing`、`.env.release`、构建目录 `.env` 齐全。
4. 构建工具：两个构建目录存在、`node_modules` 装的版本与 lockfile 一致、Windows 原生模块与 Electron 运行时版本匹配。
5. 远端：SSH 免密能连发布服务器、服务器 `/tmp` 空间够、OSS 凭据有读写权限。
6. 本机：未休眠、磁盘剩余空间 > 20GB。
7. 锁：没有另一个发版在跑。

### 2. 取版本号

按上面的规则算版本，写回 `package.json` 并提交、打 tag；若本次只是验证、不打算留痕，用 `--version X.Y.Z` 显式指定（不提交）。

### 3. 从提交创建构建副本

不再用“工作树 + 构建目录 rsync 并跳过未提交改动”的方式，改为 `git worktree add` 出一个干净副本，或在构建目录里 `git reset --hard <提交>`。这样工作区怎么改都不影响发版。

### 4. 本机安装与启动验证

1. 安装：复制 app 到 `/Applications/`，用 `ditto` 保留签名。
2. 启动：用后台方式启动，不用管道接 `head`（会导致 EPIPE 弹窗）。日志写到文件。
3. 断言：30 秒内日志出现主窗口就绪标记，且进程存活；再等 10 秒无崩溃进程。
4. 退出：验证完正常终止进程。
5. 失败：回滚下载页到上一版，发飞书说明失败步骤。

### 5. 发版记录与通知

1. 自动生成发版记录（版本范围、产物、SHA-256、验证结果），写进 `docs/design/release-notes-<版本>.zh-CN.md`。
2. 飞书机器人发送：版本号、提交范围、下载页地址、验证结果。

## 与现有发版节奏的关系

1. 脚本升级后仍保留手动模式：照旧跑 `scripts/release-desktop-local.sh`，加 `--no-bump` 就不算自动版本。
2. 自动发版期间工作区不受影响，但构建副本会占用约 3GB 磁盘。
3. 自动发版进行中如果有人手动再跑，靠文件锁直接拒绝第二个。

## 落地清单

1. 增加 `scripts/release/version.mjs`：版本计算、记账读写、tag。
2. 增加 `scripts/release/preflight.sh`：第 1 节的七项检查。
3. 增加 `scripts/release/verify-install.mjs`：安装、启动、日志断言。
4. 增加 `scripts/release/notify.mjs`：飞书机器人。
5. 改造 `release-desktop-local.sh`：引入锁、版本、验证、通知；拆分出可复用的 `run` 子命令。
6. 增加 `scripts/release/run-local.sh`：一条命令串起全部。
7. 用本次 1.0.0 发版做第一次真实验证；之后按规则进入 1.0.1。

## 已落地状态（2026-12-03）

上面第 1～7 项都已完成并提交。第一次真实验证就是 1.0.0 的第二次发版：

1. 版本记账：`release-config/version-ledger.json` 已记录 1.0.0，下一版自动算为 1.0.1。
2. 预检：七项检查全部通过；磁盘阈值按本机实际情况放在 8GB。
3. 安装验证：`verify-install.mjs` 在真机安装、启动、等就绪标记、确认不崩，已通过。
4. 飞书通知：开始、成功两种消息都已实测返回 200。
5. 总入口：`scripts/release/run-local.sh --dry-run` 跑通。

### 用法

```bash
scripts/release/run-local.sh                 # 自动版本 + 全流程
scripts/release/run-local.sh --major 2.0.0   # 升大版本
scripts/release/run-local.sh --dry-run       # 只做预检
```

### 定时任务安装（可选）

```bash
cp scripts/release/com.everroom.perago-release.plist ~/Library/LaunchAgents/
launchctl load ~/Library/LaunchAgents/com.everroom.perago-release.plist
```

每周一 03:07 自动跑一次；有发版在跑时最多等 6 小时，不插队。

## 验证纪律（2026-12-03 补充）

1. **清理进程必须按 PID 或按启动它的父进程组**。禁止用 `pkill -f '谦恒资本 HKirin'` 这类按名字全局匹配的写法：会把用户正在使用的应用一起杀掉，看起来像“应用自己崩溃”。2026-12-03 01:19 就发生过一次误杀。
2. **验证“稳定”不能只看就绪后 10 秒**。`verify-install.mjs` 默认再观察 3 分钟（`--soak` 可调），每 10 秒采样进程与内存，内存超过起步值 1.5 倍或 1.5GB 判失败。
3. **判断崩溃先看证据再下结论**：崩溃报告的 `byPid` 是信号来源——等于桌面端主进程说明是自身异常；来自外部（如 pkill/kill）说明是被人结束。网关日志里的 `SIGTERM gateway shutting down` 说明收到的是终止信号，不是崩溃。
4. **应用有单实例锁**：验证脚本要在没有其他实例运行时执行，否则第二个实例会立即退出。

## 已知限制

1. Windows 包仍不能在本机真机运行，验证只覆盖 mac。
2. 公证耗时不可控（10～20 分钟），脚本按最长 60 分钟等待，超时视为失败。
3. 下载页回滚依赖服务器上的备份文件，需要预置“上一版页面”快照。
4. OSS 删除旧版本需要该 AccessKey 有桶的删除权限；目前没有，旧版本会留在桶里。