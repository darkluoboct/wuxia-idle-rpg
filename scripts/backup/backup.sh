#!/bin/sh
# PostgreSQL 逻辑全量备份（自定义压缩格式）+ SHA256 校验 + 日/周/月分层保留策略
# 用法：
#   1) Docker Compose 内手动备份：docker compose --profile backup run --rm backup /scripts/backup.sh
#   2) 宿主机直接执行：DATABASE_URL=postgresql://... BACKUP_DIR=/var/backups/wuxia sh scripts/backup/backup.sh
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-wuxia}"
RETENTION_DAILY="${BACKUP_RETENTION_DAILY:-7}"
RETENTION_WEEKLY="${BACKUP_RETENTION_WEEKLY:-4}"
RETENTION_MONTHLY="${BACKUP_RETENTION_MONTHLY:-3}"

timestamp="$(date -u +%Y%m%d_%H%M%SZ)"
day_of_week="$(date +%u)"   # 1=周一 .. 7=周日
day_of_month="$(date +%d)"  # 01 .. 31

daily_dir="$BACKUP_DIR/daily"
weekly_dir="$BACKUP_DIR/weekly"
monthly_dir="$BACKUP_DIR/monthly"
mkdir -p "$daily_dir" "$weekly_dir" "$monthly_dir"

filename="${BACKUP_PREFIX}_${timestamp}.dump"
tmp_file="$daily_dir/.${filename}.tmp.$$"
daily_file="$daily_dir/$filename"

cleanup_tmp() {
  rm -f "$tmp_file"
}
trap cleanup_tmp EXIT INT TERM

echo "[backup] 开始备份 -> $daily_file"
start_ts="$(date +%s)"

if [ -n "${DATABASE_URL:-}" ]; then
  pg_dump --format=custom --compress=6 --no-owner --no-privileges \
    --dbname="$DATABASE_URL" --file="$tmp_file"
else
  pg_dump --format=custom --compress=6 --no-owner --no-privileges \
    --file="$tmp_file"
fi

# 落盘前校验归档目录可读，防止半截或损坏文件进入备份目录
pg_restore --list "$tmp_file" >/dev/null

mv "$tmp_file" "$daily_file"
trap - EXIT INT TERM

checksum="$(sha256sum "$daily_file" | awk '{print $1}')"
printf '%s  %s\n' "$checksum" "$filename" > "${daily_file}.sha256"

# 周备份（周日）与月备份（每月 1 日）归档
if [ "$day_of_week" = "7" ]; then
  cp -f "$daily_file" "$weekly_dir/$filename"
  cp -f "${daily_file}.sha256" "$weekly_dir/${filename}.sha256"
  echo "[backup] 已归档周备份 -> $weekly_dir/$filename"
fi

if [ "$day_of_month" = "01" ]; then
  cp -f "$daily_file" "$monthly_dir/$filename"
  cp -f "${daily_file}.sha256" "$monthly_dir/${filename}.sha256"
  echo "[backup] 已归档月备份 -> $monthly_dir/$filename"
fi

prune_dir() {
  dir="$1"
  keep_days="$2"
  protect_latest="$3"

  [ "$keep_days" -gt 0 ] || return 0

  latest=""
  if [ "$protect_latest" = "1" ]; then
    latest="$(ls -1t "$dir/${BACKUP_PREFIX}_"*.dump 2>/dev/null | head -n 1 || true)"
  fi

  find "$dir" -maxdepth 1 -type f -name "${BACKUP_PREFIX}_*.dump" -mtime "+$((keep_days - 1))" 2>/dev/null | while IFS= read -r file; do
    [ -n "$file" ] || continue
    if [ -n "$latest" ] && [ "$file" = "$latest" ]; then
      continue
    fi
    rm -f "$file" "${file}.sha256"
    echo "[backup] 清理过期备份：$file（保留 ${keep_days} 天）"
  done
}

prune_dir "$daily_dir" "$RETENTION_DAILY" 1
prune_dir "$weekly_dir" "$((RETENTION_WEEKLY * 7))" 0
prune_dir "$monthly_dir" "$((RETENTION_MONTHLY * 31))" 0

elapsed="$(($(date +%s) - start_ts))"
size_bytes="$(wc -c < "$daily_file" | tr -d ' ')"
echo "[backup] 完成：$daily_file（${size_bytes} bytes，耗时 ${elapsed}s，sha256=${checksum}）"
