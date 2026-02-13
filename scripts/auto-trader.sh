#!/bin/bash
#
# auto-trader.sh - Master automation script
# Runs 24/7: scans, monitors, alerts, executes
# 
# Usage: ./auto-trader.sh start|stop|status
#

set -e

ROOT="$(dirname "$0")/.."
PIDFILE="$ROOT/logs/auto-trader.pid"
LOGFILE="$ROOT/logs/auto-trader.log"

cd "$ROOT"

log() {
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] $1" | tee -a "$LOGFILE"
}

start() {
  if [ -f "$PIDFILE" ] && kill -0 $(cat "$PIDFILE") 2>/dev/null; then
    log "Auto-trader already running (PID: $(cat $PIDFILE))"
    return 1
  fi
  
  log "Starting WeatherClaw Auto-Trader..."
  
  # Start dip-buyer bot in background
  nohup python3 "$ROOT/scripts/dip-buyer-bot.py" >> "$ROOT/logs/dip-buyer.log" 2>&1 &
  DIP_PID=$!
  log "Dip-buyer bot started (PID: $DIP_PID)"
  
  # Start profit monitor in background
  nohup python3 "$ROOT/scripts/profit-monitor.py" >> "$ROOT/logs/profit-monitor.log" 2>&1 &
  PROFIT_PID=$!
  log "Profit monitor started (PID: $PROFIT_PID)"
  
  # Save master PID
  echo $$ > "$PIDFILE"
  log "Auto-trader master started (PID: $$)"
  
  # Run morning report scheduler
  while true; do
    # Morning report at 8am
    HOUR=$(date +%H)
    if [ "$HOUR" = "08" ]; then
      log "Running morning report..."
      node "$ROOT/scripts/telegram-commands.js" status >> "$LOGFILE" 2>&1
      sleep 3600  # Sleep rest of hour
    fi
    
    # Check every minute
    sleep 60
  done
}

stop() {
  if [ -f "$PIDFILE" ]; then
    MASTER_PID=$(cat "$PIDFILE")
    log "Stopping auto-trader (PID: $MASTER_PID)..."
    
    # Kill all child processes
    pkill -f "dip-buyer-bot.py" 2>/dev/null || true
    pkill -f "profit-monitor.py" 2>/dev/null || true
    
    rm -f "$PIDFILE"
    log "Auto-trader stopped"
  else
    log "Auto-trader not running"
  fi
}

status() {
  if [ -f "$PIDFILE" ] && kill -0 $(cat "$PIDFILE") 2>/dev/null; then
    log "Auto-trader: RUNNING (PID: $(cat $PIDFILE))"
    
    # Check components
    if pgrep -f "dip-buyer-bot.py" > /dev/null; then
      log "  - Dip-buyer: RUNNING"
    else
      log "  - Dip-buyer: STOPPED"
    fi
    
    if pgrep -f "profit-monitor.py" > /dev/null; then
      log "  - Profit monitor: RUNNING"
    else
      log "  - Profit monitor: STOPPED"
    fi
  else
    log "Auto-trader: STOPPED"
  fi
}

case "$1" in
  start)
    start
    ;;
  stop)
    stop
    ;;
  status)
    status
    ;;
  restart)
    stop
    sleep 2
    start
    ;;
  *)
    echo "Usage: $0 {start|stop|status|restart}"
    exit 1
    ;;
esac