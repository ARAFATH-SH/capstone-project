#!/usr/bin/env bash
# Restore a backup as a test (NFR-14; slice 29, chunk 29.4). Run it through
# `make restore-test [dir=backups/<time>]`; without dir it takes the newest backup.
#
# Restores db.dump into a scratch database, researchsphere_restore_test, in the same
# PostgreSQL container, then checks that the migration version and every table's row count
# equal the manifest, and that the bucket mirror holds the manifest's number of objects. The
# scratch database is dropped at the end, also after a failure. Refuses a POSTGRES_DB of that
# name, and APP_ENV=production unless BACKUP_PRODUCTION=1 (deploy/deploy.sh restore-test and the
# monthly timer; it touches only the scratch database). COMPOSE and BACKUP_ROOT as in backup.sh.
# Exits 1 on any difference.

set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [[ "${APP_ENV:-}" == production && "${BACKUP_PRODUCTION:-}" != 1 ]]; then
	echo "restore-test: refusing APP_ENV=production; run deploy/deploy.sh restore-test (docs/deploy.md, Backups)" >&2
	exit 1
fi
read -r -a compose <<< "${COMPOSE:-docker compose}"
backup_root=${BACKUP_ROOT:-backups}
: "${POSTGRES_USER:?set POSTGRES_USER (.env)}" "${POSTGRES_DB:?set POSTGRES_DB (.env)}"
scratch=researchsphere_restore_test
if [[ "$POSTGRES_DB" == "$scratch" ]]; then
	echo "restore-test: POSTGRES_DB is the scratch database" >&2
	exit 1
fi
dir=${1:-$(ls -d "$backup_root"/2*/ 2>/dev/null | sort | tail -1)}
dir=${dir%/}
if [[ -z "$dir" || ! -f "$dir/db.dump" || ! -f "$dir/manifest.txt" ]]; then
	echo "restore-test: no backup found (run make backup)" >&2
	exit 1
fi
admin() { "${compose[@]}" exec -T postgres psql -X -q -At -U "$POSTGRES_USER" -d postgres -c "$1"; }
scratchsql() { "${compose[@]}" exec -T postgres psql -X -q -At -U "$POSTGRES_USER" -d "$scratch" "$@"; }

admin "DROP DATABASE IF EXISTS $scratch WITH (FORCE)"
admin "CREATE DATABASE $scratch"
trap 'admin "DROP DATABASE IF EXISTS $scratch WITH (FORCE)" >/dev/null 2>&1 || true' EXIT
started=$(date +%s)
"${compose[@]}" exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$scratch" --no-owner --exit-on-error < "$dir/db.dump"
took=$(( $(date +%s) - started ))

got=$(mktemp)
{
	scratchsql -c "SELECT 'version ' || version FROM schema_migrations"
	scratchsql -c "SELECT 'rows ' || table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
	echo "objects $(find "$dir/bucket" -type f | wc -l)"
} > "$got"

if diff -u "$dir/manifest.txt" "$got"; then
	echo "Restore test passed: $dir restored in ${took} s; $(grep -c '^rows ' "$got") tables and $(grep '^objects' "$got" | cut -d' ' -f2) objects match the manifest, $(grep '^version' "$got")."
	rm -f "$got"
else
	echo "Restore test FAILED: the restored data differs from $dir/manifest.txt (above)." >&2
	rm -f "$got"
	exit 1
fi
