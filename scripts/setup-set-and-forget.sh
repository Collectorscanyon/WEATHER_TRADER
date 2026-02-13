#!/bin/bash
#
# setup-set-and-forget.sh - One-time setup for 24/7/365 autonomous trading
#

set -e

ROOT="/home/perry/clawd/WEATHER_TRADER"
USER="perry"

echo "🌙 SETTING UP WEATHERCLAW - SET AND FORGET MODE"
echo "================================================"
echo ""

# 1. Create systemd service directory
sudo mkdir -p /etc/systemd/system
echo "✅ Systemd directory ready"

# 2. Copy service file
sudo cp "$ROOT/systemd/weatherclaw.service" /etc/systemd/system/
echo "✅ Service file installed"

# 3. Reload systemd
sudo systemctl daemon-reload
echo "✅ Systemd reloaded"

# 4. Enable service (start on boot)
sudo systemctl enable weatherclaw.service
echo "✅ Service enabled (starts on boot)"

# 5. Create log directories
mkdir -p "$ROOT/logs"
touch "$ROOT/logs/autonomous.log"
touch "$ROOT/logs/autonomous-error.log"
echo "✅ Log files ready"

# 6. Create state directory
mkdir -p "$ROOT/state"
touch "$ROOT/state/autonomous-state.json"
echo '{"positions": [], "total_trades": 0, "started_at": "'$(date -Iseconds)'"}' > "$ROOT/state/autonomous-state.json"
echo "✅ State file initialized"

# 7. Set permissions
sudo chown -R $USER:$USER "$ROOT"
chmod +x "$ROOT/scripts/autonomous-trader.py"
echo "✅ Permissions set"

echo ""
echo "================================================"
echo "🎯 SETUP COMPLETE!"
echo ""
echo "COMMANDS:"
echo "  Start now:    sudo systemctl start weatherclaw"
echo "  Stop:         sudo systemctl stop weatherclaw"
echo "  Check status: sudo systemctl status weatherclaw"
echo "  View logs:    tail -f $ROOT/logs/autonomous.log"
echo "  Auto-start:   sudo systemctl enable weatherclaw (already done)"
echo ""
echo "SAFETY LIMITS CONFIGURED:"
echo "  - Max $10 per trade"
echo "  - Max $40 daily exposure"
echo "  - Max $60 total exposure (30% of $200)"
echo "  - Stop if daily loss >10%"
echo "  - Only trade edge >20%"
echo ""
echo "💰 Ready to print money 24/7/365!"
echo "================================================"
echo ""
read -p "Start WeatherClaw now? (y/n): " START

if [ "$START" = "y" ]; then
    sudo systemctl start weatherclaw
    echo ""
    echo "🚀 WEATHERCLAW STARTED!"
    echo "Check status: sudo systemctl status weatherclaw"
    echo "View logs: tail -f $ROOT/logs/autonomous.log"
    echo ""
    echo "The bot will now run FOREVER - even after reboots."
    echo "Go to bed. Wake up richer. 💤💰"
else
    echo ""
    echo "⏳ Not started yet."
    echo "Run 'sudo systemctl start weatherclaw' when ready."
fi