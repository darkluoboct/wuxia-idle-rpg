#!/bin/sh
# Docker Compose 定时备份守护入口（基于 postgres:16-alpine 内置 BusyBox crond）
# 环境变量：
#   BACKUP_CRON      定时表达式（默认 "0 3 * * *"，按 TZ 时区每日凌晨 03:00 执行）
#   BACKUP_ON_START  设为 1 时容器启动即先执行一次备份（默认 0）
set -eu

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
BACKUP_CRON="${BACKUP_CRON:-0 3 * * *}"
BACKUP_ON_START="${BACKUP_ON_START:-0}"

if ! command -v crond >/dev/null 2>&1; then
  echo "[cron-backup] 当前镜像未提供 crond（请使用 postgres:16-alpine 或在宿主机配置 cron/systemd timer）" >&2
  exit 1
fi

if [ "$BACKUP_ON_START" = "1" ]; then
  echo "[cron-backup] BACKUP_ON_START=1，先执行首次备份"
  /bin/sh "$SCRIPT_DIR/backup.sh"
fi

mkdir -p /etc/crontabs
printf '%s /bin/sh %s/backup.sh >> /proc/1/fd/1 2>> /proc/1/fd/2\n' "$BACKUP_CRON" "$SCRIPT_DIR" > /etc/crontabs/root

echo "[cron-backup] 已注册定时备份计划：${BACKUP_CRON}（TZ=${TZ:-UTC}）"
exec crond -f -l 2
