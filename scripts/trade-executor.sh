#!/bin/bash
#
# trade-executor.sh - Unified trade execution (CLOB or Bankr)
# 
# Reads EXECUTION_PROVIDER from environment:
#   - clob: Use Polymarket CLOB with limit orders (RECOMMENDED)
#   - bankr: Use legacy Bankr API
#
# Usage: ./trade-executor.sh < trade-decisions.json
#        DRY_RUN=false ./trade-executor.sh --live < trades.json

set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Load .env if exists
if [ -f "$ROOT/.env" ]; then
    export $(grep -v '^#' "$ROOT/.env" | xargs)
fi

# Determine execution provider
PROVIDER="${EXECUTION_PROVIDER:-clob}"
DRY_RUN="${DRY_RUN:-true}"

# Check for --live flag
if [[ "$*" == *"--live"* ]]; then
    DRY_RUN="false"
fi

# Log execution
LOG_FILE="$ROOT/logs/trades-$(date +%Y-%m-%d).log"
mkdir -p "$ROOT/logs"
echo "[$(date -Iseconds)] Executing via $PROVIDER (dry_run: $DRY_RUN)" >> "$LOG_FILE"

# Route to appropriate executor
case "$PROVIDER" in
    clob)
        echo "Using CLOB executor..." >&2
        if [ "$DRY_RUN" = "false" ]; then
            exec node "$ROOT/scripts/clob-executor.js" --live "$@"
        else
            exec node "$ROOT/scripts/clob-executor.js" --dry-run "$@"
        fi
        ;;
    bankr)
        echo "Using Bankr executor..." >&2
        if [ "$DRY_RUN" = "false" ]; then
            exec node "$ROOT/scripts/bankr-executor.js" --live "$@"
        else
            exec node "$ROOT/scripts/bankr-executor.js" --dry-run "$@"
        fi
        ;;
    *)
        echo "Error: Unknown EXECUTION_PROVIDER: $PROVIDER" >&2
        echo "Set EXECUTION_PROVIDER to 'clob' or 'bankr' in .env" >&2
        exit 1
        ;;
esac