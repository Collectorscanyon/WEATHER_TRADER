#!/bin/bash
#
# telegram-bot.sh - Telegram Bot Runner
# Responds to slash commands from Telegram
#

set -e

ROOT="$(dirname "$0")/.."
CMD="$1"

# Log command
mkdir -p "$ROOT/logs"
echo "[$(date -Iseconds)] Command: /$CMD" >> "$ROOT/logs/telegram-commands.log"

# Execute command handler
node "$ROOT/scripts/telegram-commands.js" "$CMD"