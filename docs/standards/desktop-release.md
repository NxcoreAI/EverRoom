---
title: 桌面端打包与发布（本机一键脚本）
audience: agent
status: active
updated: 2026-12-01
owners: [desktop]
---

# 桌面端打包与发布

给 agent 的操作说明。要做的是：在本机打出 mac 和 Windows 两套安装包和压缩包，传到阿里云 OSS，并更新对外下载页。
脚本把整套流程串起来；这份文档写清楚什么时候跑、跑之前准备什么、跑完怎么确认、出问题看哪里。

## 一条命令

```bash
scripts/release-desktop-local.sh
```

在仓库根目录跑，全部流程包括：

1. 同步当前源码到两个构建目录（`$PERAGO_BUILD_ROOT/fa` 和 `$PERAGO_BUILD_ROOT/win`，默认在 `~/build-everroomfa`）。
2. macOS：编译、打包、逐层签名、提交苹果公证、staple、重打成带票据的 dmg 和 zip。
3. Windows：交叉编译（Electron 的 win32 运行时），出免安装版和 NSIS 安装包，再压一份免安装 zip。
4. 收产物到 `~/build-everroomfa/release-谦恒资本 HKirin-<版本>/`，生成 `SHA256SUMS.txt`。本机只留这一轮的产物目录，上一轮的会删掉。
5. 核对 mac 的签名和公证票据。
6. 上传到阿里云 OSS 的 `oss://<桶>/perago/<版本>/`（对象公开读，支持断点续传）。上传完立刻清掉服务器 `/tmp` 的中转目录。
7. 生成下载页，发到 SaaS 服务器，重启 API，打印页面地址。
8. 删掉 OSS 上不是当前版本的旧版本目录（每个版本约 2GB）。要保留旧版本时设 `PERAGO_PURGE_OLD_RELEASES=0`。

常用参数：

| 参数 | 作用 |
|---|---|
| `--version 0.2.0` | 产物文件名用这个版本号（不改 `package.json`） |
| `--skip-mac` / `--skip-win` | 只打一个平台 |
| `--skip-upload` | 只在本地产物，不上传、不发布 |
| `--reuse-mac` | 直接复用构建目录里刚打好的 mac 产物（跳过 mac 重新打包；适合“mac 已经单独打好了，只差点 Windows 和上传”） |

预计耗时：完整一轮约 20～25 分钟：mac 签名公证约 10 分钟，Windows 交叉打包约 8 分钟（NSIS 与免安装版各打一次），上传约 1 分钟。运行期间不要关电脑。只打一个平台会明显更快（`--skip-mac` 约 10 分钟）。

## 跑之前准备一次（之后不用再跑）

### 1. mac 构建目录

```bash
mkdir -p ~/build-everroomfa
git clone <仓库> ~/build-everroomfa/fa        # 或复制一份带 node_modules 的
cd ~/build-everroomfa/fa && pnpm install
```

**构建目录 `$PERAGO_BUILD_ROOT/fa` 的根目录**放这两个文件，**都不进 git**（发布脚本从工作树同步时会跳过它们，构建目录里原有的保留不动）：

- `.env`：打包要写进包里的运行时变量（`package-mac-local.sh` 会读）。从现有开发机复制即可。
  Windows 构建目录的 `.env` 同样放一份：发布脚本生成 `apps/desktop/build/packaged-env.json` 时要读它。
- `.env.signing`：mac 签名与公证的凭据：

```
CSC_CERT_P12=/path/to/developer-id.p12
CSC_CERT_PASSWORD=<p12 的密码>
NOTARY_KEY=/path/to/AuthKey_XXXX.p8
NOTARY_KEY_ID=<Key ID>
NOTARY_ISSUER=<Issuer ID>
```

没有 `.env.signing` 也能出包，只是不签名、不公证，mac 首次打开会被拦。

### 2. Windows 原生模块

```bash
scripts/prepare-win-build.sh
```

它从 `fa` 复制一份到 `~/build-everroomfa/win`，再把 Windows 版的原生模块装进 `win/.win-native`。
之后每次发布脚本都会自己把 `win/.win-native` 里的模块拷到正确位置，不用重新跑这个脚本。
**只有原生依赖升版本时才需要重跑**，并把 `prepare-win-build.sh` 里的版本号一起改。

### 2b. genoffice 子模块

`apps/desktop/vendor/genoffice` 是 git 子模块，编译时 `prepare-genoffice-runtime.mjs` 要在它里面跑 `git rev-parse HEAD` 生成缓存 key。
发布脚本会把子模块同步进两个构建目录，并在需要时用 `git clone --shared` 现建一份独立仓库；**子模块里的 `node_modules` 不随同步走**，依赖升级后要在构建目录里重装。

注意：`rsync --delete` 同步时 `.git` 和 `node_modules` 被排除，所以构建目录里的子模块必须是独立仓库，不能是带 `.git` 文件的子模块链接。

### 2c. 签名证书与钥匙串

优先用构建目录里的 `~/build-everroomfa/certs/signing.keychain-db`。开跑前做三件事：

```bash
security unlock-keychain -p perago ~/build-everroomfa/certs/signing.keychain-db
security default-keychain -s ~/build-everroomfa/certs/signing.keychain-db
security list-keychains -d user   # 里面只应有它和 login.keychain-db
```

钥匙串列表里若还有 `/private/var/.../tmp.*/signing.keychain-db`，说明以前 `mktemp` 建的临时钥匙串没清干净，codesign 会弹出 “codesign 想要使用 signing 钥匙串” 的密码框并报 `errSecInternalComponent`。清法：`security list-keychains -d user -s "<保留的钥匙串>" "<login.keychain-db>"`。

`.env.signing` 的 `CSC_CERT_P12` 必须指向真实存在的文件。证书文件丢了也不要慌，可以从钥匙串导出：

```bash
security find-certificate -c 'Developer ID Application' -a -p ~/build-everroomfa/certs/signing.keychain-db > ~/build-everroomfa/certs/developerid-cert.pem
```

导出的 `.pem` 直接填给 `CSC_CERT_P12`。注意发布脚本每次启动都会用**仓库根**的 `.env.signing` 覆盖构建目录那份，改配置要改仓库根的那份。

### 3. Windows 的 Electron 运行时

下载到 `~/build-everroomfa/electron-dist/`：

```bash
curl -L -o ~/build-everroomfa/electron-dist/electron-v<版本>-win32-x64.zip \
  https://cdn.npmmirror.com/binaries/electron/<版本>/electron-<版本>-win32-x64.zip
```

版本和 `apps/desktop/node_modules/electron/package.json` 里的 `version` 一致。文件名带不带 `v` 都行，脚本两种都找。

### 4. OSS 与服务器访问

仓库根写 `.env.release`（不进 git）：

```
OSS_ENDPOINT=oss-cn-beijing.aliyuncs.com
OSS_BUCKET=everroom-hu
OSS_ACCESS_KEY_ID=<AccessKey ID>
OSS_ACCESS_KEY_SECRET=<AccessKey Secret>
PERAGO_DEPLOY_HOST=root@1.14.183.242
PERAGO_DL_TOKEN=d7k2m9x4q1p8
```

- OSS 用 SaaS 那个阿里云账号（和语音转写、桌面端自动更新同一个桶）。Key 在 GitHub 仓库 `NxcoreAI/EverRoom` 的 `RELEASE_OSS_KEY_ID` / `RELEASE_OSS_KEY_SECRET` 两个 secret 里（有权限的 `gh secret list` 能看到）。
- 服务器访问靠本机已有的 SSH key（`ssh root@1.14.183.242` 能直接进就行）。
- `PERAGO_DL_TOKEN` 必须和服务器上 `apps/api/src/dl.controller.ts` 里的 `TOKEN` 一致，改一边就要改另一边。

## 签名与公证

`scripts/package-mac-local.sh` 自己处理签名和公证，凭据从构建目录的 `.env.signing` 读：

- `CSC_CERT_P12` / `CSC_CERT_PASSWORD`：Developer ID 证书和密码，脚本导入临时钥匙串，用完删除。
- `NOTARY_KEY` / `NOTARY_KEY_ID` / `NOTARY_ISSUER`：Apple 公证凭据（AuthKey .p8 文件和 Key/Issuer ID）。
- `CSC_IDENTITY`：证书名，不给就从临时钥匙串里自动找第一个 Developer ID。

流程：electron-builder 先用 `electronDist` 打骨架 → 脚本用 `sign_bundle` 逐层签名（先独立二进制，再 framework/helper，最后外层）→ `notarytool submit --wait` 公证 → `stapler staple` → 才重打 dmg/zip。

**注意：electron-builder 重打 dmg 时 `dmgbuild`/`zip` 在这台机器上会偶发 ENOENT 失败**（系统缺 `zip` 命令或 dmgbuild python 环境问题），这时 dmg/zip 文件不会生成，但 app 已经签名并装有票据。发布脚本会检测到文件缺失，用 `hdiutil` / `ditto` 直接补打。

**hdiutil 兜底必须带 `-imagekey zlib-level=9`**：不给压缩级别时 `hdiutil create` 按级别 1 压缩，dmg 会比 electron-builder 正常打的大 140MB 左右（2026-12-01 发过一次 809M 的包，正常是 660M 左右）。补打后顺手核对 dmg 大小，明显超过 700MB 就是走了低压缩。

如果补打也失败，手动执行：

```bash
cd "$PERAGO_BUILD_ROOT/fa/release"
rm -rf .dmg-src && mkdir .dmg-src
cp -a mac-arm64/谦恒资本 HKirin.app .dmg-src/ && ln -s /Applications .dmg-src/Applications
hdiutil create -volname "谦恒资本 HKirin" -srcfolder .dmg-src -fs HFS+ -imagekey zlib-level=9 -ov -format UDZO 谦恒资本 HKirin-<版本>-arm64.dmg
rm -rf .dmg-src
ditto -c -k --sequesterRsrc --keepParent mac-arm64/谦恒资本 HKirin.app 谦恒资本 HKirin-<版本>-arm64.zip
```

补打后用 `spctl -a -vv` 和 `xcrun stapler validate` 对 app 确认签名与票据即可，不需要重新公证。

## 跑完怎么确认

脚本最后会打印下载页地址。再手动核这三条：

```bash
# 1. 页面 200，里面 5 个下载链接指向阿里云
curl -s https://api.perago.vyitec.com/api/v1/perago-dl/<令牌>/ | grep -c aliyuncs.com

# 2. 任取一个文件，状态 206、大小和本地一致
curl -sI https://<桶>.oss-cn-beijing.aliyuncs.com/perago/<版本>/谦恒资本 HKirin-<版本>-windows-x64.exe

# 3. 下载速度（应到 MB/s 级别；低于 1MB/s 说明请求走到了隧道而不是 OSS）
curl -s -r 0-33554431 -o /dev/null -w '%{speed_download}\n' https://<桶>.oss-cn-beijing.aliyuncs.com/perago/<版本>/谦恒资本 HKirin-<版本>-windows-x64.exe
```

mac 包要在 `~/build-everroomfa/release-谦恒资本 HKirin-<版本>/` 里核对：

```bash
xcrun stapler validate 谦恒资本 HKirin-<版本>-arm64.dmg   # 或挂载后对 .app 做
spctl -a -vv /Volumes/谦恒资本 HKirin/谦恒资本 HKirin.app
```

**没有验证到的东西要如实说**：Windows 包没有在 Windows 上真跑过；mac 包除了 `spctl` 之外没有做首次启动测试。

## 出问题看哪里

| 现象 | 原因与处理 |
|---|---|
| `codesign ... errSecInternalComponent` 或弹窗要“signing 钥匙串”密码 | 有旧的 signing 钥匙串挂在用户钥匙串列表里。`security unlock-keychain -p perago ~/build-everroomfa/certs/signing.keychain-db`，再 `security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k perago <同一个钥匙串>`；或把这个旧钥匙串从用户钥匙串列表里删掉（`security list-keychains -d user` 看得到它，`security delete-keychain <路径>`）。 |
| 公证后重打 dmg/zip 失败（`zip process failed ENOENT`、`dmgbuild ... failed`） | 脚本会自动用已公证的 app 补打（hdiutil / ditto 兜底），日志里会写“补打 dmg / 补打 zip”。若仍失败，检查 `/usr/bin/zip` 和 `hdiutil` 是否可用。 |
| dmg 比平时大 140MB 左右（800M+） | 走了 hdiutil 兜底且没给压缩级别。脚本已带 `-imagekey zlib-level=9`；手动补打时也要带。 |
| Windows 打包 `cannot find electronDist` | 第 3 步的运行时没下好，或版本和 `node_modules/electron` 不一致。 |
| Windows 打包报某个 `*-win32-x64-msvc` 找不到 | 原生依赖升版本了，重跑 `scripts/prepare-win-build.sh` 并更新版本号。 |
| `pnpm install --frozen-lockfile` 在 win 目录失败 | 不用管：发布脚本不装依赖，只同步源码。 |
| 上传 403 / 401 | `.env.release` 里 OSS Key 不对或没有该桶权限。 |
| 下载页 404 | 服务器上 `dl.controller.ts` 的 `TOKEN` 和 `PERAGO_DL_TOKEN` 不一致，或 API 没重启成功（`systemctl status everroom-fa-api`）。 |
| 下载页 502 / API 起不来 | 先看磁盘：`df -h /`。服务器盘满时 Postgres 写不了锁文件，API 跟着起不来（2026-12-01 出过一次）。发布脚本现在会先检查 `/tmp` 剩余空间，不够直接拒绝上传。清掉 `/tmp/perago-*`、旧的 docker 构建缓存，再 `docker restart 1Panel-postgresql-0LSI` 和 `systemctl restart everroom-fa-api`。 |
| 上传后脚本报“服务器空间检查没过” | 该机器 `/tmp` 剩余空间小于产物体积 + 512MB。清理后重跑，或用 `--skip-upload` 先收产物。 |

## 下载页是怎么工作的（别改坏）

- 文件在阿里云 OSS：`oss://everroom-hu/perago/<版本>/`，公开读。
- 页面由 SaaS 服务器的 API 提供：`GET /api/v1/perago-dl/<令牌>/`，实现在 SaaS 仓库 `apps/api/src/dl.controller.ts`（这个文件在另一份代码里，本仓库的发布脚本只依赖它已经上线，不负责部署它）。
- 页面放在服务器 `/home/lighthouse/perago-dl/index.html`，每次发布覆盖。**不同版本的页面共用一个地址**，只展示最新一版的产物；旧版本文件仍在 OSS 上，只是页面上不再列出。
- 之前试过“本机隧道 + 客户端证书”的方案（`dl.perago.vyitec.com` + 本机网关），速度只有几百 KB/s 且依赖本机开机，已经弃用；服务器上的 `dl.perago.vyitec.com` 配置和 `~/.perago-dl/cert.json` 都可以删。

## 复盘

2026-12-01 首次把发布固化成脚本时的踩坑记录（旧源码打包、子模块、磁盘满、隧道限速等）在
[../design/release-postmortem-2026-12-01.zh-CN.md](../design/release-postmortem-2026-12-01.zh-CN.md)。改发布脚本前先看一遍。

## 纪律

- 不改 `apps/desktop/package.json` 的版本号就直接发布同名版本，会覆盖上一轮的产物和页面。要保留旧版就用 `--version` 换一个号。
- 上传 OSS 会覆盖同路径对象；`--skip-upload` 用于先本地核对。
- 发布前确认工作区是干净的（`git status` 为空），产物才和代码对得上。