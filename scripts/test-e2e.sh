#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node scripts/test-booking-workers.mjs "$dir/workers.sqlite"
npx playwright test
