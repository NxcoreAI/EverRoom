#!/usr/bin/env bash
# 救急：把产物直传到阿里云 OSS（不再走“先传服务器再 ossutil 转”的两跳）。
#
# 两跳中转在高负载时整轮 rsync 会超过 5 分钟、拖慢当次发版；这里用 OSS 的
# aliyun CLI（如果本机有）或 ossutil（如果本机有）直传；都没有时仍回退到服务器中转。
#
# 用法：scripts/release/upload-oss.sh <产物目录>
set -euo pipefail
stage="${1:?用法：upload-oss.sh <产物目录>}"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
set -a; . "$repo_root/.env.release"; set +a

ossutil="$(command -v ossutil64 || command -v ossutil || true)"
if [[ -n "$ossutil" ]]; then
  "$ossutil" cp "$stage/" "oss://$OSS_BUCKET/perago/$VERSION/" -r -f -e "$OSS_ENDPOINT" \
    -i "$OSS_ACCESS_KEY_ID" -k "$OSS_ACCESS_KEY_SECRET"
  exit $?
fi

# 回退：服务器中转
echo '本机没有 ossutil，回退到服务器中转上传'
remote_dir="/tmp/perago-upload-$VERSION"
ssh -o BatchMode=yes "$PERAGO_DEPLOY_HOST" "rm -rf $remote_dir && mkdir -p $remote_dir"
rsync -az "$stage/" "$PERAGO_DEPLOY_HOST:$remote_dir/"
printf 'OSS_ENDPOINT=%s\nOSS_BUCKET=%s\nOSS_ACCESS_KEY_ID=%s\nOSS_ACCESS_KEY_SECRET=%s\n' \
  "$OSS_ENDPOINT" "$OSS_BUCKET" "$OSS_ACCESS_KEY_ID" "$OSS_ACCESS_KEY_SECRET" > /tmp/.ossenv
scp -q /tmp/.ossenv "$PERAGO_DEPLOY_HOST:$remote_dir/.ossenv"; rm -f /tmp/.ossenv
ssh -o BatchMode=yes "$PERAGO_DEPLOY_HOST" "set -a; . $remote_dir/.ossenv; set +a; \
  ossutil64 cp $remote_dir/ oss://\$OSS_BUCKET/perago/$VERSION/ -r -f -e \$OSS_ENDPOINT -i \$OSS_ACCESS_KEY_ID -k \$OSS_ACCESS_KEY_SECRET && rm -rf $remote_dir"