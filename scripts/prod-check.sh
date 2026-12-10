#!/usr/bin/env bash
# make prod-check: run the production stack (docker-compose.prod.yml) on this machine and
# check it from outside, as far as a machine without the real domain can (docs/deploy.md).
#
# It uses its own compose project (scholartie-check), its own volumes and a throwaway
# settings file with fresh random secrets, the name scholartie.test with Caddy's local
# certificate authority (deploy/prod-check.override.yml) and Caddy on 127.0.0.1:18080/18443.
# It removes everything it made at the end, also after a failure. The AI service, ClamAV and the
# compile worker are left out unless AI=1, CLAMAV=1 / COMPILE=1 (memory; the API is only
# degraded without AI, and uploads wait for their scan without ClamAV). SMALL=1 adds
# docker-compose.small.yml, the 8 GB profile, and checks that its limits and PostgreSQL settings
# are the ones running. Images are built for this machine's architecture: the server builds its own (arm64).
#
# Checks: the compose file is valid; the API refuses unsafe production settings (SMTP without
# TLS, a short secret) and starts on safe ones; every service becomes healthy; through Caddy
# only: the page (200, CSP naming storage and the WebSockets, HSTS), the API health, the
# internal operations hidden (404), both WebSocket routes reach their servers (not 502),
# storage's CORS allows the site and no one else, the bucket refuses anonymous reads, only
# Caddy publishes ports; the one-off API commands (deploy.sh admin) run with the API up and down;
# backup and restore-test pass.
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
# shellcheck disable=SC1091
. "$root/deploy/oneoff.sh"
work=$(mktemp -d)
project=scholartie-check
site=scholartie.test
files=files.$site
envfile=$work/env
# A clean environment: make exports the development .env, whose values would otherwise win
# over --env-file in the compose file's ${...}.
clean_env=(env -i "PATH=$PATH" "HOME=$HOME")
[[ -n "${DOCKER_HOST:-}" ]] && clean_env+=("DOCKER_HOST=$DOCKER_HOST")
small=()
[[ "${SMALL:-}" == 1 ]] && small=(-f docker-compose.small.yml)
compose=("${clean_env[@]}" docker compose -p "$project" -f docker-compose.prod.yml "${small[@]}" -f deploy/prod-check.override.yml --env-file "$envfile")
fails=0
pass() { echo "  ok    $*"; }
fail() { echo "  FAIL  $*"; fails=$((fails + 1)); }
cleanup() {
	if [[ "${KEEP:-}" == 1 ]]; then
		echo "==> KEEP=1: the stack stays; remove it with: ${compose[*]} --profile compile down -v"
		echo "    settings in $envfile"
		return
	fi
	echo "==> Removing the check stack"
	"${compose[@]}" --profile compile down -v --remove-orphans >/dev/null 2>&1 || true
	rm -rf "$work"
}
trap cleanup EXIT

secret() { openssl rand -hex 32; }
cat > "$envfile" <<EOF
SITE_DOMAIN='$site'
FILES_DOMAIN='$files'
ACME_EMAIL='ops@example.org'
CADDY_GLOBAL='local_certs'
APP_ENV='production'
POSTGRES_USER='researchsphere'
POSTGRES_DB='researchsphere'
POSTGRES_PASSWORD='$(secret)'
REDIS_PASSWORD='$(secret)'
JWT_SECRET='$(secret)'
UNSUBSCRIBE_SECRET='$(secret)'
AI_SERVICE_TOKEN='$(secret)'
SYNC_SERVICE_TOKEN='$(secret)'
COMPILE_SERVICE_TOKEN='$(secret)'
MINIO_ROOT_USER='scholartie-root'
MINIO_ROOT_PASSWORD='$(secret)'
S3_BUCKET='researchsphere'
S3_ACCESS_KEY='scholartie-api'
S3_SECRET_KEY='$(secret)'
SMTP_HOST='smtp.example.org'
SMTP_PORT='587'
SMTP_TLS='starttls'
SMTP_USERNAME='check@example.org'
SMTP_PASSWORD='$(secret)'
MAIL_FROM='ScholarTie <check@example.org>'
VENUE_SYNC_DAILY='false'
VENUE_SYNC_CONTACT_EMAIL='ops@example.org'
DOCKER_GID='$(getent group docker | cut -d: -f3)'
API_SSL_CERT_FILE='/etc/scholartie-check-ca.crt'
CHECK_CA_FILE='$work/ca.crt'
IMAGE_TAG='check'
EOF

# The API mounts it; it is filled with Caddy's root certificate once Caddy has made it.
: > "$work/ca.crt"
chmod 644 "$work/ca.crt"
chmod 755 "$work"

echo "==> The compose file"
if "${compose[@]}" --profile compile config -q; then pass "docker-compose.prod.yml is valid"; else fail "compose config"; exit 1; fi

echo "==> Build (api, web, sync$([[ "${AI:-}" == 1 ]] && echo ', ai')$([[ "${COMPILE:-}" == 1 ]] && echo ', compile-worker'))"
services=(api web sync)
[[ "${AI:-}" == 1 ]] && services+=(ai)
[[ "${COMPILE:-}" == 1 ]] && services+=(compile-worker)
"${compose[@]}" --profile compile build "${services[@]}"

echo "==> The API refuses unsafe production settings"
refuses() { # description, a word the refusal must name, then -e settings
	local what=$1 want=$2 out; shift 2
	if out=$("${compose[@]}" run --rm --no-deps -T "$@" api 2>&1); then
		fail "$what: the API started"
	elif grep -q -- "$want" <<< "$out"; then
		pass "$what: refused, naming $want"
	else
		fail "$what: exited, but not for $want: $(tail -2 <<< "$out")"
	fi
}
refuses "SMTP_TLS=none" SMTP_TLS -e SMTP_TLS=none
refuses "a 16-character JWT_SECRET" JWT_SECRET -e JWT_SECRET=0123456789abcdef
refuses "SMTP_HOST=localhost" SMTP_HOST -e SMTP_HOST=localhost
refuses "no COMPILE_SERVICE_TOKEN" COMPILE_SERVICE_TOKEN -e COMPILE_SERVICE_TOKEN=

echo "==> Start (Caddy first, so its local authority exists before the API trusts it)"
"${compose[@]}" up -d --no-build --no-deps caddy
for _ in $(seq 1 30); do
	"${compose[@]}" exec -T caddy test -f /data/caddy/pki/authorities/local/root.crt && break
	sleep 1
done
"${compose[@]}" exec -T caddy cat /data/caddy/pki/authorities/local/root.crt > "$work/ca.crt"
scale=()
[[ "${AI:-}" == 1 ]] || scale+=(--scale ai=0)
[[ "${CLAMAV:-}" == 1 ]] || scale+=(--scale clamav=0)
profile=()
[[ "${COMPILE:-}" == 1 ]] && profile=(--profile compile)
"${compose[@]}" "${profile[@]}" up -d --no-build "${scale[@]}" || echo "    (up reported a problem; the health checks below say which)"
echo "    waiting for health (up to 5 minutes)"
for svc in postgres redis minio api web sync caddy; do
	ok=0
	for _ in $(seq 1 60); do
		id=$("${compose[@]}" ps -q "$svc")
		[[ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" == healthy ]] && { ok=1; break; }
		sleep 5
	done
	if (( ok )); then pass "$svc healthy"; else fail "$svc not healthy"; "${compose[@]}" logs --tail 30 "$svc"; fi
done
for svc in migrate minio-init; do
	code=$(docker inspect -f '{{.State.ExitCode}}' "$("${compose[@]}" ps -aq "$svc")")
	if [[ "$code" == 0 ]]; then pass "$svc finished"; else fail "$svc exited $code"; fi
done

echo "==> One-off API commands (deploy/oneoff.sh: deploy/deploy.sh admin, api-run)"
role_of() { "${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere -c "SELECT role FROM users WHERE email = '$1'" | tr -d '\r'; }
for who in oneoff-exec oneoff-run; do
	"${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere \
		-c "INSERT INTO users (email, password_hash, email_verified_at) VALUES ('$who@example.org', 'x', now())" >/dev/null || fail "could not add $who"
done
# Negative control: a plain `run` while api runs is the failure this guards against.
if out=$("${compose[@]}" run --rm --no-deps -T --entrypoint /app/setrole api -role admin -email oneoff-exec@example.org 2>&1); then
	echo "    (a plain run worked here; the control no longer shows the clash)"
else
	grep -qi 'address already in use' <<< "$out" && pass "control: a plain run clashes on the static address" || echo "    (plain run failed, not on the address: $(tail -1 <<< "$out"))"
fi
if out=$(api_oneoff setrole -role admin -email oneoff-exec@example.org 2>&1) && [[ "$(role_of oneoff-exec@example.org)" == admin ]]; then
	pass "api running: the one-off ran by exec and set the role"
else fail "api running: one-off failed: $(tail -2 <<< "$out")"; fi
"${compose[@]}" stop api >/dev/null 2>&1
if out=$(api_oneoff setrole -role admin -email oneoff-run@example.org 2>&1) && [[ "$(role_of oneoff-run@example.org)" == admin ]]; then
	pass "api stopped: the one-off ran in its own container without the static address"
else fail "api stopped: one-off failed: $(tail -2 <<< "$out")"; fi
"${compose[@]}" up -d --no-build --no-deps api >/dev/null 2>&1
for _ in $(seq 1 60); do
	[[ "$(docker inspect -f '{{.State.Health.Status}}' "$("${compose[@]}" ps -q api)" 2>/dev/null)" == healthy ]] && break
	sleep 5
done
[[ "$(docker inspect -f '{{.State.Health.Status}}' "$("${compose[@]}" ps -q api)" 2>/dev/null)" == healthy ]] && pass "api healthy again" || fail "api did not come back"
"${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere -c "DELETE FROM users WHERE email LIKE 'oneoff-%@example.org'" >/dev/null || true

echo "==> Through Caddy"
c=(curl -sS --cacert "$work/ca.crt" --resolve "$site:18443:127.0.0.1" --resolve "$files:18443:127.0.0.1" --max-time 10)
headers=$("${c[@]}" -o /dev/null -D - "https://$site:18443/" | tr -d '\r')
code=$(head -1 <<< "$headers" | awk '{print $2}')
[[ "$code" == 200 ]] && pass "page answers 200" || fail "page answers $code"
csp=$(grep -i '^content-security-policy:' <<< "$headers" || true)
[[ "$csp" == *"https://$files"* ]] && pass "CSP allows storage at https://$files" || fail "CSP lacks https://$files: $csp"
[[ "$csp" == *"wss://$site"* ]] && pass "CSP allows wss://$site" || fail "CSP lacks wss://$site"
grep -qi '^strict-transport-security:' <<< "$headers" && pass "page sends HSTS" || fail "page sends no HSTS"
grep -qi '^server:' <<< "$headers" && fail "Server header present" || pass "no Server header"

health=$("${c[@]}" "https://$site:18443/api/v1/health")
[[ "$health" == *'"storage":"ok"'* ]] && pass "API healthy, storage reached through Caddy over TLS: $health" || fail "API health: $health"
code=$("${c[@]}" -o /dev/null -w '%{http_code}' "https://$site:18443/api/v1/internal/sync/documents/x")
[[ "$code" == 404 ]] && pass "internal operations answer 404 publicly" || fail "internal operations answer $code"
code=$("${c[@]}" -o /dev/null -w '%{http_code}' "http://$site:18080/" --resolve "$site:18080:127.0.0.1")
[[ "$code" == 308 || "$code" == 301 ]] && pass "http redirects to https ($code)" || fail "http answers $code"

ws() { "${c[@]}" --http1.1 -o /dev/null -w '%{http_code}' --max-time 3 -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
	-H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H "Origin: $2" "https://$site:18443$1" 2>/dev/null || true; }
code=$(ws /api/v1/ws "https://$site")
[[ "$code" == 401 ]] && pass "API WebSocket routed (401 without a session)" || fail "API WebSocket answers $code"
code=$(ws /sync "https://$site")
[[ "$code" == 101 ]] && pass "sync WebSocket upgrades for the site's origin" || fail "sync WebSocket answers $code"
# A foreign Origin is refused inside the protocol, at the authenticate step, after the upgrade
# (sync/src/server.ts, docs/sync.md); the sync tests cover it.

preflight() { "${c[@]}" -o /dev/null -D - -X OPTIONS "https://$files:18443/researchsphere/" -H "Origin: $1" \
	-H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' | tr -d '\r' | grep -i '^access-control-allow-origin:' || true; }
[[ "$(preflight "https://$site")" == *"https://$site"* ]] && pass "storage allows uploads from https://$site" || fail "storage CORS refuses the site"
[[ -z "$(preflight https://evil.example)" ]] && pass "storage refuses another origin" || fail "storage allows https://evil.example"
code=$("${c[@]}" -o /dev/null -w '%{http_code}' "https://$files:18443/researchsphere/")
[[ "$code" == 403 ]] && pass "bucket refuses anonymous listing (403)" || fail "anonymous listing answers $code"

published=$(docker ps --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.service"}} {{.Ports}}' | grep -- '->' | awk '{print $1}' | sort -u | tr '\n' ' ')
[[ "$published" == "caddy " ]] && pass "only caddy publishes ports" || fail "services with published ports: $published"

if [[ "${SMALL:-}" == 1 ]]; then
	echo "==> The small (8 GB) profile"
	# service:expected limit in bytes (docker-compose.small.yml); only services that run here.
	total=0
	for want in caddy:100663296 web:402653184 api:805306368 postgres:1073741824 redis:134217728 minio:402653184 sync:268435456 clamav:2147483648 ai:1610612736; do
		svc=${want%%:*}; limit=${want##*:}
		id=$("${compose[@]}" ps -q "$svc" 2>/dev/null || true)
		[[ -n "$id" ]] || continue
		got=$(docker inspect -f '{{.HostConfig.Memory}}' "$id")
		if [[ "$got" == "$limit" ]]; then pass "$svc limited to $((limit / 1048576)) MiB"; else fail "$svc limit is $got, not $limit"; fi
	done
	sb=$("${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere -c "SHOW shared_buffers" | tr -d '\r')
	ec=$("${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere -c "SHOW effective_cache_size" | tr -d '\r')
	[[ "$sb" == 256MB && "$ec" == 1GB ]] && pass "postgres shared_buffers $sb, effective_cache_size $ec" || fail "postgres shared_buffers $sb, effective_cache_size $ec"
	cc=$("${compose[@]}" --profile compile config | awk '/compile-worker:/{f=1} f && /COMPILE_CONCURRENCY:/{gsub(/"/,"",$2); print $2; exit}')
	[[ "$cc" == 1 ]] && pass "COMPILE_CONCURRENCY is 1" || fail "COMPILE_CONCURRENCY is '$cc'"
	echo "    memory in use now (docker stats):"
	docker stats --no-stream --format '      {{.Name}} {{.MemUsage}}' $("${compose[@]}" ps -q) 2>/dev/null || true
fi

# One object in the bucket, so the backup and the restore carry storage as well as the database.
minio_image=$("${compose[@]}" config --images minio | head -1)
echo restore-check | docker run --rm -i --network "${project}_backend" --entrypoint mc -e HOME=/tmp \
	-e "MC_HOST_dst=http://scholartie-api:$(grep '^S3_SECRET_KEY=' "$envfile" | cut -d"'" -f2)@minio:9000" \
	"$minio_image" pipe dst/researchsphere/restore-check.txt >/dev/null && pass "stored one object" || fail "could not store the check object"

echo "==> Backup and restore test"
set -a; . "$envfile"; set +a
export BACKUP_PRODUCTION=1 COMPOSE="${compose[*]}" BACKUP_ROOT="$work/backups" BACKUP_NETWORK="${project}_backend" BACKUP_S3_ENDPOINT=minio:9000
if scripts/backup.sh && scripts/restore-test.sh; then pass "backup and restore-test"; else fail "backup or restore-test"; fi
echo "==> Restore for real (deploy/deploy.sh restore, scripts/restore.sh)"
newest=$(ls -d "$work"/backups/2*/ | sort | tail -1)
psql_check() { "${compose[@]}" exec -T postgres psql -X -At -U researchsphere -d researchsphere -c "$1" | tr -d '\r'; }
# Something to lose: an account the older backup does not have.
psql_check "INSERT INTO users (email, password_hash) VALUES ('restore-check@example.org', 'x')" >/dev/null || fail "could not add the check's account"
if scripts/restore.sh "$newest" >/dev/null 2>&1; then fail "restore ran over a database that has data without --force"; else pass "restore refuses a database with data (no --force)"; fi
[[ "$(psql_check 'SELECT count(*) FROM users')" == 1 ]] && pass "the refused restore changed nothing" || fail "the refused restore changed the data"
before=$(ls -d "$work"/backups/2*/ | wc -l)
if out=$(scripts/restore.sh "$newest" --force 2>&1); then pass "restore --force ran and matched the manifest"; else fail "restore --force: $(tail -5 <<< "$out")"; fi
grep '^Restore passed' <<< "$out" | sed 's/^/    /' || true
[[ "$(psql_check 'SELECT count(*) FROM users')" == 0 ]] && pass "the backup's data replaced the account added after it" || fail "the account is still there after --force"
(( $(ls -d "$work"/backups/2*/ | wc -l) == before + 1 )) && pass "--force saved what it replaced in a safety backup" || fail "no safety backup made"
unset BACKUP_PRODUCTION
if APP_ENV=production scripts/backup.sh >/dev/null 2>&1; then fail "backup ran with APP_ENV=production without BACKUP_PRODUCTION"; else pass "backup refuses production without BACKUP_PRODUCTION=1"; fi

echo
if (( fails )); then echo "prod-check: $fails check(s) failed"; exit 1; fi
echo "prod-check: all checks passed"
