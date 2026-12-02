#!/usr/bin/env bash
# 谦恒资本 HKirin（原名 Perago）桌面端一键发布：mac 打包签名公证 → Windows 交叉打包 → 校验 → 上传阿里云 OSS → 更新服务器上的下载页。
# 给 agent 看的使用说明在 docs/standards/desktop-release.md，先读那份再改这里。
#
# 用法（在仓库根目录跑）：
#   scripts/release-desktop-local.sh                  # 用 apps/desktop/package.json 里的版本号
#   scripts/release-desktop-local.sh --version 0.2.0  # 指定版本号（只影响产物文件名，不改 package.json）
#   scripts/release-desktop-local.sh --skip-mac       # 只打 Windows
#   scripts/release-desktop-local.sh --skip-win       # 只打 mac
#   scripts/release-desktop-local.sh --skip-upload    # 只在本地产物，不上传、不发布
#   scripts/release-desktop-local.sh --reuse-mac      # 直接用构建目录里刚打好的 mac 产物（跳过 mac 重新打包）
#   scripts/release-desktop-local.sh --reuse-win      # 同上，用构建目录里刚打好的 Windows 产物
#
# 环境变量（放 .env.release，一行一个 KEY=VALUE，不进仓库；已有的环境变量优先）：
#   OSS_ENDPOINT / OSS_BUCKET / OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET   阿里云 OSS
#   PERAGO_DEPLOY_HOST    SaaS 服务器 ssh 目标，默认 root@1.14.183.242
#   PERAGO_DL_TOKEN       下载页令牌，默认 d7k2m9x4q1p8（和服务器 dl.controller.ts 里的 TOKEN 一致）
#   PERAGO_DL_PUBLIC_BASE 下载页对外地址，默认 https://api.perago.vyitec.com/api/v1/perago-dl
#
# mac 签名公证读 .env.signing（CSC_CERT_P12 / CSC_CERT_PASSWORD / NOTARY_KEY / NOTARY_KEY_ID / NOTARY_ISSUER），
# 没有就出未签名包。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

log() { printf '\n=== %s ===\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }
read_package() { node -e "const p=require('./apps/desktop/package.json');process.stdout.write(String($1))"; }

if [[ -f .env.release ]]; then
  while IFS='=' read -r key value; do
    [[ -z "$key" || "$key" == \#* ]] && continue
    [[ -n "${!key:-}" ]] && continue
    value="${value%$'\r'}"; value="${value#\"}"; value="${value%\"}"
    export "$key=$value"
  done < <(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' .env.release)
fi

skip_mac=0; skip_win=0; skip_upload=0; reuse_mac=0; reuse_win=0; version=""
built_mac=0; built_win=0
while (($#)); do
  case "$1" in
    --version) version="${2:?--version 后面要版本号}"; shift 2 ;;
    --skip-mac) skip_mac=1; shift ;;
    --skip-win) skip_win=1; shift ;;
    --skip-upload) skip_upload=1; shift ;;
    --reuse-mac) reuse_mac=1; shift ;;
    --reuse-win) reuse_win=1; shift ;;
    -h|--help) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "不认识的参数：$1" ;;
  esac
done

product="$(read_package 'p.build.productName || p.productName')"
package_version="$(read_package 'p.version')"
version="${version:-$package_version}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "版本号看起来不对：$version"
deploy_host="${PERAGO_DEPLOY_HOST:-root@1.14.183.242}"
dl_base="${PERAGO_DL_PUBLIC_BASE:-https://api.perago.vyitec.com/api/v1/perago-dl}"
dl_token="${PERAGO_DL_TOKEN:-d7k2m9x4q1p8}"
build_root="${PERAGO_BUILD_ROOT:-$HOME/build-everroomfa}"
mac_dir="$build_root/fa"
win_dir="$build_root/win"
stage="$build_root/release-$product-$version"

echo "产品：$product"
echo "版本：$version（package.json 是 $package_version）"
echo "构建：$mac_dir 与 $win_dir；产物收在 $stage"

# ── 1. 构建目录同步（只同步源码；依赖装在构建目录里，版本变了要手动 pnpm install） ──
sync_tree() {
  local dest="$1"
  if [[ ! -d "$dest/apps/desktop" ]]; then
    die "构建目录没准备好：$dest（见 docs/standards/desktop-release.md 的“准备一次”一节）"
  fi
  rsync -a --delete \
    --exclude node_modules --exclude release --exclude out --exclude dist \
    --exclude .git --exclude .env --exclude .env.signing --exclude .env.release \
    --exclude release-local --exclude .claude --exclude .win-native \
    --exclude 'apps/desktop/vendor/genoffice' --exclude 'apps/desktop/vendor' \
    "$repo_root/" "$dest/"
}

log "同步源码到构建目录"
sync_tree "$mac_dir"
sync_tree "$win_dir"
# 子模块（genoffice）：构建目录里放一份独立 git 仓库（prepare-genoffice-runtime 要 git rev-parse HEAD）。
# 同步文件时不动它自己的 .git 和 node_modules。
if [[ -d "$repo_root/apps/desktop/vendor/genoffice" ]]; then
  sub_commit="$(git -C "$repo_root/apps/desktop/vendor/genoffice" rev-parse HEAD)"
  for dest in "$mac_dir" "$win_dir"; do
    target="$dest/apps/desktop/vendor/genoffice"
    if [[ ! -d "$target/.git" ]]; then
      mkdir -p "$(dirname "$target")"
      rm -rf "$target"
      git clone --quiet --shared "$repo_root/apps/desktop/vendor/genoffice" "$target" \
        || die "克隆 genoffice 子模块到构建目录失败：$target"
    fi
    git -C "$target" fetch -q origin 2>/dev/null || true
    git -C "$target" checkout -q "$sub_commit" \
      || die "genoffice 子模块切到 $sub_commit 失败（先在构建目录里 pnpm install）"
    rsync -a --delete --exclude .git --exclude node_modules --exclude '*/node_modules' \
      "$repo_root/apps/desktop/vendor/genoffice/" "$target/"
  done
fi

# ── 2. macOS：编译、打包、逐层签名、公证、重打成带票据的 dmg/zip ──
if (( ! skip_mac )) && (( reuse_mac )); then
  log "复用已打好的 macOS 产物（--reuse-mac）"
  built_mac=1
  app_dir="$(ls -d "$mac_dir"/release/mac-arm64/*.app 2>/dev/null | head -1)"
  [[ -n "$app_dir" ]] || die "--reuse-mac 但 $mac_dir/release/mac-arm64 里没有 .app"
  echo "app 时间：$(stat -f '%Sm' "$app_dir")"
elif (( ! skip_mac )); then
  log "macOS 打包（签名 + 公证）"
  built_mac=1
  # 仓库根没有 .env 时沿用构建目录里已有的（构建目录是长期存在的，只需要准备一次）。
  if [[ -f "$repo_root/.env" ]]; then cp -f "$repo_root/.env" "$mac_dir/.env"; fi
  if [[ -f "$repo_root/.env.signing" ]]; then cp -f "$repo_root/.env.signing" "$mac_dir/.env.signing"; fi
  [[ -f "$mac_dir/.env" ]] || die "缺 $mac_dir/.env：打包要写进包里的环境变量（见 docs/standards/desktop-release.md）"
  # 产物名里的版本：只有显式指定时才传 PKG_VERSION。
  if [[ "$version" != "$package_version" ]]; then
    ( cd "$mac_dir" && PKG_VERSION="$version" ./scripts/package-mac-local.sh )
  else
    ( cd "$mac_dir" && ./scripts/package-mac-local.sh )
  fi
  app_dir="$(ls -d "$mac_dir"/release/mac-arm64/*.app 2>/dev/null | head -1)"
  [[ -n "$app_dir" ]] || die "macOS 打包完没找到 .app"
  dmg="$mac_dir/release/$product-$version-arm64.dmg"
  zipf="$mac_dir/release/$product-$version-arm64.zip"
  # 公证后的重打包步骤偶尔会被系统缺 zip/dmgbuild 卡住；缺哪个就当场用已公证并 staple 过的 app 补打。
  # hdiutil 默认按 zlib-level=1 压缩，与 electron-builder 正常打出的 dmg 相比会大 140MB 左右，所以必须显式指定 9。
  if [[ ! -f "$dmg" || "$dmg" -ot "$app_dir" ]]; then
    log "补打 dmg（用已公证的 app）"
    rm -rf "$mac_dir/release/.dmg-src" && mkdir "$mac_dir/release/.dmg-src"
    cp -a "$app_dir" "$mac_dir/release/.dmg-src/" && ln -s /Applications "$mac_dir/release/.dmg-src/Applications"
    hdiutil create -volname "$product" -srcfolder "$mac_dir/release/.dmg-src" -fs HFS+ \
      -imagekey zlib-level=9 -ov -format UDZO "$dmg" >/dev/null
    rm -rf "$mac_dir/release/.dmg-src"
  fi
  if [[ ! -f "$zipf" || "$zipf" -ot "$app_dir" ]]; then
    log "补打 zip（用已公证的 app）"
    rm -f "$zipf" && ditto -c -k --sequesterRsrc --keepParent "$app_dir" "$zipf"
  fi
fi

# ── 3. Windows：交叉编译 + 免安装 + 安装包 ──
win_desktop="$win_dir/apps/desktop"
if (( ! skip_win )) && (( reuse_win )); then
  log "复用已打好的 Windows 产物（--reuse-win）"
  built_win=1
  [[ -f "$win_desktop/dist/$product Setup $version.exe" ]] || die "--reuse-win 但 $win_desktop/dist 里没有安装包"
elif (( ! skip_win )); then
  log "Windows 交叉打包"
  built_win=1
  win_gateway="$win_dir/apps/gateway"
  native="$win_dir/.win-native/node_modules"
  [[ -d "$native" ]] || die "缺 $native：先按 docs/standards/desktop-release.md 准备 Windows 原生模块"
  # 3.1 原生模块换 win32-x64：canvas 进网关 dist，其余进桌面端 node_modules
  mkdir -p "$win_gateway/dist/node_modules/@napi-rs" "$win_desktop/node_modules"
  rm -rf "$win_gateway/dist/node_modules/@napi-rs/canvas-win32-x64-msvc" "$win_gateway/dist/node_modules/@napi-rs/canvas-darwin-arm64"
  cp -R "$native/@napi-rs/canvas-win32-x64-msvc" "$win_gateway/dist/node_modules/@napi-rs/"
  for m in "@napi-rs/keyring-win32-x64-msvc" "@mariozechner/clipboard-win32-x64-msvc" "@node-rs/jieba-win32-x64-msvc" "@esbuild/win32-x64" "sqlite-vec-windows-x64"; do
    mkdir -p "$win_desktop/node_modules/$(dirname "$m")"
    rm -rf "$win_desktop/node_modules/$m"
    cp -R "$native/$m" "$win_desktop/node_modules/$m"
  done
  # 3.1b tmeet 的 Windows 可执行文件（跨平台打包时从 node_modules 里取）
  tmeet_exe="$(ls "$win_dir"/node_modules/.pnpm/@tencentcloud+tmeet@*/node_modules/@tencentcloud/tmeet/dist/tmeet-Windows-x86_64.exe 2>/dev/null | head -1)"
  [[ -n "$tmeet_exe" ]] || die "找不到 Windows 版 tmeet：先在该构建目录 pnpm install"
  mkdir -p "$win_desktop/build/tmeet/win32-x64"
  cp -f "$tmeet_exe" "$win_desktop/build/tmeet/win32-x64/"
  rm -rf "$win_desktop/build/tmeet/darwin-arm64" "$win_desktop/build/tmeet/darwin-x64"

  # 3.2 编译
  ( cd "$win_gateway" && ./node_modules/.bin/tsup && node scripts/copy-migrations.mjs >/dev/null )
  ( cd "$win_desktop" && ./node_modules/.bin/electron-vite build >/dev/null \
      && for s in prepare-open-connector prepare-oo-cli prepare-lark-cli prepare-ntn prepare-acp-adapters; do node "scripts/$s.mjs" >/dev/null; done )
  # 3.3 打包变量 + Windows 专属整理
  set -a; . "$mac_dir/.env"; set +a
  export NXCORE_BROWSER_EXTENSION_STORE_URL="${NXCORE_BROWSER_EXTENSION_STORE_URL:-https://chromewebstore.google.com/}"
  export NXCORE_BROWSER_EXTENSION_ID="${NXCORE_BROWSER_EXTENSION_ID:-123456}"
  ( cd "$win_desktop" && node scripts/generate-packaged-env.mjs >/dev/null )
  ( cd "$win_dir" && node "$repo_root/scripts/win-prep.mjs" | tail -2 )
  # 3.4 electron-builder：临时换一份它能解析的 package.json，打完还原
  cp "$win_desktop/package.json" "$win_desktop/package.json.buildbak"
  VERSION="$version" PRODUCT="$product" DESKTOP="$win_desktop" node -e "
    const fs=require('fs');
    const src=JSON.parse(fs.readFileSync(process.env.DESKTOP+'/package.json.buildbak','utf8'));
    const deps={...src.dependencies};
    delete deps['@tencentdb-agent-memory/memory-tencentdb-v2'];
    delete deps['@tencentdb-agent-memory/knowledge-service'];
    fs.writeFileSync(process.env.DESKTOP+'/package.json', JSON.stringify({
      name:'@nxcore/desktop', productName:process.env.PRODUCT, version:process.env.VERSION, private:true, type:'module',
      main:'./out/main/index.js', dependencies:deps }),null,2);
  "
  electron_ver="$(node -p "require('$win_desktop/node_modules/electron/package.json').version")"
  electron_zip=""
  for c in "$build_root/electron-dist/electron-v$electron_ver-win32-x64.zip" "$build_root/electron-dist/electron-$electron_ver-win32-x64.zip"; do
    if [[ -f "$c" ]]; then electron_zip="$c"; fi
  done
  [[ -n "$electron_zip" ]] || die "缺 Windows 的 Electron 运行时：$build_root/electron-dist/electron-v$electron_ver-win32-x64.zip"
  trap 'mv -f "$win_desktop/package.json.buildbak" "$win_desktop/package.json" 2>/dev/null || true' EXIT
  # 安装包（NSIS）与免安装版分两次打：项目配置的 win.target 只有 nsis。
  eb_args=(--x64 --publish never --config.npmRebuild=false --config.win.signExecutable=false --config.electronDist="$electron_zip")
  ( cd "$win_desktop" && rm -rf dist \
      && ./node_modules/.bin/electron-builder --win nsis "${eb_args[@]}" >/dev/null \
      && ./node_modules/.bin/electron-builder --win portable "${eb_args[@]}" >/dev/null )
  mv -f "$win_desktop/package.json.buildbak" "$win_desktop/package.json"
  trap - EXIT
  ( cd "$win_desktop/dist" \
      && cp "$product Setup $version.exe" "$product-$version-windows-x64.exe" \
      && cp "$product $version.exe" "$product-$version-windows-x64-portable.exe" \
      && rm -f "$product-$version-windows-x64-portable.zip" \
      && zip -qr -y "$product-$version-windows-x64-portable.zip" win-unpacked -x "*/__MACOSX/*" "*.DS_Store" "*/._*" )
fi

# ── 4. 收产物、算校验和 ──
log "收产物"
# 本机只保留这一轮的产物目录：每轮约 2.5GB，不清理会一直累积。
for old_stage in "$build_root"/release-"$product"-*; do
  [[ -d "$old_stage" && "$old_stage" != "$stage" ]] && rm -rf "$old_stage"
done
rm -rf "$stage"; mkdir -p "$stage"
for f in "$product-$version-arm64.dmg" "$product-$version-arm64.zip" \
         "$product-$version-windows-x64.exe" "$product-$version-windows-x64-portable.exe" "$product-$version-windows-x64-portable.zip"; do
  case "$f" in
    *arm64*) (( built_mac )) || continue; src="$mac_dir/release/$f" ;;
    *) (( built_win )) || continue; src="$win_desktop/dist/$f" ;;
  esac
  [[ -f "$src" ]] && cp "$src" "$stage/"
done
[[ -n "$(ls "$stage" 2>/dev/null)" ]] || die "没有任何产物"
( cd "$stage" && shasum -a 256 * > SHA256SUMS.txt )
ls -lh "$stage" | awk 'NR>1 {print $5"\t"$9}'

# ── 5. mac 签名与公证票据核对 ──
if [[ -f "$stage/$product-$version-arm64.dmg" ]]; then
  log "核对 macOS 包"
  hdiutil verify "$stage/$product-$version-arm64.dmg" >/dev/null && echo "dmg 校验和有效"
  mount_point="$(mktemp -d)"
  if hdiutil attach -nobrowse -readonly -mountpoint "$mount_point" "$stage/$product-$version-arm64.dmg" >/dev/null 2>&1; then
    spctl -a -vv "$mount_point/$product.app" 2>&1 | sed -n '1,2p' || echo "提示：系统准入检查没过（多半是没配签名）"
    if xcrun stapler validate "$mount_point/$product.app" >/dev/null 2>&1; then echo "公证票据有效"; else echo "提示：app 没有公证票据（多半是没配 .env.signing）"; fi
    hdiutil detach "$mount_point" >/dev/null 2>&1 || true
  fi
  rmdir "$mount_point" 2>/dev/null || true
fi

if (( skip_upload )); then
  log "跳过上传（--skip-upload）"; echo "产物在：$stage"; exit 0
fi

# ── 6. 上传阿里云 OSS ──
: "${OSS_ENDPOINT:?缺少 OSS_ENDPOINT（例：oss-cn-beijing.aliyuncs.com）}"
: "${OSS_BUCKET:?缺少 OSS_BUCKET（例：everroom-hu）}"
: "${OSS_ACCESS_KEY_ID:?缺少 OSS_ACCESS_KEY_ID（写进 .env.release）}"
: "${OSS_ACCESS_KEY_SECRET:?缺少 OSS_ACCESS_KEY_SECRET（写进 .env.release）}"
log "上传到 oss://$OSS_BUCKET/perago/$version/"
# 先传到服务器，再在服务器上用 ossutil 传 OSS：服务器上 ossutil 是现成的，且离 OSS 更近。
remote_dir="/tmp/perago-upload-$version"
stage_kb=$(du -sk "$stage" | awk '{print $1}')
ssh -o BatchMode=yes "$deploy_host" "rm -rf /tmp/perago-upload-*; avail_kb=\$(df --output=avail -k /tmp | tail -1); \
  [ \"\$avail_kb\" -gt $((stage_kb + 524288)) ] || { echo \"服务器 /tmp 空间不够：需要约 $((stage_kb/1024))MB，剩余 \$((avail_kb/1024))MB\" >&2; exit 1; }; \
  mkdir -p $remote_dir" || die "服务器空间检查没过：先清理服务器磁盘（df -h /）再发布；磁盘满会让 Postgres 起不来、API 502"
trap 'ssh -o BatchMode=yes "$deploy_host" "rm -rf $remote_dir" >/dev/null 2>&1 || true' EXIT
rsync -az --exclude index.html "$stage/" "$deploy_host:$remote_dir/"
env_file="$(mktemp)"
umask 077
printf 'OSS_ENDPOINT=%s\nOSS_BUCKET=%s\nOSS_ACCESS_KEY_ID=%s\nOSS_ACCESS_KEY_SECRET=%s\n' \
  "$OSS_ENDPOINT" "$OSS_BUCKET" "$OSS_ACCESS_KEY_ID" "$OSS_ACCESS_KEY_SECRET" > "$env_file"
scp -o BatchMode=yes -q "$env_file" "$deploy_host:$remote_dir/.ossenv"
rm -f "$env_file"
ssh -o BatchMode=yes "$deploy_host" "set -a; . $remote_dir/.ossenv; set +a; \
  if ! command -v ossutil64 >/dev/null 2>&1; then curl -fsSL -o /usr/local/bin/ossutil64 https://gosspublic.alicdn.com/ossutil/1.7.18/ossutil64 && chmod +x /usr/local/bin/ossutil64; fi; \
  ossutil64 cp $remote_dir/ oss://\$OSS_BUCKET/perago/$version/ -r -f -e \$OSS_ENDPOINT -i \$OSS_ACCESS_KEY_ID -k \$OSS_ACCESS_KEY_SECRET >/dev/null \
  && rm -rf $remote_dir && echo 服务器上传完成"
trap - EXIT

# ── 7. 生成下载页并发布到 SaaS 服务器 ──
log "发布下载页"
dl_dir="/home/lighthouse/perago-dl"
oss_public_base="https://$OSS_BUCKET.$OSS_ENDPOINT/perago/$version"
VERSION="$version" PRODUCT="$product" OSSBASE="$oss_public_base" OUT="$stage/index.html" node scripts/render-download-page.mjs
ssh -o BatchMode=yes "$deploy_host" "mkdir -p $dl_dir && printf '$product 下载页。文件在阿里云 OSS；不同版本的页面互相覆盖。\n' > $dl_dir/README.txt"
scp -o BatchMode=yes -q "$stage/index.html" "$deploy_host:$dl_dir/index.html"
scp -o BatchMode=yes -q "$stage/SHA256SUMS.txt" "$deploy_host:$dl_dir/SHA256SUMS.txt"
ssh -o BatchMode=yes -q "$deploy_host" "systemctl restart everroom-fa-api.service >/dev/null; \
  for i in \$(seq 1 30); do \
    code=\$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4110/api/v1/perago-dl/$dl_token/ || true); \
    [ \"\$code\" = 200 ] && { echo \"下载页状态：200\"; exit 0; }; \
    sleep 2; \
  done; \
  echo 下载页没有就绪，看 journalctl -u everroom-fa-api -n 50; exit 1"

# ── 8. 清理旧版本：每个版本在 OSS 上约占 2GB，默认每次发布后删掉不是当前版本的目录 ──
# 下载页永远只指向当前版本，删旧版本不影响下载。
# 对象存储不会自己释放旧版本，不清就会一直累积。要保留旧版本时设 PERAGO_PURGE_OLD_RELEASES=0。
if [[ "${PERAGO_PURGE_OLD_RELEASES:-1}" != 0 ]]; then
  log "清理 OSS 上的旧版本（保留 $version）"
  oss_env="$(mktemp)"
  umask 077
  printf 'OSS_ENDPOINT=%s\nOSS_BUCKET=%s\nOSS_ACCESS_KEY_ID=%s\nOSS_ACCESS_KEY_SECRET=%s\n' \
    "$OSS_ENDPOINT" "$OSS_BUCKET" "$OSS_ACCESS_KEY_ID" "$OSS_ACCESS_KEY_SECRET" > "$oss_env"
  scp -o BatchMode=yes -q "$oss_env" "$deploy_host:/tmp/perago-ossenv"
  rm -f "$oss_env"
  ssh -o BatchMode=yes "$deploy_host" "set -a; . /tmp/perago-ossenv; set +a; rm -f /tmp/perago-ossenv; \
    ossutil64 ls oss://\$OSS_BUCKET/perago/ -d -e \$OSS_ENDPOINT -i \$OSS_ACCESS_KEY_ID -k \$OSS_ACCESS_KEY_SECRET 2>/dev/null \
    | sed -nE 's#.*/perago/([^/]+)/\$#\1#p' \
    | while read -r old; do \
        [ -n \"\$old\" ] && [ \"\$old\" != '$version' ] || continue; \
        ossutil64 rm oss://\$OSS_BUCKET/perago/\$old/ -r -f -e \$OSS_ENDPOINT -i \$OSS_ACCESS_KEY_ID -k \$OSS_ACCESS_KEY_SECRET >/dev/null \
          && echo \"已删除旧版本：\$old\"; \
      done"
else
  log "保留 OSS 上的旧版本（PERAGO_PURGE_OLD_RELEASES=0）"
fi

echo
echo "下载页：$dl_base/$dl_token/"
echo "产物：  $stage"