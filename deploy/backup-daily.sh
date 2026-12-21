#!/usr/bin/env bash
# 每日备份(规格 2.2):SQLite 数据库 + 素材/视频目录,保留 14 天。
# crontab(避开整点/半点): 23 4 * * * /opt/tingxian/deploy/backup-daily.sh >> /var/log/tingxian-backup.log 2>&1
# APP_DIR/BACKUP_DIR 可用环境变量覆盖(便于本地演练与测试)。
# root cron 降权到 BACKUP_USER(默认 tingxian)；--prepare-only 仅迁移权限，不备份/清理。
set -euo pipefail
umask 077

APP_DIR=${APP_DIR:-/opt/tingxian}
BACKUP_DIR=${BACKUP_DIR:-$APP_DIR/backups}
if [ "$#" -gt 1 ] || { [ "$#" -eq 1 ] && [ "$1" != '--prepare-only' ]; }; then
  echo '用法: backup-daily.sh [--prepare-only]' >&2
  exit 1
fi
if [ -L "$BACKUP_DIR" ]; then
  echo '备份目录不能是符号链接' >&2
  exit 1
fi

if [ "$(id -u)" -eq 0 ]; then
  BACKUP_USER=${BACKUP_USER:-tingxian}
  backup_uid=$(id -u "$BACKUP_USER")
  if [ "$backup_uid" -eq 0 ]; then
    echo '备份必须使用非 root 服务账号' >&2
    exit 1
  fi
  # ponytail: root 仅迁移应用直属 backups，绝不递归 chown 应用、数据或密钥目录。
  APP_DIR=$(cd "$APP_DIR" && pwd -P)
  if [ "$(basename "$BACKUP_DIR")" != backups ] || [ "$(cd "$(dirname "$BACKUP_DIR")" && pwd -P)" != "$APP_DIR" ]; then
    echo 'root 权限迁移仅允许 APP_DIR/backups；自定义目录请先由运维准备后用服务账号运行' >&2
    exit 1
  fi
  BACKUP_DIR="$APP_DIR/backups"
  if [ -L "$BACKUP_DIR" ]; then
    echo '备份目录不能是符号链接' >&2
    exit 1
  fi
  mkdir -p "$BACKUP_DIR"
  chown -- "$BACKUP_USER" "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  find "$BACKUP_DIR" -maxdepth 1 -type f -links 1 \( -name 'tingxian-*.db' -o -name 'media-*.tar.gz' -o -name 'assets-generated-*.tar.gz' \) \
    -exec chown -- "$BACKUP_USER" {} + -exec chmod 600 {} +
  backup_script=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/$(basename "${BASH_SOURCE[0]}")
  exec runuser -u "$BACKUP_USER" -- env APP_DIR="$APP_DIR" BACKUP_DIR="$BACKUP_DIR" BACKUP_USER="$BACKUP_USER" \
    TINGXIAN_DB="${TINGXIAN_DB:-$APP_DIR/data/tingxian.db}" bash "$backup_script" "$@"
fi
if [ -n "${BACKUP_USER:-}" ] && [ "$(id -u)" != "$(id -u "$BACKUP_USER")" ]; then
  echo '当前账号与 BACKUP_USER 不一致' >&2
  exit 1
fi
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
if [ "${1:-}" = '--prepare-only' ]; then
  test -w "$BACKUP_DIR"
  exit 0
fi
cd "$APP_DIR"

# 数据库:VACUUM INTO 在线备份(WAL 安全)
TINGXIAN_DB=${TINGXIAN_DB:-$APP_DIR/data/tingxian.db} node scripts/backup-db.mjs "$BACKUP_DIR"

# 素材与视频目录(存在才打包)
STAMP=$(date +%Y%m%d-%H%M%S)
for dir in media assets-generated; do
  if [ -d "$APP_DIR/data/$dir" ]; then
    archive="$BACKUP_DIR/$dir-$STAMP-$$.tar.gz"
    # Exclusive reservation prevents overwriting an existing same-second backup.
    (set -C; : > "$archive")
    if ! tar -czf "$archive" -C "$APP_DIR/data" "$dir"; then
      rm -f -- "$archive"
      exit 1
    fi
  fi
done

# 仅顶层常规快照保留 14 天；预发布等嵌套回退备份不参与清理。
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'tingxian-*.db' -mtime +14 -delete
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'media-*.tar.gz' -mtime +14 -delete
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'assets-generated-*.tar.gz' -mtime +14 -delete

echo "[$(date -Iseconds)] backup done -> $BACKUP_DIR"
