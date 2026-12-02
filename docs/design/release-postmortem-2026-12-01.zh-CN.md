# 复盘：2026-12-01 打包发布流水线

> 场景：用户要会前简报改版后，把 mac 和 Windows 的安装包打出来、上传到阿里云、给别人一个下载链接。
> 这份文档记录踩过的坑和以后怎么避免。看的人主要是 agent。

## 最终结果

- 一条命令 `scripts/release-desktop-local.sh` 走完全流程；文档 `docs/standards/desktop-release.md`。
- 发布产物在阿里云 OSS `everroom-hu/perago/<版本>/`，下载页由 SaaS 服务器 `/api/v1/perago-dl/<令牌>/` 提供。
- mac 签名、公证、staple 都走通；Windows 交叉打安装包和免安装版。

## 踩过的坑

### 1. 打出来的包不是最新源码

**现象**：用户反馈生产版没有“邮箱密码”登录选项。新代码在 `3036bf762` 就有了，但包里的 renderer 完全没有相关字符串。

**原因**：mac 打包用的是构建目录 `~/build-everroomfa/fa`，它的源码是 11-28 晚上的。发布脚本一开始也没有先同步源码，旧的 dmg/zip 还在 `release/` 里，脚本看到文件存在就跳过了 mac 打包。

**修法**：
- 发布脚本第一步 `sync_tree` 把工作树同步进两个构建目录；
- mac 产物用 `-ot` 判断“是否比 app 旧”，旧了就重打；
- 发布前用 `grep` 检查包内是否有新代码（这次查的是 `passwordLogin`、`signInWithPassword`）。

**教训**：**不要相信“产物目录里有文件”就是这一轮打的。** 文件存在、时间戳新鲜都不够，要按内容核对。

### 2. 同步把构建目录的打包脚本覆盖成旧版

**现象**：签名、公证都跑不起来，日志里只有 `skipped macOS notarization` 和 “签名”字样。

**原因**：仓库里的 `scripts/package-mac-local.sh` 没合过签名公证段，构建目录的那份才有。`rsync --delete` 把构建目录的脚本覆盖成了仓库旧版。

**修法**：把签名公证段正式合进仓库脚本（这次改的），并在发布脚本里删掉了“从备份恢复”的临时兜底。

**教训**：**构建目录里只应该有源码、依赖和凭据三类东西。** 任何只有构建目录才有的脚本、配置，迟早会被同步覆盖；要么进仓库，要么放进 `.env.*` 和构建目录专属文件。

### 3. 构建目录的 genoffice 子模块同步后“不是 git 仓库”

**现象**：编译报 `fatal: not a git repository: .../.git/modules/apps/desktop/vendor/genoffice`。

**原因**：
- 构建目录的 `.git` 是一个 `gitdir:` 文本文件，指向仓库工作树的真实 `.git`；
- 子模块目录里的 `.git` 也是一个文本文件，指向 `../../../../.git/modules/apps/desktop/vendor/genoffice`，但那份 modules 数据不在构建目录里。
- `rsync --exclude node_modules` 还把子模块的 `node_modules` 排除了，`prepare-genoffice-runtime` 需要这些依赖。

**修法**：
- 发布脚本里对两个构建目录的子模块做 `git clone --shared <本仓库子模块> <构建目录子模块>`，切到当前 commit；
- 同步时排除 `.git` 和 `node_modules`，保留构建目录里已经装好的依赖。

**教训**：**子模块不是普通目录**。rsync 做不到子模块语义，要么用 `git submodule` 命令，要么单独 `git clone --shared`。

### 4. Windows 打包时依赖图无法解析

**现象**：`pnpm install --frozen-lockfile` 和 `--no-frozen-lockfile` 都在 `TencentDB-Agent-Memory.git#91c967a` 上失败；`@tencentdb-agent-memory` 两个包是 git 依赖，pnpm 解析超时或失败。

**修法**：`electron-builder` 只需要 `apps/desktop/package.json` 有可解析的依赖表，但它不需要打包那两个 git 依赖（它们在 `files` 排除里）。做法：
- 临时把 `apps/desktop/package.json` 换成一份去掉那两个 git 依赖的副本；
- 打完立刻把原文件换回去（用 `trap` 保证中途出错也恢复）；
- 不改仓库、不改 lockfile，也不用 `pnpm install`。

**教训**：**打包工具只需要一部分元数据时，给临时副本，别为它整包重装依赖。**

### 5. `--win nsis` 不会同时打免安装版

**现象**：项目 `build.win.target` 只声明了 `nsis`，`electron-builder --win --x64` 只出安装包，不出 `Perago 0.1.9.exe` 便携版。

**修法**：分两次调用：`--win nsis` 和 `--win portable`，都带同样的 `electronDist` 参数。

### 6. electronDist 文件名两套命名

**现象**：`electronDist does not exist: electron-v40.10.6-win32-x64.zip`，但文件实际叫 `electron-40.10.6-win32-x64.zip`。

**修法**：脚本同时找带 `v` 和不带 `v` 的两个名字。

### 7. 服务器磁盘满导致 Postgres 与 API 502

**现象**：下载页突然 502；`journalctl` 显示 `connect ECONNREFUSED 127.0.0.1:54323`；`docker logs` 显示 Postgres `could not write lock file postmaster.pid: No space left on device`。

**原因**：发布过程中把约 2.5GB 的文件放到服务器 `/tmp` 中转，加上以前的副本，把 40G 盘占满到 100%。

**修法**：
- 删掉 `/tmp/perago-*` 和废弃的临时站点；
- 重启 Postgres 和 API；
- 发布脚本上传前检查 `/tmp` 剩余空间（附件体积 + 512MB），不够直接拒绝；
- 上传成功后立刻清理服务器中转目录；失败也 `trap` 清理。

**教训**：**发布是有副作用的**。任何对生产服务器的写操作都要先看空间、后清理，并且失败要恢复。磁盘满会让 Postgres 起不来，这不是“发布页的问题”，是整站事故。

### 8. 上传方式选择：本机 ossutil 不可用

**现象**：从阿里云官网下载的 `ossutil64` 在本机报 `cannot execute binary file`。原因是官方现在给的是 Linux 静态包，mac 版要单独找。

**修法**：先 scp 到服务器，服务器上 `ossutil64` 现成可用（之前部署时就装了），由服务器上传到 OSS。传输速度也快得多（本地到服务器 ~6MB/s，服务器到 OSS 在内网/近网）。

**教训**：**别在本地硬装工具链**。已经有服务器和它上面的工具时，把“执行”放到服务器上，而不是本机。

### 9. 临时隧道太慢

**现象**：早期想让本机起一个下载站，用 cloudflared / pinggy / localhost.run 做公网入口。cloudflared 429；localhost.run 7KB/s；pinggy 约 0.5MB/s。慢到无法接受。

**根因**：免费隧道都做了限速或排队。

**修法**：改为“文件放 OSS + 页面放 SaaS 服务器”，下载完全不走隧道，实测 19MB/s。

**教训**：**分发大量文件不要用临时隧道**。要么对象存储，要么已有 CDN。

### 10. 测试脚本自身也有 bug

**现象**：第一次打印“下载页状态：000”，因为 `systemctl restart` 后 3 秒 API 还没起来就 `curl` 了。

**修法**：改成等待 200，最多 30 次 × 2 秒。

**教训**：自检脚本要考虑“服务重启需要时间”，不要写死 `sleep`。

### 11. dmg 比平时大 140MB（兜底压缩级别太低）

**现象**：0.1.9 的 mac dmg 是 809M，之前同版本内容是 660M 左右。

**原因**：公证后重打 dmg 时 dmgbuild 失败，脚本走了 `hdiutil create` 兜底。不指定压缩级别时 hdiutil 按 zlib 级别 1 压；正常流程是级别 9。包内文件几乎没变，只差 dmg 这一步。

**修法**：兜底命令加 `-fs HFS+ -imagekey zlib-level=9`；同时修正重打时 `--prepackaged` 传相对路径的问题（切换目录后 dmgbuild 找不到 app）。补打后检查 dmg 大小，800M 以上就是压缩不够。

**教训**：**兜底路径要和主路径产出同样质量**。换个工具、少个参数，用户看到的就是几百 MB 的差异。

## 做得对的地方（保留）

1. **每次都核对“包内容”而不是只看“命令成功”**：grep 包内字符串、`codesign --verify`、`spctl -a`、`stapler validate`。
2. **产物收尾统一到一个目录**（`release-Perago-<版本>/`），并生成 `SHA256SUMS.txt`。
3. **脚本里每一步失败都 `die` 并打印原因**，不静默继续。
4. **记录踩坑到文档**，后来的人（或下一次 agent）不用再从零摸索。

## 下次发布前的检查清单

1. `git status` 干净，确认要发的提交是 HEAD。
2. 版本号：`apps/desktop/package.json` 的 `version` 是否对应本次发布？如果沿用旧版本号，产物会覆盖同名文件，自动更新可能不触发。
3. 构建目录存在、依赖装好：`$PERAGO_BUILD_ROOT/fa`、`$PERAGO_BUILD_ROOT/win`。
4. 凭据：构建目录的 `.env`、`.env.signing` 在；仓库根的 `.env.release` 在。
5. 服务器 `/tmp` 至少留出“本轮产物大小 + 1GB”。
6. 跑完核对：页面 200、5 个文件 OSS 200、mac 票据有效、包内确实有本轮新代码的字符串。