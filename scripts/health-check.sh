#!/bin/bash
# health-check.sh - Monitor Weather Trader Bot health
# Run via cron every 5 minutes

BOT_DIR="/home/perry/clawd/WEATHER_TRADER"
LOG_FILE="$BOT_DIR/logs/health-check.log"
PID_FILE="/tmp/weather-trader.pid"
ALERT_THRESHOLD=30  # Minutes since last activity

# Create log file if not exists
touch "$LOG_FILE"

# Function to log with timestamp
log() {
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" >> "$LOG_FILE"
}

# Check if bot is running via cron
check_cron() {
    if crontab -l 2>/dev/null | grep -q "clob-trader.js"; then
        return 0
    else
        return 1
    fi
}

# Check if bot processes are running
check_processes() {
    local count=$(pgrep -f "clob-trader.js" | wc -l)
    if [ "$count" -gt 0 ]; then
        echo "$count"
        return 0
    else
        return 1
    fi
}

# Check last log entry
check_last_activity() {
    local last_log="$BOT_DIR/logs/autonomous.log"
    if [ -f "$last_log" ]; then
        local last_entry=$(stat -c %Y "$last_log" 2>/dev/null || stat -f %m "$last_log" 2>/dev/null)
        local now=$(date +%s)
        local diff=$(( (now - last_entry) / 60 ))
        echo "$diff"
    else
        echo "999"  # No log file = very stale
    fi
}

# Check disk space
check_disk() {
    local usage=$(df "$BOT_DIR" | tail -1 | awk '{print $5}' | sed 's/%//')
    if [ "$usage" -gt 90 ]; then
        echo "$usage"
        return 1
    fi
    return 0
}

# Main health check
main() {
    log "=== Health Check ==="
    
    # Check 1: Cron jobs installed
    if check_cron; then
        log "✅ Cron jobs installed"
    else
        log "⚠️  No cron jobs found - bot may not be scheduled"
    fi
    
    # Check 2: Processes running
    local proc_count=$(check_processes)
    if [ $? -eq 0 ]; then
        log "✅ $proc_count bot process(es) running"
    else
        log "⚠️  No bot processes running (may be between cron runs)"
    fi
    
    # Check 3: Last activity
    local last_activity=$(check_last_activity)
    if [ "$last_activity" -lt "$ALERT_THRESHOLD" ]; then
        log "✅ Last activity: ${last_activity} min ago"
    else
        log "⚠️  Last activity: ${last_activity} min ago (threshold: ${ALERT_THRESHOLD})"
        # Could send Telegram alert here
    fi
    
    # Check 4: Disk space
    if check_disk; then
        log "✅ Disk space OK"
    else
        local usage=$(check_disk)
        log "❌ Disk space critical: ${usage}%"
    fi
    
    # Check 5: Log file size
    local log_size=$(du -m "$BOT_DIR/logs/autonomous.log" 2>/dev/null | cut -f1)
    if [ -n "$log_size" ] && [ "$log_size" -gt 100 ]; then
        log "⚠️  Log file large: ${log_size}MB (consider rotation)"
    fi
    
    # Check 6: State files exist
    local state_files=("positions.json" "seen_markets.json" "ml-forecaster.json")
    local missing=0
    for file in "${state_files[@]}"; do
        if [ ! -f "$BOT_DIR/state/$file" ]; then
            log "⚠️  Missing state file: $file"
            ((missing++))
        fi
    done
    if [ $missing -eq 0 ]; then
        log "✅ All state files present"
    fi
    
    # Check 7: .env file
    if [ -f "$BOT_DIR/.env" ]; then
        log "✅ .env file present"
    else
        log "❌ .env file missing!"
    fi
    
    log "=== Check Complete ==="
    log ""
}

# Run main check
main

exit 0