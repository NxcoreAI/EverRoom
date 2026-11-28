# 本机打签名并公证的 macOS 包

发布不再走 GitHub Actions，签名和公证都在本机做。

## 需要准备什么

1. **签名证书**：Developer ID Application 证书（团队 `SS33VDS3A4`），导入本机钥匙串。
   从苹果开发者后台导出 `.p12` 时记下密码。
   导入命令：

   ```bash
   security import devid.p12 -k ~/Library/Keychains/login.keychain-db -P '<p12 密码>' -T /usr/bin/codesign
   ```

   导入后用 `security find-identity -v -p codesigning` 确认能看到
   `Developer ID Application: Guangzhou Vyi Technology Co., Ltd (SS33VDS3A4)`。

2. **公证凭据**：苹果 API 密钥（`.p8` 文件）、密钥编号、发行方编号。
   现在用的是：

   | 项 | 值 |
   | --- | --- |
   | 密钥文件 | `AuthKey_<KeyID>.p8`，放在本机任意位置 |
   | 密钥编号（Key ID） | `H89JG247G6` |
   | 发行方编号（Issuer） | `68e9a314-bc22-4ad0-b096-314b37f4d5d2` |

   这三项已经验证可用（`notarytool history` 能读到历史提交）。

3. **一次性把公证凭据存进钥匙串**（可选，省得每次传参）：

   ```bash
   xcrun notarytool store-credentials everroom-notary \
     --key AuthKey.p8 --key-id H89JG247G6 --issuer 68e9a314-bc22-4ad0-b096-314b37f4d5d2
   ```

   用 `--keychain-profile` 时把脚本里的三个 `NOTARY_*` 换成 `notarytool submit --keychain-profile everroom-notary`。

## 一条命令出包（直接给证书文件）

```bash
CSC_CERT_P12=~/Downloads/appl.p12 \
CSC_CERT_PASSWORD=123456 \
NOTARY_KEY=~/build-everroomfa/certs/AuthKey.p8 \
NOTARY_KEY_ID=H89JG247G6 \
NOTARY_ISSUER=68e9a314-bc22-4ad0-b096-314b37f4d5d2 \
./scripts/package-mac-local.sh
```

脚本会把证书导入临时钥匙串，签完自动删掉，本机不留下证书副本。

## 一条命令出包（证书已在钥匙串里）

在 FA 分支的工作树里执行：

```bash
CSC_IDENTITY="Developer ID Application: Guangzhou Vyi Technology Co., Ltd (SS33VDS3A4)" \
NOTARY_KEY=/path/to/AuthKey.p8 \
NOTARY_KEY_ID=H89JG247G6 \
NOTARY_ISSUER=68e9a314-bc22-4ad0-b096-314b37f4d5d2 \
./scripts/package-mac-local.sh
```

脚本会依次做：

1. 装变量、构建 gateway 和桌面端（复用本机 Electron 缓存，不重新下载）。
2. electron-builder 打 arm64 的 dmg 和 zip。
3. 有证书时用 `codesign --options runtime --timestamp` 签名并校验。
4. 有三项公证凭据时打临时 zip，提交公证并等结果，再把公证票据 staple 进 app。
5. 用公证过的 app 重新生成 dmg 和 zip。

不设 `CSC_IDENTITY` 就出未签名包；设了证书但没设公证变量就只签名不公证。

## 手动补做公证

脚本跑完仍想单独公证时：

```bash
ditto -c -k --keepParent "release/mac-arm64/Perago.app" Perago-notarize.zip
xcrun notarytool submit Perago-notarize.zip \
  --key AuthKey.p8 --key-id H89JG247G6 --issuer 68e9a314-bc22-4ad0-b096-314b37f4d5d2 --wait
xcrun stapler staple "release/mac-arm64/Perago.app"
xcrun stapler validate "release/mac-arm64/Perago.app"
```

## 验证

```bash
codesign -dv --verbose=2 release/mac-arm64/Perago.app     # Authority 应是 Developer ID Application
spctl -a -vvv release/mac-arm64/Perago.app                 # 应输出 accepted，source=Notarized Developer ID
xcrun stapler validate release/mac-arm64/Perago.app        # 应输出 The validate action worked
```

## 注意

- 公证只对 zip、dmg、pkg 这类容器提交，不接受单独的 `.app`。
- 公证要求 app 开了 hardened runtime，且所有签名都带安全时间戳；脚本已经处理。
- 忘记签名的包公证会被拒，报「The signature of the binary is invalid」。
- 证书过期时间：这份 Developer ID Application 到期日是 2031-08-28。

## 公证被拒时怎么查

```bash
xcrun notarytool log <提交 ID> --key AuthKey.p8 --key-id H89JG247G6 \
  --issuer 68e9a314-bc22-4ad0-b096-314b37f4d5d2
```

常见问题都在 `issues` 里，按路径逐条列出。最常见的是「The binary is not signed」或
「The signature does not include a secure timestamp」，对象通常是 `acp-adapters` 里
嵌套很深的 `.node` 原生模块。`codesign --deep` 覆盖不到这些文件，脚本里的
`sign_bundle` 会逐个签名。

注意：包里 `better-sqlite3/prebuilds` 下的 linux/windows `.node` 不是 Mach-O，
公证不检查，不需要签名。

## 已完成的一次真实构建（2026-11-28）

1. 证书来自 `~/Downloads/appl.p12`（密码 123456），导入临时钥匙串 `~/build-everroomfa/certs/signing.keychain-db`。
2. 第一次公证被拒（34 个嵌套 `.node` 未签名），改用逐文件签名后通过。
3. 公证提交 ID `6a0846a6-b22f-4408-bb38-1d7461acd88e`，状态 Accepted。
4. staple 后 `spctl` 输出 `accepted`、`source=Notarized Developer ID`。
5. 产物：`release/Perago-0.1.9-arm64.dmg`（667M）和 `.zip`（673M）；从 dmg 安装出来的应用实测能启动。

以后再出包，把上面「一条命令出包（直接给证书文件）」那条命令原样跑一遍即可。

## 最短用法（配置一次，之后一条命令）

把下面几行写进仓库根目录的 `.env.signing`（这个文件已被 `.gitignore` 忽略，不进仓库）：

```text
CSC_CERT_P12=/Users/<你>/Downloads/appl.p12
CSC_CERT_PASSWORD=<p12 密码>
NOTARY_KEY=/Users/<你>/build-everroomfa/certs/AuthKey.p8
NOTARY_KEY_ID=H89JG247G6
NOTARY_ISSUER=68e9a314-bc22-4ad0-b096-314b37f4d5d2
```

之后在 FA 分支的工作树里只要：

```bash
./scripts/package-mac-local.sh
```

脚本自动读取上面的配置，构建、逐文件签名、提交公证、钉票据、重出 dmg 和 zip。
版本号默认带上北京时间戳，同一天多次打包不会互相覆盖；要固定版本就加 `PKG_VERSION=0.1.9`。
