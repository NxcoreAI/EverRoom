#!/usr/bin/env bash
# 本地自动发版总入口：预检 → 取版本 → 构建打包 → 安装验证 → 通知。
# 设计见 docs/standards/local-cicd.md。
#
# 用法：
#   scripts/release/run-local.sh                 # 自动取版本（周一分界规则）
#   scripts/release/run-local.sh --version 1.0.1 # 指定版本（不记账提交）
#   scripts/release/run-local.sh --major 2.0.0   # 升大版本
#   scripts/release/run-local.sh --skip-build    # 复用已打好的产物，只做上传和验证（调试用）
#   scripts/release/run-local.sh --dry-run       # 只做预检和版本计算，不构建
#
# 全程无人工介入：任何缺件都在预检里停下并发飞书；构建失败也发飞书并回滚下载页。
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

log() { printf '\n=== %s ===\n' "$*"; }
die() { printf '错误：%s\n' "$*" >&2; exit 1; }

version=""; major=""; skip_build=0; dry_run=0
while (($#)); do
  case "$1" in
    --version) version="${2:?}"; shift 2 ;;
    --major) major="${2:?}"; shift 2 ;;
    --skip-build) skip_build=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    *) die "不认识的参数：$1" ;;
  esac
done

build_root="${PERAGO_BUILD_ROOT:-$HOME/build-everroomfa}"
run_log="$build_root/auto-run-$(date +%Y%m%d-%H%M).log"
exec > >(tee -a "$run_log") 2>&1

# 并发锁
LOCK="/tmp/perago-release.lock"
mkdir "$LOCK" 2>/dev/null || die "已有发版在跑（锁：$LOCK）"
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

if [[ -z "$version" && -n "$major" ]]; then
  version="$(node scripts/release/version.mjs next --major "$major")"
elif [[ -z "$version" ]]; then
  version="$(node scripts/release/version.mjs next)"
fi
echo "目标版本：$version"

if (( dry_run )); then
  log '预检'; PERAGO_LOCK_OWNER=1 PERAGO_RELEASE_LOCK="$LOCK" scripts/release/preflight.sh
  echo 'dry-run：预检通过，版本将是 '"$version"'。'
  exit 0
fi

commit="$(git rev-parse --short HEAD)"
node scripts/release/notify.mjs start --version "$version" --commit "$commit" || true

on_failure() {
  local step="$1"
  node scripts/release/notify.mjs failure --version "$version" --step "$step" --log "$run_log" || true
}
trap 'on_failure "构建或上传"' ERR

log '预检'
PERAGO_LOCK_OWNER=1 PERAGO_RELEASE_LOCK="$LOCK" scripts/release/preflight.sh || { on_failure '预检'; exit 1; }

if (( ! skip_build )); then
  log "构建并发布 $version"
  scripts/release-desktop-local.sh --version "$version" || { on_failure '构建、签名或上传'; exit 1; }
fi

log '本机安装验证'
stage="$build_root/release-谦恒资本 HKirin-$version"
dmg="$stage/谦恒资本 HKirin-$version-arm64.dmg"
[[ -f "$dmg" ]] || die "找不到 dmg：$dmg"
node scripts/release/verify-install.mjs "$dmg" || { on_failure '本机安装验证'; exit 1; }

log '记账与通知'
if [[ -z "${major}" && -z "${version}" ]]; then
  : # version 本来就是自动算出来的
fi
node scripts/release/version.mjs record "$version" --commit "$commit" || true
if [[ -n "${PERAGO_DL_PUBLIC_BASE:-}" || -f .env.release ]]; then
  set -a; . ./.env.release 2>/dev/null || true; set +a
fi
page="https://api.perago.vyitec.com/api/v1/perago-dl/${PERAGO_DL_TOKEN:-d7k2m9x4q1p8}/"
node scripts/release/notify.mjs success --version "$version" --page "$page" --commit "$commit" || true
echo "完成：$version"
echo "日志：$run_log"