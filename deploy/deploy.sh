#!/usr/bin/env bash
# 练吉他发布脚本(本机执行):构建 → 同步到云服务器 → 重启 → 健康检查
# 用法:SERVER=tingxian@<服务器IP> bash deploy/deploy.sh
# 前提:服务器已完成 deploy/README.md 的首次初始化;本机 ssh 免密(或已 ssh-add)
set -euo pipefail

SERVER=${SERVER:?用法: SERVER=user@host bash deploy/deploy.sh}
APP_DIR=/opt/tingxian

if [ -n "${RELEASE_ARCHIVE:-}" ]; then
  test -f "$RELEASE_ARCHIVE"
  echo "==> 使用已验收发布包 $RELEASE_ARCHIVE"
else
  echo "==> 构建前端"
  npm run build
  echo "==> 生成并解包统一白名单发布包"
  RELEASE_ARCHIVE=$(node scripts/make-release.mjs --path-only)
fi
RELEASE_STAGE=$(mktemp -d "${TMPDIR:-/tmp}/lianjita-release.XXXXXX")
trap 'rm -rf -- "$RELEASE_STAGE"' EXIT
tar -xzf "$RELEASE_ARCHIVE" -C "$RELEASE_STAGE"
RELEASE_SOURCE="$RELEASE_STAGE/tingxian"
DEPLOY_HELPER="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/prepare-dist-compat.mjs"

# The deployment tool also supports rollback archives that predate this helper.
# Read only the live public build inventory; merge into this exact archive's stage.
echo "==> 保留上一代公开指纹资源(最多一代，不保留旧入口或 SW)"
ssh "$SERVER" "node --input-type=module - snapshot '$APP_DIR/dist'" < "$DEPLOY_HELPER" > "$RELEASE_STAGE/previous-build-assets.json"
node "$DEPLOY_HELPER" merge "$RELEASE_SOURCE/dist" < "$RELEASE_STAGE/previous-build-assets.json"

echo "==> 同步产物到 $SERVER:$APP_DIR"
# 只同步包内代码目录，不对应用根目录或 data/media/backups 使用 --delete。
ssh "$SERVER" "mkdir -p '$APP_DIR/public/assets/generated'"
# Sync the exact decoder runtime from the tested archive before replacing code.
# 服务器上这两个目录可能由其他 uid 的 rsync 写入（uid 501），tingxian 无权改写；
# 内容一致时跳过一切写入（大小比对+省略目录时间戳/权限），大小不同（真正变化）才写入，写不动则照常报错。
for dependency in jpeg-js pngjs; do
  ssh "$SERVER" "mkdir -p '$APP_DIR/node_modules/$dependency'"
  rsync -rz --delete --size-only --no-perms "$RELEASE_SOURCE/node_modules/$dependency/" "$SERVER:$APP_DIR/node_modules/$dependency/"
done
rsync -az "$RELEASE_SOURCE/server-runtime-dependencies.json" "$SERVER:$APP_DIR/"
rsync -az "$RELEASE_SOURCE/docs/" "$SERVER:$APP_DIR/docs/"
rsync -az --delay-updates --delete-delay "$RELEASE_SOURCE/dist/" "$SERVER:$APP_DIR/dist/"
for dir in server deploy; do
  rsync -az --delete "$RELEASE_SOURCE/$dir/" "$SERVER:$APP_DIR/$dir/"
done
rsync -az "$RELEASE_SOURCE/scripts/" "$SERVER:$APP_DIR/scripts/"
rsync -az "$RELEASE_SOURCE/public/assets/generated/" "$SERVER:$APP_DIR/public/assets/generated/"

echo "==> 校准备份权限(保留既有快照和密钥，不运行备份或过期清理)"
# 与正在运行的 systemd 服务使用同一账号；root cron 后续会自动降权。
ssh "$SERVER" "backup_user=\$(systemctl show -p User --value tingxian-api); test -n \"\$backup_user\" && test \"\$backup_user\" != root && APP_DIR='$APP_DIR' BACKUP_USER=\"\$backup_user\" bash '$APP_DIR/deploy/backup-daily.sh' --prepare-only"

echo "==> 重启服务并健康检查"
ssh "$SERVER" "systemctl restart tingxian-api && systemctl is-active tingxian-api && for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf http://127.0.0.1:8789/api/health && exit 0; sleep 1; done; journalctl -u tingxian-api -n 50 --no-pager >&2; exit 1"

echo "==> 完成。公网验证: curl -sf https://lianjita.com/api/health"
