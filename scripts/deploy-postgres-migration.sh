#!/usr/bin/env bash
set -euo pipefail

# Draft production migration helper.
# Default mode is dry-run. No production migration runs unless APPLY=1 and
# CONFIRM_PRODUCTION_MIGRATION=YES are both supplied explicitly.

MIGRATION_FILE="${MIGRATION_FILE:-drizzle/migrations-postgresql/0000_initial_offline_sync.sql}"
BACKUP_DIR="${BACKUP_DIR:-backups/postgres}"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

command -v psql >/dev/null 2>&1 || fail "psql is required"
command -v pg_dump >/dev/null 2>&1 || fail "pg_dump is required"
[ -n "${DATABASE_URL:-}" ] || fail "DATABASE_URL is required"
[ -f "$MIGRATION_FILE" ] || fail "migration file not found: $MIGRATION_FILE"

case "$DATABASE_URL" in
  postgres://*|postgresql://*) ;;
  *) fail "DATABASE_URL must be a PostgreSQL URL" ;;
esac

if [ "${APPLY:-0}" != "1" ]; then
  echo "DRY RUN: no database changes will be made."
  echo "Migration file: $MIGRATION_FILE"
  echo "Set APPLY=1 and CONFIRM_PRODUCTION_MIGRATION=YES only after review."
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc \
    'select current_database() || $$ / $$ || current_user || $$ / PostgreSQL target verified$$;'
  exit 0
fi

[ "${CONFIRM_PRODUCTION_MIGRATION:-}" = "YES" ] || \
  fail "set CONFIRM_PRODUCTION_MIGRATION=YES to apply the migration"

mkdir -p "$BACKUP_DIR"
backup_file="$BACKUP_DIR/postgres-before-offline-sync-$(date -u +%Y%m%dT%H%M%SZ).dump"

echo "Checking target database identity..."
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc \
  'select current_database() || $$ / $$ || current_user;'

echo "Creating backup: $backup_file"
pg_dump "$DATABASE_URL" --format=custom --file="$backup_file"

echo "Applying migration in one transaction..."
psql "$DATABASE_URL" \
  -X \
  -v ON_ERROR_STOP=1 \
  --single-transaction \
  --file="$MIGRATION_FILE"

echo "Verifying required tables..."
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -Atc '
  SELECT count(*)
  FROM information_schema.tables
  WHERE table_schema = $$public$$
    AND table_name IN ($$users$$, $$offline_drafts$$, $$offline_media$$,
                       $$sync_operations$$, $$sync_cursors$$);
' | grep -qx '5' || fail "required table verification failed"

echo "Migration completed and required tables are present."
