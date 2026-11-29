#!/bin/sh
# PostgreSQL 备份恢复脚本（带 SHA256 校验、归档预检与防误操作二次确认）
# 用法：
#   docker compose --profile backup run --rm backup /scripts/restore.sh /backups/daily/<文件名>.dump --yes
#   可选参数：
#     --target-db <库名>   恢复到指定数据库（不覆盖默认库）
#     --yes                确认覆盖目标数据库（或设置环境变量 CONFIRM_RESTORE=YES）
set -eu

usage() {
  echo "用法：$0 <备份文件.dump> [--target-db <库名>] [--yes]" >&2
  exit 1
}

[ $# -ge 1 ] || usage

dump_file="$1"
shift

target_db=""
confirmed="${CONFIRM_RESTORE:-}"

while [ $# -gt 0 ]; do
  case "$1" in
    --target-db)
      [ $# -ge 2 ] || usage
      target_db="$2"
      shift 2
      ;;
    --yes)
      confirmed="YES"
      shift
      ;;
    -h|--help)
      usage
      ;;
    *)
      echo "[restore] 未知参数：$1" >&2
      usage
      ;;
  esac
done

if [ ! -f "$dump_file" ]; then
  echo "[restore] 找不到备份文件：$dump_file" >&2
  exit 1
fi

if [ -f "${dump_file}.sha256" ]; then
  expected_hash="$(awk '{print $1}' "${dump_file}.sha256")"
  actual_hash="$(sha256sum "$dump_file" | awk '{print $1}')"
  if [ "$expected_hash" != "$actual_hash" ]; then
    echo "[restore] SHA256 校验失败！期望=$expected_hash 实际=$actual_hash" >&2
    exit 1
  fi
  echo "[restore] SHA256 校验通过（$actual_hash）"
else
  echo "[restore] 未找到 ${dump_file}.sha256，跳过哈希校验，继续归档完整性检查"
fi

pg_restore --list "$dump_file" >/dev/null
echo "[restore] 备份归档结构检查通过"

effective_db="${target_db:-${PGDATABASE:-wuxia}}"
if [ "$confirmed" != "YES" ]; then
  echo "[restore] 安全拦截：此操作将以 --clean 覆盖目标数据库（${effective_db}）！" >&2
  echo "[restore] 生产恢复前请先停止 server 容器，确认无误后附加 --yes 或设置 CONFIRM_RESTORE=YES。" >&2
  exit 1
fi

echo "[restore] 开始恢复 $dump_file -> 数据库 ${effective_db}"
start_ts="$(date +%s)"

if [ -n "${RESTORE_DATABASE_URL:-}" ] && [ -z "$target_db" ]; then
  pg_restore --clean --if-exists --no-owner --no-privileges \
    --single-transaction --exit-on-error \
    --dbname="$RESTORE_DATABASE_URL" "$dump_file"
  psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT count(*) FROM schema_migrations) AS migrations, (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM players) AS players;"
elif [ -n "${DATABASE_URL:-}" ] && [ -z "$target_db" ]; then
  pg_restore --clean --if-exists --no-owner --no-privileges \
    --single-transaction --exit-on-error \
    --dbname="$DATABASE_URL" "$dump_file"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT count(*) FROM schema_migrations) AS migrations, (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM players) AS players;"
else
  PGDATABASE="$effective_db" pg_restore --clean --if-exists --no-owner --no-privileges \
    --single-transaction --exit-on-error \
    --dbname="$effective_db" "$dump_file"
  PGDATABASE="$effective_db" psql -v ON_ERROR_STOP=1 -c \
    "SELECT (SELECT count(*) FROM schema_migrations) AS migrations, (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM players) AS players;"
fi

elapsed="$(($(date +%s) - start_ts))"
echo "[restore] 恢复完成（耗时 ${elapsed}s）"
