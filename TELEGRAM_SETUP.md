# Telegram Bot Setup - WeatherClaw Commands

## Available Commands

| Command | Description |
|---------|-------------|
| `/status` | Portfolio summary (deployed, P&L, bankroll) |
| `/positions` | Detailed positions with unrealized P&L |
| `/profit` | Realized + unrealized profit breakdown |
| `/edge` | Current edge opportunities |
| `/startbot` | Start dip-buyer monitoring bot |
| `/stopbot` | Stop dip-buyer monitoring bot |
| `/scan` | Run temperature market scan |
| `/help` | Show all commands |

## Setup Instructions

### 1. Create Telegram Bot
- Message @BotFather on Telegram
- Send `/newbot`
- Name it "WeatherClaw" or similar
- Get your bot token

### 2. Set Bot Commands
Send this to @BotFather:
```
/setcommands
```

Paste this list:
```
status - Portfolio summary
positions - Detailed positions
profit - P&L breakdown
edge - Edge opportunities
startbot - Start monitoring
stopbot - Stop monitoring
scan - Run market scan
help - Show commands
```

### 3. Connect to OpenClaw
Add to your OpenClaw config:
```json
{
  "channels": {
    "telegram": {
      "accounts": {
        "weatherclaw": {
          "botToken": "YOUR_BOT_TOKEN_HERE",
          "commands": {
            "status": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js status",
            "positions": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js positions",
            "profit": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js profit",
            "edge": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js edge",
            "startbot": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js startbot",
            "stopbot": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js stopbot",
            "scan": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js scan",
            "help": "node /home/perry/clawd/WEATHER_TRADER/scripts/telegram-commands.js help"
          }
        }
      }
    }
  }
}
```

### 4. Test Commands
In Telegram, type:
```
/status
/positions
/help
```

## Command Examples

**Check portfolio:**
```
/status
```
Output: Portfolio summary with P&L

**Start monitoring:**
```
/startbot
```
Output: Bot started, monitoring for dips

**See positions:**
```
/positions
```
Output: All open positions with entry/current prices

**Stop monitoring:**
```
/stopbot
```
Output: Bot stopped

## Manual Testing

Without Telegram bot, test commands locally:

```bash
cd /home/perry/clawd/WEATHER_TRADER

# Test status
node scripts/telegram-commands.js status

# Test positions
node scripts/telegram-commands.js positions

# Test start bot
node scripts/telegram-commands.js startbot
```