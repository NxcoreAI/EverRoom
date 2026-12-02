#!/usr/bin/env bash
# 等待没有发版在跑时再执行（供 launchd 定时任务使用）。
# 用法：scripts/release/wait-idle-and-run.sh [run-local.sh 的参数...]
# 定时任务设计见 docs/standards/local-cicd.md。
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LOCK="/tmp/perago-release.lock"

# 最多等 6 小时，期间每 5 分钟看一次锁；锁还在就说明有人在发版，不插队。
deadline=$(( $(date +%s) + 6*3600 ))
while [[ -d "$LOCK" ]]; do
  if (( $(date +%s) > deadline )); then
    echo "等待超时：仍有发版在跑，本次跳过。"
    exit 0
  fi
  sleep 300
done

exec "$repo_root/scripts/release/run-local.sh" "$@"