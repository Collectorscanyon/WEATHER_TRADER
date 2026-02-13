#!/bin/bash
#
# setup-phase1.sh - Phase 1: Operational Baseline
# Production-grade setup with Telegram alerts
#

set -e

ROOT="/home/perry/clawd/WEATHER_TRADER"

echo "🚀 PHASE 1: OPERATIONAL BASELINE"
echo "================================"
echo ""

# 1. Check Python dependencies
echo "Checking dependencies..."
pip3 install requests python-telegram-bot --quiet 2>/dev/null || echo "Dependencies may already be installed"

# 2. Create production directories
mkdir -p "$ROOT/logs"
mkdir -p "$ROOT/state"
mkdir -p "$ROOT/systemd"

# 3. Create systemd service
cat > "$ROOT/systemd/weatherclaw-production.service" << 'EOF'
[Unit]
Description=WeatherClaw Production Trader
After=network.target
Wants=network.target

[Service]
Type=simple
User=perry
WorkingDirectory=/home/perry/clawd/WEATHER_TRADER
ExecStart=/usr/bin/python3 /home/perry/clawd/WEATHER_TRADER/scripts/production-trader.py
Restart=always
RestartSec=30
StandardOutput=append:/home/perry/clawd/WEATHER_TRADER/logs/production.log
StandardError=append:/home/perry/clawd/WEATHER_TRADER/logs/production-error.log

[Install]
WantedBy=multi-user.target
EOF

# 4. Install service
sudo cp "$ROOT/systemd/weatherclaw-production.service" /etc/systemd/system/weatherclaw.service
sudo systemctl daemon-reload
sudo systemctl enable weatherclaw.service

echo "✅ Service installed"

# 5. Setup cron for additional scans
echo "Setting up cron jobs..."
(crontab -l 2>/dev/null || echo "") | grep -v "weatherclaw" || true
crontab - << EOF
# WeatherClaw Production - Every 15 min backup scan
*/15 * * * * cd $ROOT && python3 scripts/production-trader.py --scan-only >> logs/cron.log 2>&1
# Daily morning report
0 8 * * * cd $ROOT && python3 scripts/wealth-dashboard.js >> logs/morning.log 2>&1
EOF

echo "✅ Cron jobs installed"

# 6. Create telegram config template
cat > "$ROOT/config/telegram.env" << 'EOF'
# Telegram Bot Configuration
# Get token from @BotFather on Telegram
# Get chat ID from https://api.telegram.org/bot<token>/getUpdates

TELEGRAM_BOT_TOKEN=your_bot_token_here
TELEGRAM_CHAT_ID=your_chat_id_here
EOF

# 7. Set permissions
chmod +x "$ROOT/scripts/production-trader.py"
chmod +x "$ROOT/scripts/wealth-dashboard.js"

echo ""
echo "================================"
echo "✅ PHASE 1 COMPLETE!"
echo ""
echo "NEXT STEPS:"
echo "1. Edit $ROOT/config/telegram.env with your bot token"
echo "2. Start the bot: sudo systemctl start weatherclaw"
echo "3. Check status: sudo systemctl status weatherclaw"
echo ""
echo "Commands:"
echo "  Start:  sudo systemctl start weatherclaw"
echo "  Stop:   sudo systemctl stop weatherclaw"
echo "  Status: sudo systemctl status weatherclaw"
echo "  Logs:   tail -f $ROOT/logs/production.log"
echo ""
echo "================================"
