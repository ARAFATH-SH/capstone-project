#!/usr/bin/env bash
# Restore a real backup into the running production database and bucket (docs/deploy.md,
# "Moving to another server"). Run it through `deploy/deploy.sh restore <backup-dir> [--force]`.
#
# For a fresh server: deploy first (the database is migrated and empty, the bucket exists), then
# restore. It
#   1. refuses unless the backup is whole (db.dump, manifest.txt, bucket/) and its migration
#      version is not newer than this code's newest migration;
#   2. refuses when the database already holds accounts or the bucket holds objects, unless
#      --force (then it takes a safety backup of what is there first, into BACKUP_ROOT);
#   3. stops the services that write (caddy, web, api, sync, compile-worker), replaces the
#      database with db.dump and mirrors bucket/ back into the bucket;
#   4. compares the migration version, every table's row count and the object count with
#      manifest.txt (before any migration of newer code runs) and exits 1 on any difference;
#   5. starts the stopped services again (the migrate service applies any migration the code has beyond
#      the backup's version).
# Settings as in backup.sh: COMPOSE, BACKUP_ROOT, BACKUP_NETWORK, BACKUP_S3_ENDPOINT; refuses
# APP_ENV=production unless BACKUP_PRODUCTION=1 (set by deploy/deploy.sh).

set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [[ "${APP_ENV:-}" == production && "${BACKUP_PRODUCTION:-}" != 1 ]]; then
	echo "restore: refusing APP_ENV=production; run deploy/deploy.sh restore (docs/deploy.md)" >&2
	exit 1
fi
force=0
dir=
for arg in "$@"; do
	case "$arg" in
		--force) force=1 ;;
		-*) echo "restore: unknown option $arg" >&2; exit 1 ;;
		*) dir=$arg ;;
	esac
done
[[ -n "$dir" ]] || { echo "usage: deploy/deploy.sh restore <backup-dir> [--force]" >&2; exit 1; }
if [[ ! -f "$dir/db.dump" || ! -f "$dir/manifest.txt" || ! -d "$dir/bucket" ]]; then
	echo "restore: $dir is not a whole backup (needs db.dump, manifest.txt and bucket/)" >&2
	exit 1
fi
dir=$(cd "$dir" && pwd)
read -r -a compose <<< "${COMPOSE:-docker compose}"
export BACKUP_ROOT=${BACKUP_ROOT:-$root/backups}
: "${POSTGRES_USER:?set POSTGRES_USER}" "${POSTGRES_DB:?set POSTGRES_DB}"
: "${S3_BUCKET:?set S3_BUCKET}" "${S3_ACCESS_KEY:?}" "${S3_SECRET_KEY:?}"
endpoint=${BACKUP_S3_ENDPOINT:-minio:9000}
network=${BACKUP_NETWORK:-scholartie_backend}
step() { echo; echo "==> $*"; }
die() { echo "restore: $*" >&2; exit 1; }

psqlc() { "${compose[@]}" exec -T postgres psql -X -q -At -U "$POSTGRES_USER" -d "${2:-$POSTGRES_DB}" -c "$1"; }
minio_image=$("${compose[@]}" config --images minio | head -1)
mc() { docker run --rm --network "$network" --entrypoint mc -e HOME=/tmp \
	-e MC_HOST_dst="http://$S3_ACCESS_KEY:$S3_SECRET_KEY@$endpoint" "$@"; }
mcv() { mc -v "$dir/bucket:/backup:ro" "$minio_image" "$@"; } # with the backup's bucket mounted
bucket_objects() { mc "$minio_image" ls --recursive "dst/$S3_BUCKET" | wc -l; }

step "Check the backup and this server"
psqlc "SELECT 1" >/dev/null 2>&1 || die "the database is not running: deploy first (deploy/deploy.sh deploy)"
bucket_objects >/dev/null 2>&1 || die "the bucket is not reachable: deploy first (deploy/deploy.sh deploy)"
backup_version=$(sed -n 's/^version //p' "$dir/manifest.txt")
code_version=$(ls backend/db/migrations/*.up.sql | sed 's|.*/0*\([0-9]*\)_.*|\1|' | sort -n | tail -1)
[[ "$backup_version" =~ ^[0-9]+$ ]] || die "$dir/manifest.txt has no migration version"
(( backup_version <= code_version )) \
	|| die "the backup is at migration $backup_version, this code only knows $code_version: deploy the newer code first"
echo "backup $(basename "$dir"): migration $backup_version; this code: $code_version"

users=$(psqlc "SELECT count(*) FROM users" 2>/dev/null || echo 0)
objects=$(bucket_objects)
if (( users > 0 || objects > 0 )); then
	if (( ! force )); then
		die "this server already has data ($users accounts, $objects stored objects). Nothing was changed. To replace it with the backup, run again with --force"
	fi
	step "--force: $users accounts and $objects objects will be replaced; saving them to a safety backup first"
	COMPOSE="${compose[*]}" BACKUP_PRODUCTION=1 BACKUP_NETWORK="$network" BACKUP_S3_ENDPOINT="$endpoint" scripts/backup.sh
fi

step "Stop the services that write"
"${compose[@]}" stop caddy web api sync compile-worker >/dev/null 2>&1 || true
# A compile worker that is not in this profile is simply not there; anything else still running
# on the database would block the drop, so the drop below terminates it (WITH FORCE).

step "Restore the database"
psqlc "DROP DATABASE IF EXISTS \"$POSTGRES_DB\" WITH (FORCE)" postgres
psqlc "CREATE DATABASE \"$POSTGRES_DB\"" postgres
started=$(date +%s)
"${compose[@]}" exec -T postgres pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error < "$dir/db.dump"
echo "database restored in $(( $(date +%s) - started )) s"

step "Restore the bucket"
mcv mirror --overwrite --remove --quiet /backup "dst/$S3_BUCKET" >/dev/null

step "Compare with the manifest"
got=$(mktemp)
trap 'rm -f "$got"' EXIT
{
	psqlc "SELECT 'version ' || version FROM schema_migrations"
	psqlc "SELECT 'rows ' || table_name || ' ' || (xpath('/row/c/text()', query_to_xml(format('SELECT count(*) AS c FROM public.%I', table_name), false, true, '')))[1]::text FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name"
	echo "objects $(bucket_objects)"
} > "$got"
if diff -u "$dir/manifest.txt" "$got"; then
	echo "Restore passed: $(grep -c '^rows ' "$got") tables and $(grep '^objects' "$got" | cut -d' ' -f2) objects match the manifest, $(grep '^version' "$got")."
else
	die "the restored data differs from $dir/manifest.txt (above). The services stay stopped; do not start them"
fi

step "Start the services again"
# Only the ones stopped above (and what they depend on: migrations run here, once, if the code
# has any beyond the backup's version). ClamAV and the AI service never stopped.
services=(caddy web api sync)
[[ "${COMPOSE_PROFILES:-}" == *compile* ]] && services+=(compile-worker)
"${compose[@]}" up -d --no-build "${services[@]}"
