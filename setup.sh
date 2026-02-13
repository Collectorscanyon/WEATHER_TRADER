#!/bin/bash
# Setup script for WeatherClaw Auto-Trader

echo "╔════════════════════════════════════════════════════════╗"
echo "║     🤖 WeatherClaw Auto-Trader Setup                 ║"
echo "╚════════════════════════════════════════════════════════╝"
echo ""

# Check if running as root for systemd setup
if [ "$EUID" -eq 0 ]; then 
   echo "⚠️  Note: This script doesn't need to run as root"
   echo "   Systemd service will be installed with sudo"
   echo ""
fi

# Install dependencies
echo "📦 Installing dependencies..."
npm install

# Make scripts executable
chmod +x quick-edge.js
chmod +x enhanced-eval.js
chmod +x auto-trader-daemon.js
chmod +x scripts/clob-trader.js
chmod +x scripts/bankr-executor.js

# Create necessary directories
echo "📁 Creating directories..."
mkdir -p logs
mkdir -p state
mkdir -p memory

# Check for .env file
if [ ! -f .env ]; then
    echo "⚠️  .env file not found!"
    echo "   Please create one with the following variables:"
    echo ""
    echo "   BANKR_API_KEY=your_bankr_api_key"
    echo "   TELEGRAM_BOT_TOKEN=your_bot_token"
    echo "   TELEGRAM_CHAT_ID=your_chat_id"
    echo "   MIN_EDGE_PERCENT=20"
    echo "   MIN_CONFIDENCE_PERCENT=70"
    echo "   MAX_TRADE_SIZE_USD=10"
    echo "   AUTO_TRADER_DRY_RUN=true  # Set to false for live trading"
    echo ""
fi

# Install systemd service (requires sudo)
echo "🔧 Installing systemd service..."
if [ -f weatherclaw-auto-trader.service ]; then
    sudo cp weatherclaw-auto-trader.service /etc/systemd/system/
    sudo systemctl daemon-reload
    echo "   Service installed: weatherclaw-auto-trader.service"
    echo ""
    echo "   To start the auto-trader:"
    echo "     sudo systemctl start weatherclaw-auto-trader"
    echo "     sudo systemctl enable weatherclaw-auto-trader"
    echo ""
    echo "   To check status:"
    echo "     sudo systemctl status weatherclaw-auto-trader"
    echo "     sudo journalctl -u weatherclaw-auto-trader -f"
    echo ""
fi

echo "✅ Setup complete!"
echo ""
echo "📚 Quick Start Guide:"
echo ""
echo "1. Start the dashboard:"
echo "   npm start"
echo "   # Then open http://localhost:3000"
echo ""
echo "2. Run a quick scan (one-time):"
echo "   npm run scan"
echo ""
echo "3. Test auto-trader (dry run):"
echo "   npm run auto-trader-test"
echo ""
echo "4. Start auto-trader daemon:"
echo "   sudo systemctl start weatherclaw-auto-trader"
echo "   # Or manually: npm run auto-trader"
echo ""
echo "5. Run CLOB trader scan:"
echo "   npm run clob-scan"
echo ""
echo "📱 Telegram Commands:"
echo "   /weather status  - Show positions and P&L"
echo "   /weather scan    - Run quick edge scan"
echo "   /weather trade   - Execute highest edge trade"
echo ""
