#!/usr/bin/env bash
# 发版预检：把所有“会中途要人处理”的问题在开跑前查出来。
# 任何一项失败都打印原因并以非零退出，绝不进入构建阶段。
# 用法：scripts/release/preflight.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
build_root="${PERAGO_BUILD_ROOT:-$HOME/build-everroomfa}"
fail=0
ok() { printf '  [通过] %s\n' "$*"; }
bad() { printf '  [失败] %s\n' "$*"; fail=1; }

echo '== 1. 签名钥匙串 =='
KC="$build_root/certs/signing.keychain-db"
if [[ ! -f "$KC" ]]; then
  bad "签名钥匙串不存在：$KC"
else
  if security unlock-keychain -p perago "$KC" 2>/dev/null; then ok "钥匙串可解锁"; else bad "钥匙串解锁失败（密码不是 perago？）"; fi
  if security find-identity -v -p codesigning "$KC" 2>/dev/null | grep -q 'Developer ID Application'; then ok "有 Developer ID 证书"; else bad "钥匙串里没有 Developer ID 证书"; fi
fi

echo '== 2. 公证凭据 =='
NOTARY_KEY="${NOTARY_KEY:-$build_root/certs/AuthKey.p8}"
if [[ -f "$NOTARY_KEY" ]]; then ok "AuthKey 存在"; else bad "缺少公证密钥：$NOTARY_KEY"; fi

echo '== 3. 环境配置 =='
for f in "$repo_root/.env.release" "$build_root/fa/.env" "$build_root/fa/.env.signing"; do
  [[ -f "$f" ]] && ok "$(basename "$f") 存在" || bad "缺少 $f"
done
if grep -q '^CSC_CERT_P12=' "$repo_root/.env.signing" 2>/dev/null; then
  p12="$(grep '^CSC_CERT_P12=' "$repo_root/.env.signing" | cut -d= -f2-)"
  [[ -f "$p12" ]] || bad "CSC_CERT_P12 指向的文件不存在：$p12（改用它或从钥匙串导出）"
fi

echo '== 4. 构建工具 =='
for d in "$build_root/fa" "$build_root/win"; do
  [[ -d "$d/apps/desktop/node_modules" ]] && ok "$(basename "$d") 依赖已安装" || bad "$d 缺 node_modules"
done
electron_ver="$(node -p "require('$build_root/fa/apps/desktop/node_modules/electron/package.json').version" 2>/dev/null || echo '')"
[[ -n "$electron_ver" ]] && ok "Electron $electron_ver" || bad '读不到 Electron 版本'
[[ -f "$build_root/electron-dist/electron-v${electron_ver}-win32-x64.zip" || -f "$build_root/electron-dist/electron-${electron_ver}-win32-x64.zip" ]] \
  && ok 'Windows Electron 运行时已缓存' || bad "缺 Windows Electron 运行时（$electron_ver）"
[[ -d "$build_root/win/.win-native/node_modules" ]] && ok 'Windows 原生模块已准备' || bad '缺 Windows 原生模块（跑 prepare-win-build.sh）'

echo '== 5. 远端 =='
if [[ -f "$repo_root/.env.release" ]]; then
  # shellcheck disable=SC1090
  set -a; . "$repo_root/.env.release"; set +a
  if ssh -o BatchMode=yes -o ConnectTimeout=10 "${PERAGO_DEPLOY_HOST:?缺 PERAGO_DEPLOY_HOST}" 'echo ok' >/dev/null 2>&1; then ok '发布服务器 SSH 免密可用'; else bad '发布服务器 SSH 不通（需要免密）'; fi
  avail="$(ssh -o BatchMode=yes "${PERAGO_DEPLOY_HOST}" "df --output=avail -k /tmp | tail -1" 2>/dev/null || echo 0)"
  [[ "${avail:-0}" -gt 4194304 ]] && ok "服务器 /tmp 剩余 $((avail/1024))MB" || bad "服务器 /tmp 空间不足：$((avail/1024))MB"
  [[ -n "${OSS_ACCESS_KEY_ID:-}" && -n "${OSS_ACCESS_KEY_SECRET:-}" ]] && ok 'OSS 凭据已配置' || bad '缺 OSS 凭据'
fi

echo '== 6. 本机 =='
dfk="$(df -k / | awk 'NR==2{print $4}')"
[[ "$dfk" -gt 8388608 ]] && ok "磁盘剩余 $((dfk/1024/1024))GB" || bad "磁盘剩余不足 8GB（$((dfk/1024/1024))GB）"
if pmset -g assertions 2>/dev/null | grep 'PreventUserIdleSystemSleep' | grep -Eq '\s1\s*$'; then ok '本机不会因空闲休眠'; else bad '本机可能空闲休眠，发版期间请接电源并保持唤醒'; fi

echo '== 7. 并发锁 =='
LOCK="${PERAGO_RELEASE_LOCK:-/tmp/perago-release.lock}"
if [[ -n "${PERAGO_LOCK_OWNER:-}" ]]; then
  # run-local.sh 持有锁时传这个变量进来，跳过自我检查
  ok "锁由当前发版进程持有"
elif mkdir "$LOCK" 2>/dev/null; then
  rmdir "$LOCK"; ok '没有其他发版在跑'
else
  bad "已有发版在跑（锁：$LOCK）"
fi

echo
if (( fail )); then
  echo '预检未通过，不进入构建。'
  exit 1
fi
echo '预检全部通过。'