#!/bin/bash
# cron-setup.sh - Install cron jobs for Weather Trader Bot
# Run: chmod +x scripts/cron-setup.sh && ./scripts/cron-setup.sh

CRON_FILE="/tmp/weather-trader-cron"
BOT_DIR="/home/perry/clawd/WEATHER_TRADER"

echo "Setting up Weather Trader Bot cron jobs..."
echo "Bot directory: $BOT_DIR"
echo ""

# Create cron entries
cat > "$CRON_FILE" << 'EOF'
# Weather Trader Bot - Automated Trading Schedule
# Generated: $(date)

# Midnight Reset - Daily P&L report and log rotation
# Runs at 00:00 UTC (aligns with market resolutions)
0 0 * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --daily-report >> logs/autonomous.log 2>&1

# Morning Scan & Entry - Peak new market time (every 15 min)
# Active trading window: 06:00-12:00 UTC
*/15 6-11 * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --scan --auto-enter >> logs/autonomous.log 2>&1

# Afternoon Scan - Continued monitoring (every 30 min)
# 12:00-18:00 UTC
*/30 12-17 * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --scan --auto-enter >> logs/autonomous.log 2>&1

# Overnight Exit Checks - Monitor open positions (every 30 min)
# 00:00-06:00 UTC and 18:00-24:00 UTC
*/30 0-5,18-23 * * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --check-exits >> logs/autonomous.log 2>&1

# Health Check - Ensure bot is running (every 5 min)
*/5 * * * * cd /home/perry/clawd/WEATHER_TRADER && bash scripts/health-check.sh >> logs/health-check.log 2>&1

# Log Rotation - Keep logs manageable (daily at 00:05)
5 0 * * * cd /home/perry/clawd/WEATHER_TRADER && find logs -name "*.log" -mtime +14 -delete

# ML Training - Update model monthly (1st of month at 02:00)
0 2 1 * * cd /home/perry/clawd/WEATHER_TRADER && node scripts/clob-trader.js --train-ml --days=30 >> logs/ml-training.log 2>&1
EOF

# Install cron jobs
crontab "$CRON_FILE"

if [ $? -eq 0 ]; then
    echo "✅ Cron jobs installed successfully!"
    echo ""
    echo "Current cron schedule:"
    crontab -l | grep -v "^#" | grep -v "^$"
    echo ""
    echo "To view/edit: crontab -e"
    echo "To remove: crontab -r"
else
    echo "❌ Failed to install cron jobs"
    exit 1
fi

# Clean up
rm "$CRON_FILE"

echo ""
echo "Log files will be created in: $BOT_DIR/logs/"
echo "Main log: $BOT_DIR/logs/autonomous.log"
echo "Health check log: $BOT_DIR/logs/health-check.log"
echo "ML training log: $BOT_DIR/logs/ml-training.log"