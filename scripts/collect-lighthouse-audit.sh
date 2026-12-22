#!/usr/bin/env bash
set -euo pipefail

workspace=$(cd "$(dirname "$0")/.." && pwd)
: "${AUDIT_DIR:?AUDIT_DIR must be an absolute temporary directory}"
: "${CHROME_PATH:?CHROME_PATH must identify Chrome}"
[[ "$AUDIT_DIR" == /* && ! -e "$AUDIT_DIR/report" ]]
mkdir -p "$AUDIT_DIR"
work=$(mktemp -d "$AUDIT_DIR/collect.XXXXXXXX")
port=${AUDIT_PORT:-3000}
base="http://127.0.0.1:$port"

(
  cd "$workspace"
  export NODE_ENV=production HOST=127.0.0.1 PORT="$port"
  export WEB_ROOT="$workspace/apps/web/dist" DATABASE_PATH="$work/calendar.sqlite"
  exec node apps/api/dist/main.js
) >"$work/server.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true; wait "$server" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ready=false
for ((attempt=1; attempt<=40; attempt++)); do
  kill -0 "$server" 2>/dev/null || break
  if curl --max-time 1 -fsS "$base/api/health" 2>/dev/null | jq -e '.status == "ok"' >/dev/null; then
    ready=true
    break
  fi
  sleep 0.25
done
[[ "$ready" == true ]] || { echo "Calendar did not become ready"; exit 1; }
curl --max-time 5 -fsS "$base/api/meeting-types" | jq -e '.meetingTypes | length == 2' >/dev/null
for route in / /booking; do
  curl --max-time 5 -fsS "$base$route" | grep -F 'id="root"' >/dev/null
done

node_version=$(node --version)
lhci_version=$(lhci --version)
chrome_version=$("$CHROME_PATH" --version)
cd "$work"
cat > lighthouserc.json <<'EOF'
{
  "ci": {
    "collect": {
      "numberOfRuns": 3,
      "settings": {
        "formFactor": "mobile",
        "onlyCategories": ["performance", "accessibility", "best-practices", "seo"],
        "onlyAudits": ["llms-txt", "ard-schema"]
      }
    }
  }
}
EOF
lhci collect --url="$base/" --url="$base/booking"
lhci upload --target=filesystem --outputDir="$AUDIT_DIR/report"
jq -n --arg base "$base" --arg node "$node_version" --arg lhci "$lhci_version" --arg chrome "$chrome_version" \
  '{origin:$base, node:$node, lhci:$lhci, chrome:$chrome}' >"$AUDIT_DIR/tools.json"
