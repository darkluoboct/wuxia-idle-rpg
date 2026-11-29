#!/bin/sh
# 备份恢复演练脚本：创建临时演练库 -> 恢复最新或指定备份 -> 校验核心表与迁移版本 -> 自动销毁临时库
# 演练全程不触碰生产库，可在生产环境定期执行。
# 用法：
#   docker compose --profile backup run --rm backup /scripts/drill.sh
#   docker compose --profile backup run --rm backup /scripts/drill.sh /backups/daily/<文件名>.dump [--keep-db]
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-wuxia}"
dump_file=""
keep_db="0"

while [ $# -gt 0 ]; do
  case "$1" in
    --keep-db)
      keep_db="1"
      shift
      ;;
    -h|--help)
      echo "用法：$0 [备份文件.dump] [--keep-db]" >&2
      exit 0
      ;;
    *)
      dump_file="$1"
      shift
      ;;
  esac
done

if [ -z "$dump_file" ]; then
  dump_file="$(ls -1t "$BACKUP_DIR/daily/${BACKUP_PREFIX}_"*.dump "$BACKUP_DIR/${BACKUP_PREFIX}_"*.dump 2>/dev/null | head -n 1 || true)"
fi

if [ -z "$dump_file" ] || [ ! -f "$dump_file" ]; then
  echo "[drill] 未找到可演练的备份文件（请先运行 backup.sh 或显式传入 .dump 路径）" >&2
  exit 1
fi

echo "[drill] 演练目标备份：$dump_file"

if [ -f "${dump_file}.sha256" ]; then
  expected_hash="$(awk '{print $1}' "${dump_file}.sha256")"
  actual_hash="$(sha256sum "$dump_file" | awk '{print $1}')"
  if [ "$expected_hash" != "$actual_hash" ]; then
    echo "[drill] SHA256 校验失败！期望=$expected_hash 实际=$actual_hash" >&2
    exit 1
  fi
  echo "[drill] SHA256 校验通过（$actual_hash）"
fi

pg_restore --list "$dump_file" >/dev/null
echo "[drill] 归档索引检查通过"

drill_db="wuxia_drill_$(date -u +%Y%m%d_%H%M%S)_$$"

cleanup() {
  if [ "$keep_db" = "1" ]; then
    echo "[drill] 已按 --keep-db 保留临时演练库：$drill_db（排查后请手动 DROP DATABASE）"
    return 0
  fi
  PGDATABASE="postgres" psql -v ON_ERROR_STOP=0 -q -c \
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${drill_db}' AND pid <> pg_backend_pid();" >/dev/null 2>&1 || true
  PGDATABASE="postgres" psql -v ON_ERROR_STOP=0 -q -c \
    "DROP DATABASE IF EXISTS \"${drill_db}\";" >/dev/null 2>&1 || true
  echo "[drill] 已清理临时演练库：$drill_db"
}
trap cleanup EXIT INT TERM

start_ts="$(date +%s)"
echo "[drill] 创建临时演练库：$drill_db"
PGDATABASE="postgres" psql -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"${drill_db}\";"

echo "[drill] 正在导入备份..."
PGDATABASE="$drill_db" pg_restore --no-owner --no-privileges --exit-on-error \
  --dbname="$drill_db" "$dump_file"

echo "[drill] 校验迁移记录与核心业务表..."
PGDATABASE="$drill_db" psql -v ON_ERROR_STOP=1 <<'SQL'
SELECT
  count(*) AS migration_count,
  max(version) AS latest_migration
FROM schema_migrations;

SELECT
  (SELECT count(*) FROM accounts) AS accounts,
  (SELECT count(*) FROM players) AS players,
  (SELECT count(*) FROM player_items) AS player_items,
  (SELECT count(*) FROM ingot_ledger) AS ingot_ledger,
  (SELECT count(*) FROM admin_accounts) AS admin_accounts,
  pg_size_pretty(pg_database_size(current_database())) AS db_size;
SQL

elapsed="$(($(date +%s) - start_ts))"
echo "[drill] [OK] 恢复演练通过：${dump_file} 可完整恢复（RTO 演练耗时 ${elapsed}s）"
