#!/bin/bash
# emergency-stop.sh - Emergency kill switch for Weather Trader Bot
# Usage: ./scripts/emergency-stop.sh [reason]

BOT_DIR="/home/perry/clawd/WEATHER_TRADER"
REASON="${1:-Emergency stop triggered}"

echo "🛑 EMERGENCY STOP"
echo "=================="
echo "Reason: $REASON"
echo "Time: $(date)"
echo ""

# 1. Cancel all open orders
echo "1. Cancelling all open orders..."
cd "$BOT_DIR" && node scripts/clob-trader.js --cancel-all 2>&1 | tee -a logs/emergency.log
echo ""

# 2. Kill all bot processes
echo "2. Stopping all bot processes..."
pkill -f "clob-trader.js"
echo "   Processes killed: $(pgrep -f "clob-trader.js" | wc -l) remaining"
echo ""

# 3. Disable cron jobs (backup)
echo "3. Backing up and disabling cron jobs..."
crontab -l > "$BOT_DIR/state/cron-backup-$(date +%Y%m%d-%H%M%S).txt" 2>/dev/null
crontab -r 2>/dev/null
echo "   Cron jobs disabled (backup saved)"
echo ""

# 4. Generate emergency report
echo "4. Generating emergency report..."
cat > logs/emergency-$(date +%Y%m%d-%H%M%S).log << EOF
EMERGENCY STOP REPORT
====================
Time: $(date)
Reason: $REASON
User: $(whoami)
Hostname: $(hostname)

Open Positions:
$(cat state/positions.json 2>/dev/null | jq '.positions | length' positions)

Daily P&L:
$(cat state/daily-pnl.json 2>/dev/null | jq -r 'to_entries | last | "\(.key): \(.value)"' daily-pnl)

Recent Activity:
$(tail -20 logs/autonomous.log 2>/dev/null)
EOF
echo "   Report saved to logs/emergency-*.log"
echo ""

# 5. Send Telegram alert (if configured)
echo "5. Sending Telegram alert..."
if [ -f "$BOT_DIR/scripts/telegram-commands.js" ]; then
    node "$BOT_DIR/scripts/telegram-commands.js" alert "🛑 EMERGENCY STOP: $REASON" 2>&1
    echo "   Alert sent"
else
    echo "   Telegram not configured"
fi
echo ""

echo "✅ Emergency stop complete"
echo ""
echo "To restart:"
echo "  1. Fix the issue"
echo "  2. Review logs: tail -f logs/emergency-*.log"
echo "  3. Restore cron: crontab state/cron-backup-*.txt"
echo "  4. Restart: node scripts/clob-trader.js --poll --auto-enter"