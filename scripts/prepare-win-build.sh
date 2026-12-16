#!/usr/bin/env bash
# 准备 Windows 交叉打包目录（第一次发布前跑一次，之后只有依赖版本变了才需要重跑）。
# 产物：$PERAGO_BUILD_ROOT/win/ —— 和 mac 构建目录同一份源码，但装好了 Windows 原生模块。
#
# 用法（仓库根目录）：
#   scripts/prepare-win-build.sh
#
# 做的事：
#   1. 从 $PERAGO_BUILD_ROOT/fa 复制一份到 win（源码、依赖都带上；不复制 node_modules 以外的构建产物）
#   2. 在 .win-native 里装 Windows 原生模块：canvas / keyring / clipboard / jieba / esbuild / sqlite-vec
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"
build_root="${PERAGO_BUILD_ROOT:-$HOME/build-everroomfa}"
src="$build_root/fa"
dest="$build_root/win"

[[ -d "$src/apps/desktop" ]] || { echo "先准备好 mac 构建目录：$src（见 docs/standards/desktop-release.md）" >&2; exit 1; }

echo "复制 $src -> $dest"
mkdir -p "$dest"
# 排除写成带根锚点的路径：不带锚点的 --exclude dist 会连 node_modules 里每个依赖的 dist 一起挡掉，
# 构建时解析 import 会失败。
rsync -a \
  --exclude '/release' --exclude '/out' --exclude '/dist' --exclude '/release-local' \
  --exclude '/apps/desktop/release' --exclude '/apps/desktop/out' \
  --exclude '/apps/gateway/dist' \
  --exclude '/.git' --exclude '/.env' --exclude '/.env.signing' --exclude '/.env.release' \
  --exclude '/.claude' --exclude '/.win-native' \
  "$src/" "$dest/"
cp -f "$src/.env" "$dest/.env" 2>/dev/null || true

echo "安装 Windows 原生模块到 $dest/.win-native"
mkdir -p "$dest/.win-native"
cd "$dest/.win-native"
[[ -f package.json ]] || printf '{"name":"win-native","private":true}\n' > package.json
npm install --force --no-audit --no-fund \
  @napi-rs/canvas-win32-x64-msvc@0.1.100 \
  sqlite-vec-windows-x64@0.1.9 \
  @mariozechner/clipboard-win32-x64-msvc@0.3.9 \
  @napi-rs/keyring-win32-x64-msvc@1.3.0 \
  @node-rs/jieba-win32-x64-msvc@2.0.2 \
  @esbuild/win32-x64@0.28.2

echo
echo "完成。发布：scripts/release-desktop-local.sh"
echo "注意：apps/desktop/package.json 里的原生依赖版本升级时，这里的版本要一起改。"