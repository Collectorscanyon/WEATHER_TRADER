#!/bin/bash
#
# hourly-temp-scan.sh - Aggressive hourly scan for daily temperature markets
# Runs every hour, alerts immediately when markets found
#

set -e

LOG_FILE="$(dirname "$0")/../logs/hourly-temp-scan.log"
mkdir -p "$(dirname "$LOG_FILE")"

echo "[$(date -Iseconds)] Starting hourly temperature market scan..." | tee -a "$LOG_FILE"

# Run the scanner
RESULT=$("$(dirname "$0")/temp-daily-scanner.sh" 2>/dev/null)

# Check if markets found
COUNT=$(echo "$RESULT" | jq -r '.totalFound // 0')

echo "[$(date -Iseconds)] Found $COUNT temperature markets" | tee -a "$LOG_FILE"

if [ "$COUNT" -gt 0 ]; then
  echo "[$(date -Iseconds)] 🚨 ALERT: Temperature markets detected!" | tee -a "$LOG_FILE"
  echo "$RESULT" | jq '.' | tee -a "$LOG_FILE"
  
  # Output for cron/notification
  echo "$RESULT"
  exit 0
else
  echo "[$(date -Iseconds)] No temperature markets yet. Continuing hourly scan." | tee -a "$LOG_FILE"
  echo '{"status": "no_markets", "timestamp": "'$(date -Iseconds)'", "nextScan": "+1 hour"}'
  exit 0
fi