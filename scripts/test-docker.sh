#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

export CALENDAR_PORT=0
compose=(docker compose -f compose.yaml -p "calendar-test-$$-$RANDOM")

cleanup() {
  if [[ $? != 0 ]]; then
    "${compose[@]}" logs --no-color >docker.log 2>&1 || true
    cat docker.log >&2
  fi
  "${compose[@]}" down --volumes --rmi local
}
trap cleanup EXIT
trap "exit 130" INT TERM
: >docker.log

check_app() {
  "${compose[@]}" exec -T app node --input-type=module - "$@" <scripts/check-container.mjs
}

"${compose[@]}" build --no-cache
"${compose[@]}" up -d --wait --wait-timeout 60
state=$(check_app create)

"${compose[@]}" up -d --force-recreate --wait --wait-timeout 60
check_app replay "$state"

"${compose[@]}" down --volumes
"${compose[@]}" run --rm -T --no-deps app node --input-type=module \
  -e "$(cat scripts/seed-legacy-volume.mjs)" "$state" <apps/api/test/fixtures/legacy-bookings.sql
"${compose[@]}" up -d --wait --wait-timeout 60
migrated_state=$(check_app migrate "$state")
"${compose[@]}" up -d --force-recreate --wait --wait-timeout 60
check_app migrated "$migrated_state"

"${compose[@]}" down --volumes
"${compose[@]}" up -d --wait --wait-timeout 60
check_app fresh
