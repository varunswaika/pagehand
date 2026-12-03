#!/usr/bin/env bash
# Times pagehand against a warm browser, and Playwright's one-shot screenshot,
# on a small local page. Needs hyperfine, python3 and `npm run build` first.
set -euo pipefail
cd "$(dirname "$0")/.."

tmp=$(mktemp -d)
export PAGEHAND_HOME=$tmp/home
port=8765
mkdir -p "$tmp/site"
printf '<!doctype html><title>Bench</title><h1>Bench</h1><a href="#a">Link</a><button>Go</button>\n' > "$tmp/site/index.html"
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$tmp/site" >/dev/null 2>&1 &
server=$!
trap 'node dist/cli.js --session bench close >/dev/null 2>&1 || true; kill $server; rm -rf "$tmp"' EXIT
sleep 0.5

url=http://127.0.0.1:$port/
ph="node dist/cli.js --session bench"
$ph open "$url" >/dev/null

hyperfine --warmup 3 --runs 30 \
  --command-name 'pagehand get title' "$ph get title" \
  --command-name 'pagehand snapshot -i' "$ph snapshot -i" \
  --command-name 'pagehand screenshot' "$ph screenshot $tmp/a.png"
hyperfine --warmup 1 --runs 10 \
  --command-name 'pagehand open, first call (starts Chromium)' \
  --prepare "$ph close" "$ph open $url" \
  --command-name 'playwright screenshot (new browser each time)' \
  "npx playwright screenshot $url $tmp/b.png"
