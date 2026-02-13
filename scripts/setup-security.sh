#!/bin/bash
# setup-security.sh - Security hardening setup for WeatherClaw Telegram bot

set -e

ROOT="/home/perry/clawd/WEATHER_TRADER"
echo "🔒 WeatherClaw Security Setup"
echo "=============================="

# Check if running as root (should NOT be)
if [ "$EUID" -eq 0 ]; then
    echo "❌ Don't run as root. Run as perry user."
    exit 1
fi

# 1. Verify .env exists
if [ ! -f "$ROOT/.env" ]; then
    echo "❌ .env file not found at $ROOT/.env"
    echo "Create it first with your BANKRBOT_API_KEY and AUTHORIZED_USER_ID"
    exit 1
fi

# 2. Secure .env file permissions
echo "🔐 Securing .env file..."
chmod 600 "$ROOT/.env"
echo "   ✓ .env permissions set to 600 (owner read/write only)"

# 3. Create state directory for rate limits
mkdir -p "$ROOT/state"
touch "$ROOT/state/rate-limits.json"
chmod 644 "$ROOT/state/rate-limits.json"
echo "   ✓ Rate limit state file created"

# 4. Setup log rotation
echo "📝 Configuring log rotation..."
if [ -d "/etc/logrotate.d" ]; then
    sudo cp "$ROOT/config/logrotate.conf" /etc/logrotate.d/weatherclaw
    echo "   ✓ Log rotation installed to /etc/logrotate.d/weatherclaw"
else
    echo "   ⚠️ /etc/logrotate.d not found. Manual setup required."
    echo "      Run: sudo logrotate -f $ROOT/config/logrotate.conf"
fi

# 5. Install systemd service
echo "⚙️ Installing systemd service..."
if [ -d "/etc/systemd/system" ]; then
    sudo cp "$ROOT/systemd/weatherclaw.service" /etc/systemd/system/
    sudo systemctl daemon-reload
    echo "   ✓ Service installed. Start with:"
    echo "      sudo systemctl start weatherclaw"
    echo "      sudo systemctl enable weatherclaw"
else
    echo "   ⚠️ systemd not found. Manual startup required."
fi

# 6. Create security log
touch "$ROOT/logs/security.log"
chmod 600 "$ROOT/logs/security.log"
echo "   ✓ Security audit log created"

# 7. Verify gitignore
if [ -f "$ROOT/.gitignore" ]; then
    if ! grep -q "\.env" "$ROOT/.gitignore"; then
        echo ".env" >> "$ROOT/.gitignore"
        echo "   ✓ Added .env to .gitignore"
    fi
    if ! grep -q "logs/" "$ROOT/.gitignore"; then
        echo "logs/" >> "$ROOT/.gitignore"
        echo "   ✓ Added logs/ to .gitignore"
    fi
else
    echo ".env" > "$ROOT/.gitignore"
    echo "logs/" >> "$ROOT/.gitignore"
    echo "state/rate-limits.json" >> "$ROOT/.gitignore"
    echo "   ✓ Created .gitignore"
fi

# 8. Test scripts syntax
echo "🔍 Testing script syntax..."
node -c "$ROOT/scripts/telegram-commands.js" && echo "   ✓ telegram-commands.js syntax OK"
node -c "$ROOT/scripts/telegram-control.js" && echo "   ✓ telegram-control.js syntax OK"

# Summary
echo ""
echo "✅ Security setup complete!"
echo ""
echo "Next steps:"
echo "1. Edit $ROOT/.env and set your AUTHORIZED_USER_ID"
echo "   (Get it from @userinfobot on Telegram)"
echo "2. Start the service: sudo systemctl start weatherclaw"
echo "3. Check status: sudo systemctl status weatherclaw"
echo "4. View logs: sudo journalctl -u weatherclaw -f"
echo ""
echo "Security features enabled:"
echo "  • User ID whitelist (AUTHORIZED_USER_ID)"
echo "  • Rate limiting ($RATE_LIMIT_PER_MINUTE/minute)"
echo "  • Command validation (whitelist)"
echo "  • Audit logging to security.log"
echo "  • Log rotation (14 days for app logs, 30 for security)"
echo "  • .env file protected (600 permissions)"