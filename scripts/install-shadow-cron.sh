#!/usr/bin/env bash
set -euo pipefail

ROOT="/tmp/clawd_clean"
if [ ! -f "${ROOT}/package.json" ]; then
  echo "Expected project root with package.json at ${ROOT}" >&2
  exit 1
fi

TMP=$(mktemp)
(crontab -l 2>/dev/null || true) > "$TMP"

# Remove older WeatherClaw shadow lines if present
grep -v "WeatherClaw shadow compare" "$TMP" | grep -v "WeatherClaw stability verify" > "${TMP}.clean" || true
mv "${TMP}.clean" "$TMP"

cat >> "$TMP" <<CRON
# WeatherClaw shadow compare (every 30 min)
*/30 * * * * cd ${ROOT} && node scripts/shadow-compare.js >> logs/shadow-compare.log 2>&1
# WeatherClaw stability verify (every 6 hours)
0 */6 * * * cd ${ROOT} && bash scripts/verify-stability.sh >> logs/stability-verify.log 2>&1
CRON

crontab "$TMP"
rm -f "$TMP"

echo "Installed cron jobs:"
crontab -l | grep -E "shadow compare|stability verify|shadow-compare\.js|verify-stability\.sh" || true
