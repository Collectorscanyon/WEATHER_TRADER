#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if [ ! -f "${ROOT}/quick-edge.js" ]; then
  echo "Expected WeatherClaw root with quick-edge.js at ${ROOT}" >&2
  exit 1
fi

mkdir -p "${ROOT}/logs"

STATE_DIR="${WEATHERCLAW_STATE_DIR:-/state}"
if ! mkdir -p "${STATE_DIR}" 2>/dev/null; then
  STATE_DIR="${ROOT}/state"
  mkdir -p "${STATE_DIR}"
fi

LOCK_DIR="${WEATHERCLAW_LOCK_DIR:-${STATE_DIR}}"
if ! mkdir -p "${LOCK_DIR}" 2>/dev/null; then
  LOCK_DIR="${ROOT}/state"
  mkdir -p "${LOCK_DIR}"
fi

SCAN_MB="${AGENT_SCAN_MAX_OLD_SPACE_MB:-512}"
QUICK_MB="${QUICK_EDGE_MAX_OLD_SPACE_MB:-${SCAN_MB}}"
SCAN_TIMEOUT_MS="${AGENT_SCAN_TIMEOUT_MS:-480000}"
NODE_OPTS="${NODE_OPTIONS:---max-old-space-size=1536}"


TMP=$(mktemp)
(crontab -l 2>/dev/null || true) > "$TMP"

# Remove older/legacy shadow lines (npm + node variants)
grep -Ev "shadow-compare\.js|verify-stability\.sh|shadow-kpi-summary\.js|npm run shadow:compare|npm run verify:stability|WeatherClaw shadow compare|WeatherClaw stability verify|WeatherClaw shadow watchdog|SHADOW_COMPARE_MODE=" "$TMP" > "${TMP}.clean" || true
mv "${TMP}.clean" "$TMP"

cat >> "$TMP" <<CRON
# WeatherClaw shadow compare LIGHT (every 30 min, low memory)
*/30 * * * * cd ${ROOT} && mkdir -p logs && flock -n ${LOCK_DIR}/.shadow-compare-light.lock env WEATHERCLAW_STATE_DIR=${STATE_DIR} SHADOW_COMPARE_MODE=light AGENT_SCAN_MAX_OLD_SPACE_MB=${SCAN_MB} QUICK_EDGE_MAX_OLD_SPACE_MB=${QUICK_MB} AGENT_SCAN_TIMEOUT_MS=${SCAN_TIMEOUT_MS} NODE_OPTIONS="${NODE_OPTS}" node scripts/shadow-compare.js --light >> logs/shadow-compare.log 2>&1
# WeatherClaw shadow compare FULL (every 6 hours, deep sample)
15 */6 * * * cd ${ROOT} && mkdir -p logs && flock -n ${LOCK_DIR}/.shadow-compare-full.lock env WEATHERCLAW_STATE_DIR=${STATE_DIR} SHADOW_COMPARE_MODE=full AGENT_SCAN_MAX_OLD_SPACE_MB=${SCAN_MB} QUICK_EDGE_MAX_OLD_SPACE_MB=${QUICK_MB} AGENT_SCAN_TIMEOUT_MS=${SCAN_TIMEOUT_MS} NODE_OPTIONS="${NODE_OPTS}" node scripts/shadow-compare.js --full >> logs/shadow-compare.log 2>&1
# WeatherClaw stability verify (every 6 hours)
0 */6 * * * cd ${ROOT} && mkdir -p logs && flock -n ${LOCK_DIR}/.stability-verify.lock env WEATHERCLAW_STATE_DIR=${STATE_DIR} AGENT_SCAN_MAX_OLD_SPACE_MB=${SCAN_MB} QUICK_EDGE_MAX_OLD_SPACE_MB=${QUICK_MB} AGENT_SCAN_TIMEOUT_MS=${SCAN_TIMEOUT_MS} NODE_OPTIONS="${NODE_OPTS}" bash scripts/verify-stability.sh >> logs/stability-verify.log 2>&1
# WeatherClaw shadow watchdog (every 15 min, alerts on missing/failed cadence)
*/15 * * * * cd ${ROOT} && mkdir -p logs && env WEATHERCLAW_STATE_DIR=${STATE_DIR} node scripts/shadow-kpi-summary.js --hours=6 --expected-every-min=30 --min-coverage=0.50 --max-silence-min=95 --alert-if-missing >> logs/shadow-watchdog.log 2>&1
CRON

crontab "$TMP"
rm -f "$TMP"

echo "Installed/updated shadow cron jobs:"
crontab -l | grep -E "WeatherClaw shadow compare|WeatherClaw stability verify|WeatherClaw shadow watchdog|shadow-compare\.js|verify-stability\.sh|shadow-kpi-summary\.js" || true
