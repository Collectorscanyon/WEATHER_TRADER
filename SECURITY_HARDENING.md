# WeatherClaw Telegram Bot - Security Hardening

## Overview

This document describes the security improvements made to the WeatherClaw Telegram bot integration.

## Security Features Implemented

### 1. User Authentication (Whitelist)
- **File**: `.env` - `AUTHORIZED_USER_ID`
- Only the specified Telegram user ID can execute commands
- All unauthorized access attempts are logged to `logs/security.log`
- Get your user ID from [@userinfobot](https://t.me/userinfobot) on Telegram

### 2. Rate Limiting
- **Config**: `.env` - `RATE_LIMIT_PER_MINUTE` (default: 10)
- Prevents spam and abuse
- State stored in `state/rate-limits.json`
- Returns remaining quota in responses

### 3. Input Validation
- Command whitelist: only predefined commands execute
- Sanitization: removes non-alphanumeric characters
- Length limits: max 50 characters
- Prevents command injection

### 4. Secrets Management
- **File**: `.env` (600 permissions - owner only)
- API keys moved out of systemd service file
- `.env` added to `.gitignore`
- Service uses `EnvironmentFile=` directive

### 5. Audit Logging
- **File**: `logs/security.log`
- Logs all authentication failures
- Logs rate limit violations
- Logs validation failures
- 30-day retention via logrotate

### 6. Log Rotation
- **Config**: `config/logrotate.conf`
- Application logs: 14 days retention
- Security logs: 30 days retention
- Automatic compression

### 7. Systemd Security Hardening
- `NoNewPrivileges=true` - prevents privilege escalation
- `ProtectSystem=strict` - read-only root filesystem
- `ProtectHome=read-only` - home directory protection
- `MemoryMax=512M` - memory limits
- `CPUQuota=50%` - CPU throttling
- `RestrictAddressFamilies` - network restrictions

## File Structure

```
/home/perry/clawd/WEATHER_TRADER/
├── .env                          # Secrets (600 permissions)
├── .gitignore                    # Excludes .env and logs/
├── config/
│   ├── thresholds.json           # Trading config
│   └── logrotate.conf            # Log rotation rules
├── scripts/
│   ├── telegram-commands.js      # Main command handler (hardened)
│   ├── telegram-control.js       # Control commands (hardened)
│   ├── security-middleware.js    # Reusable security module
│   └── setup-security.sh         # One-time setup script
├── systemd/
│   └── weatherclaw.service       # Hardened service file
├── logs/
│   ├── security.log              # Audit trail (600 permissions)
│   └── *.log                     # Application logs
└── state/
    └── rate-limits.json          # Rate limit state
```

## Setup Instructions

### 1. Configure Environment

Edit `.env`:
```bash
# Required
AUTHORIZED_USER_ID=6166335177      # Your Telegram user ID
BANKRBOT_API_KEY=your_key_here     # Move from systemd file

# Optional
RATE_LIMIT_PER_MINUTE=10           # Adjust as needed
NODE_ENV=production
```

### 2. Run Setup Script

```bash
cd /home/perry/clawd/WEATHER_TRADER
chmod +x scripts/setup-security.sh
./scripts/setup-security.sh
```

This will:
- Set correct file permissions
- Install log rotation
- Install systemd service
- Verify script syntax
- Create security log

### 3. Start Service

```bash
sudo systemctl start weatherclaw
sudo systemctl enable weatherclaw
```

### 4. Monitor

```bash
# Service status
sudo systemctl status weatherclaw

# Application logs
sudo journalctl -u weatherclaw -f

# Security audit log
tail -f /home/perry/clawd/WEATHER_TRADER/logs/security.log
```

## Testing Security

### Test Authentication
From an unauthorized Telegram account:
```
/status
```
Expected: `⛔ Unauthorized. Your user ID is not whitelisted.`

### Test Rate Limiting
Send 11 commands rapidly:
```
/status
/status
... (11 times)
```
Expected: `⏱️ Rate limit exceeded. Wait 1 minute.`

### Test Command Validation
```
/status; rm -rf /
```
Expected: `❌ Unknown command: statusrmrf`

## Troubleshooting

### Service fails to start
```bash
# Check for syntax errors
node -c scripts/telegram-commands.js
node -c scripts/telegram-control.js

# Check systemd logs
sudo journalctl -u weatherclaw --no-pager -n 50
```

### Commands not working
1. Verify `AUTHORIZED_USER_ID` matches your Telegram ID
2. Check `logs/security.log` for auth failures
3. Ensure `.env` has 600 permissions

### Rate limits too strict
Edit `.env`:
```bash
RATE_LIMIT_PER_MINUTE=20
sudo systemctl restart weatherclaw
```

## Security Checklist

- [ ] `.env` created with `AUTHORIZED_USER_ID`
- [ ] `.env` has 600 permissions (`chmod 600 .env`)
- [ ] `.env` in `.gitignore`
- [ ] `setup-security.sh` run successfully
- [ ] systemd service installed and enabled
- [ ] log rotation configured
- [ ] Tested auth rejection from unauthorized user
- [ ] Tested rate limiting
- [ ] `logs/security.log` showing audit entries

## Migration from Old Setup

If upgrading from the unhardened version:

1. **Backup**: Copy your current `.env` (if exists) and service file
2. **Run setup**: Execute `scripts/setup-security.sh`
3. **Update OpenClaw config**: Add `TELEGRAM_USER_ID` environment variable
4. **Test**: Verify all commands work from your account
5. **Monitor**: Watch `security.log` for any issues

## Contact

For security issues or questions, check `logs/security.log` first, then review the OpenClaw documentation.