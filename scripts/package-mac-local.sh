#!/usr/bin/env bash
# 本机打 macOS 安装包。发布不再走 GitHub Actions，所有产物在本机生成。
#
# 用法：
#   scripts/package-mac-local.sh                    # 自动找本机 Developer ID Application 证书签名
#   CSC_IDENTITY="Developer ID Application: ..." scripts/package-mac-local.sh
#   SKIP_SIGN=1 scripts/package-mac-local.sh        # 不签名
#
# 打包参数与 release-desktop.yml 的 macOS 任务一致：arm64，dmg + zip，不发布到任何远端。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

read_package() {
  node -e "const p=require('./apps/desktop/package.json');process.stdout.write(String($1))"
}
# 版本号取自 package.json；要让文件名和 package.json 里的版本一致，自动更新才不会打架。
# 发多个构建时用 PKG_VERSION 指定，另存一份即可。
version="${PKG_VERSION:-$(read_package 'p.version')}"
product="$(read_package 'p.build.productName')"
echo "产品名: $product"
echo "版本:   $version"

# 从 .env 读一行。去掉值两端的引号和行尾注释；同名环境变量已存在时以环境变量为准。
read_dotenv() {
  local name="$1"
  if [[ -n "${!name:-}" ]]; then return 0; fi
  if [[ ! -f .env ]]; then return 1; fi
  local line
  line="$(grep -E "^${name}=" .env | head -1 || true)"
  [[ -z "$line" ]] && return 1
  local value="${line#*=}"
  value="${value%$'\r'}"
  value="$(printf '%s' "$value" | sed -E 's/[[:space:]]+#.*$//')"
  value="$(printf '%s' "$value" | sed -E 's/^"(.*)"$/\1/; s/^\x27(.*)\x27$/\1/')"
  export "${name}=${value}"
}

# 本机签名与公证配置放在 .env.signing（已在 .gitignore 里），不进仓库。
# 有了它，直接跑 ./scripts/package-mac-local.sh 就能出签名并公证的包。
if [[ -f .env.signing ]]; then
  while IFS='=' read -r key value; do
    [[ -z "$key" || "$key" == \#* ]] && continue
    [[ -n "${!key:-}" ]] && continue
    value="${value%$'\r'}"
    value="${value#\"}"; value="${value%\"}"
    export "$key=$value"
  done < <(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' .env.signing)
fi

# 构建期变量：先在 .env 里找，没有就用发布用的默认值。
dotenv_or_default() {
  local name="$1" fallback="$2"
  if ! read_dotenv "$name"; then export "${name}=${fallback}"; fi
}

dotenv_or_default NXCORE_AGENT_RUNTIME pi
# SaaS 地址没有兜底：打出来的包连哪台服务，必须由构建机的 .env 明确指定。
# 缺了直接失败，免得包静默连上别的环境。
dotenv_or_default NXCORE_SAAS_API_URL ""
dotenv_or_default NXCORE_KNOWLEDGE_ROUTER_ENABLED true
dotenv_or_default NXCORE_KNOWLEDGE_INGEST_DEBOUNCE_MS 5000
dotenv_or_default NXCORE_CONNECTOR_POLL_MS 300000
dotenv_or_default NXCORE_INGEST_FILTER_ENABLED true
dotenv_or_default NXCORE_INGEST_FILTER_MODE enforce
dotenv_or_default NXCORE_BROWSER_EXTENSION_STORE_URL https://chromewebstore.google.com/
dotenv_or_default NXCORE_BROWSER_EXTENSION_ID 123456
dotenv_or_default NXCORE_UPDATE_CHANNEL stable
dotenv_or_default NXCORE_UPDATE_FALLBACK_URL https://everroom-hu.oss-cn-beijing.aliyuncs.com/stable/

# 密钥只从 .env 读，不要默认值；缺了直接失败，免得打出连不上服务的包。
missing=()
if [[ -z "${NXCORE_SAAS_API_URL:-}" ]]; then missing+=("NXCORE_SAAS_API_URL"); fi
for name in NXCORE_NANGO_URL NXCORE_NANGO_SECRET NXCORE_NANGO_GMAIL_CONFIG_KEY \
  NXCORE_NANGO_GOOGLE_CLIENT_ID NXCORE_NANGO_GOOGLE_CLIENT_SECRET \
  NXCORE_NANGO_NOTION_CLIENT_ID NXCORE_NANGO_NOTION_CLIENT_SECRET \
  NXCORE_NANGO_OUTLOOK_CLIENT_ID NXCORE_NANGO_OUTLOOK_CLIENT_SECRET \
  NXCORE_NANGO_OUTLOOK_CONFIG_KEY; do
  read_dotenv "$name" || missing+=("$name")
done
if (( ${#missing[@]} )); then
  echo "缺少构建变量：${missing[*]}。先在仓库根的 .env 里补上。" >&2
  exit 1
fi

echo "NXCORE_INGEST_FILTER_MODE=$NXCORE_INGEST_FILTER_MODE"

# 签名身份：优先用显式传入的，否则找本机钥匙串里的 Developer ID Application 证书。
if [[ "${SKIP_SIGN:-0}" == "1" ]]; then
  echo "签名: 跳过"
  export CSC_IDENTITY_AUTO_DISCOVERY=false
elif [[ -n "${CSC_IDENTITY:-}" ]]; then
  echo "签名: $CSC_IDENTITY"
  export CSC_IDENTITY CSC_IDENTITY_AUTO_DISCOVERY=true
else
  found="$(security find-identity -v -p codesigning 2>/dev/null |
    sed -nE 's/^ *[0-9]+\) [0-9A-F]+ "(Developer ID Application: [^"]+)"$/\1/p' | head -1)"
  if [[ -n "$found" ]]; then
    echo "签名: $found"
    export CSC_IDENTITY="$found" CSC_IDENTITY_AUTO_DISCOVERY=true
  else
    echo "签名: 本机没有 Developer ID Application 证书，产出未签名版本。" >&2
    export CSC_IDENTITY_AUTO_DISCOVERY=false
  fi
fi

echo "构建 gateway 与桌面端..."
pnpm build
for script in prepare-lark-cli prepare-ntn prepare-acp-adapters; do
  pnpm --filter @nxcore/desktop exec node "scripts/${script}.mjs"
done
pnpm --filter @nxcore/desktop exec node scripts/generate-packaged-env.mjs

echo "打包..."
rm -rf release
# 本机缓存里已有对应版本的 Electron 运行时就直接用，避免每次重新下载。
electron_version="$(node -p "require('./apps/desktop/node_modules/electron/package.json').version")"
electron_dist=""
for candidate in "$HOME"/Library/Caches/electron/*/electron-v"$electron_version"-darwin-arm64.zip; do
  if [[ -f "$candidate" ]]; then electron_dist="$candidate"; fi
done
extra_args=()
if [[ -n "$electron_dist" ]]; then
  echo "Electron 运行时: $electron_dist"
  extra_args+=(--config.electronDist="$electron_dist")
fi
pnpm --filter @nxcore/desktop exec electron-builder --mac dmg zip --arm64 --publish never \
  "${extra_args[@]}" \
  --config.mac.artifactName="\${productName}-${version}-\${arch}.\${ext}"

echo
# ── 签名与公证 ──
# 环境变量：
#   CSC_CERT_P12 / CSC_CERT_PASSWORD  证书文件与密码；给了就导入临时钥匙串，用完删掉
#   CSC_IDENTITY                      证书名；不给我就从本机钥匙串里找 Developer ID
#   NOTARY_KEY / NOTARY_KEY_ID / NOTARY_ISSUER  公证凭据；不全就只签名不公证
# 什么都给不出就出未签名包。
import_certificate_if_given() {
  if [[ -z "${CSC_CERT_P12:-}" ]]; then return 0; fi
  [[ -f "$CSC_CERT_P12" ]] || { echo "找不到证书文件：$CSC_CERT_P12" >&2; exit 1; }
  [[ -n "${CSC_CERT_PASSWORD:-}" ]] || { echo "证书文件需要 CSC_CERT_PASSWORD。" >&2; exit 1; }
  SIGNING_KEYCHAIN="$(mktemp -d)/signing.keychain-db"
  security create-keychain -p perago "$SIGNING_KEYCHAIN"
  security set-keychain-settings -lut 21600 "$SIGNING_KEYCHAIN"
  security unlock-keychain -p perago "$SIGNING_KEYCHAIN"
  security import "$CSC_CERT_P12" -k "$SIGNING_KEYCHAIN" -P "$CSC_CERT_PASSWORD" \
    -T /usr/bin/codesign -T /usr/bin/security >/dev/null
  security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k perago "$SIGNING_KEYCHAIN" >/dev/null 2>&1
  # 临时钥匙串放在最前面，签名时优先用它
  security list-keychains -d user -s "$SIGNING_KEYCHAIN" $(security list-keychains -d user | tr -d '"' | tr '\n' ' ') 2>/dev/null
  export CSC_IDENTITY="${CSC_IDENTITY:-$(security find-identity -v -p codesigning "$SIGNING_KEYCHAIN" | \
    sed -nE 's/^ *[0-9]+\) [0-9A-F]+ "(Developer ID Application: [^"]+)"$/\1/p' | head -1)}"
  export CSC_KEYCHAIN="$SIGNING_KEYCHAIN"
}

cleanup_certificate() {
  if [[ -n "${SIGNING_KEYCHAIN:-}" ]]; then
    local original
    original="$(security list-keychains -d user | tr -d '"' | tr '\n' ' ' | sed "s|$SIGNING_KEYCHAIN||")"
    security list-keychains -d user -s $original 2>/dev/null
    security delete-keychain "$SIGNING_KEYCHAIN" 2>/dev/null
    rm -rf "$(dirname "$SIGNING_KEYCHAIN")"
  fi
}

# 逐层签名：--deep 覆盖不到嵌套很深的 .node/.dylib，公证会逐个报未签名或无时间戳。
# 顺序必须由内到外：先独立二进制，再 .framework 和 helper .app，最后外层主程序。
sign_bundle() {
  local app="$1"
  local inherit_ent="apps/desktop/build/entitlements.mac.inherit.plist"
  local main_ent="apps/desktop/build/entitlements.mac.release.plist"
  # macOS 自带 bash 3.2：set -u 下展开空数组会报 unbound variable。
  # 形式参数用字符串拼好，kc_args 要么是空串、要么是 "--keychain <路径>"。
  local kc_args=""
  if [[ -n "${CSC_KEYCHAIN:-}" ]]; then kc_args="--keychain $CSC_KEYCHAIN"; fi

  # 1. 所有 Mach-O 独立文件，深的先签
  find "$app" -type f \( -perm -u+x -o -name '*.node' -o -name '*.dylib' -o -name '*.so' \) \
    | while IFS= read -r f; do file -b "$f" 2>/dev/null | grep -q 'Mach-O' && echo "$f"; done \
    | grep -v '/Contents/MacOS/' \
    | awk -F/ '{print NF"\t"$0}' | sort -rn | cut -f2- \
    | while IFS= read -r f; do
        codesign --force --options runtime --timestamp \
          --entitlements "$inherit_ent" $kc_args --sign "$CSC_IDENTITY" "$f" || exit 1
      done

  # 2. framework 与 helper app，深的先签
  find "$app/Contents/Frameworks" \( -name '*.framework' -o -name '*.app' \) 2>/dev/null \
    | awk -F/ '{print NF"\t"$0}' | sort -rn | cut -f2- \
    | while IFS= read -r b; do
        if [[ "$b" == *.app ]]; then
          codesign --force --options runtime --timestamp --entitlements "$inherit_ent" \
            $kc_args --sign "$CSC_IDENTITY" "$b" || exit 1
        else
          codesign --force --options runtime --timestamp \
            $kc_args --sign "$CSC_IDENTITY" "$b" || exit 1
        fi
      done

  # 3. 外层主程序
  codesign --force --options runtime --timestamp --entitlements "$main_ent" \
    $kc_args --sign "$CSC_IDENTITY" "$app"
}

# 签名后核对主程序确实带上了 JIT 权限。electronDist 调 codesign 时不带 --entitlements，
# 漏了 allow-jit 的包启动即崩（V8 CodeRange 分配失败）。
assert_entitlements() {
  local app="$1"
  local got
  got="$(codesign -d --entitlements :- "$app" 2>/dev/null | grep -c 'com.apple.security.cs.allow-jit' || true)"
  [[ "$got" -ge 1 ]] || { echo "错误：$app 的主程序没有 com.apple.security.cs.allow-jit 权限，打出来的包会启动崩溃。" >&2; exit 1; }
}

notarize_if_configured() {
  local app_path
  app_path="$(ls -d release/mac-arm64/*.app 2>/dev/null | head -1)"
  if [[ -z "$app_path" ]]; then
    echo "跳过签名公证：没有找到 app。"
    return 0
  fi
  if [[ -z "${CSC_IDENTITY:-}" ]]; then
    echo "跳过签名公证：没有可用的 Developer ID 证书。"
    return 0
  fi

  # 不管走不走公证，都必须重新签名并带上 entitlements：electron-builder 用 electronDist
  # 调 codesign 时不带 --entitlements，包里的 app 会缺 allow-jit，启动时 V8 报
  # "Fatal process out of memory: Failed to reserve virtual memory for CodeRange"。
  echo "签名 $app_path"
  sign_bundle "$app_path"
  assert_entitlements "$app_path"
  codesign --verify --deep --strict --verbose=2 "$app_path"

  if [[ -z "${NOTARY_KEY:-}" || -z "${NOTARY_KEY_ID:-}" || -z "${NOTARY_ISSUER:-}" ]]; then
    echo "签名完成，但跳过公证：NOTARY_KEY / NOTARY_KEY_ID / NOTARY_ISSUER 不全。"
    return 0
  fi

  local zip_path="release/notarize-${product}-${version}.zip"
  ditto -c -k --keepParent "$app_path" "$zip_path"
  echo "提交公证..."
  xcrun notarytool submit "$zip_path" \
    --key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
  xcrun stapler staple "$app_path"
  rm -f "$zip_path"

  # 重新打成带公证票据的 dmg / zip。
  # 用 app 的父目录做工作目录，并显式指定输出目录，避免 electron-builder 到 apps/desktop 下找文件。
  # app_path 是相对路径，切到别的工作目录前先转成绝对路径，否则 dmgbuild 找不到 app。
  local out_dir; out_dir="$(pwd)/release"
  local abs_app; abs_app="$(cd "$(dirname "$app_path")" && pwd)/$(basename "$app_path")"
  rm -f release/*.dmg release/*.zip release/*.blockmap
  ( cd "$(dirname "$abs_app")" && pnpm --filter @nxcore/desktop exec electron-builder \
      --mac dmg zip --arm64 --publish never \
      --prepackaged "$abs_app" \
      --config.directories.output="$out_dir" )
}

import_certificate_if_given
notarize_if_configured
cleanup_certificate

echo "产物："
ls -lh release/*.dmg release/*.zip 2>/dev/null || true