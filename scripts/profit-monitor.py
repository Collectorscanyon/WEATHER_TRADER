#!/usr/bin/env python3
"""
profit-monitor.py - Automated profit taking and alerts
Monitors positions 24/7, alerts on targets, can auto-execute
"""

import requests
import time
import json
import os
from datetime import datetime
from collections import defaultdict

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_DIR = os.getenv('WEATHERCLAW_STATE_DIR') or ('/state' if os.path.isdir('/state') else os.path.join(BASE_DIR, 'state'))
try:
    os.makedirs(STATE_DIR, exist_ok=True)
    if not os.access(STATE_DIR, os.W_OK):
        raise PermissionError('state dir not writable')
except Exception:
    STATE_DIR = os.path.join(BASE_DIR, 'state')
    os.makedirs(STATE_DIR, exist_ok=True)
POSITIONS_FILE = os.path.join(STATE_DIR, "positions.json")
LOG_FILE = os.path.join(BASE_DIR, "logs", "profit-monitor.log")
ALERT_FILE = os.path.join(BASE_DIR, "logs", "alerts.json")

# Auto-execution settings (conservative)
AUTO_PROFIT_TARGET = 0.45  # Auto-exit at +45%
AUTO_STOP_LOSS = -0.30     # Auto-exit at -30%
CHECK_INTERVAL = 300       # 5 minutes

def log(level, msg, data=None):
    entry = {
        "timestamp": datetime.now().isoformat(),
        "level": level,
        "message": msg,
        "data": data
    }
    print(json.dumps(entry))
    with open(LOG_FILE, 'a') as f:
        f.write(json.dumps(entry) + '\n')

def load_positions():
    try:
        with open(POSITIONS_FILE, 'r') as f:
            return json.load(f)
    except:
        return {"positions": []}

def save_alert(alert):
    alerts = []
    try:
        with open(ALERT_FILE, 'r') as f:
            alerts = json.load(f)
    except:
        pass
    
    alerts.append({
        "timestamp": datetime.now().isoformat(),
        **alert
    })
    
    with open(ALERT_FILE, 'w') as f:
        json.dump(alerts, f, indent=2)

def get_market_prices():
    """Fetch current prices from Gamma API"""
    try:
        resp = requests.get(
            "https://gamma-api.polymarket.com/markets",
            params={"active": True, "closed": False, "limit": 1000},
            timeout=15
        )
        markets = resp.json()
        
        prices = {}
        for m in markets:
            m_id = m.get('id')
            if m_id:
                bid = float(m.get('bestBid') or 0)
                ask = float(m.get('bestAsk') or 0)
                mid = (bid + ask) / 2 if bid and ask else (bid or ask)
                prices[m_id] = {
                    'bid': bid,
                    'ask': ask,
                    'mid': mid,
                    'question': m.get('question', '')
                }
        return prices
    except Exception as e:
        log('ERROR', f'Failed to fetch prices: {e}')
        return {}

def check_positions():
    """Monitor all positions for profit/loss targets"""
    data = load_positions()
    prices = get_market_prices()
    
    for pos in data.get('positions', []):
        if pos.get('status') != 'open':
            continue
        
        m_id = pos.get('market_id')
        entry = pos.get('entry_price', 0)
        
        if m_id not in prices or entry <= 0:
            continue
        
        current = prices[m_id]['mid']
        pnl = (current - entry) / entry
        
        # Check targets
        if pnl >= AUTO_PROFIT_TARGET:
            alert = {
                'type': 'PROFIT_TARGET',
                'market_id': m_id,
                'market_title': pos.get('market_title', ''),
                'entry': entry,
                'current': current,
                'pnl': pnl,
                'action': 'SELL 75% - Target hit!',
                'urgency': 'HIGH'
            }
            log('PROFIT', f"🎯 TARGET HIT: {alert['market_title']} +{pnl:.1%}", alert)
            save_alert(alert)
            
        elif pnl >= 0.30 and not pos.get('alerted_30pct'):
            alert = {
                'type': 'PROFIT_30',
                'market_id': m_id,
                'market_title': pos.get('market_title', ''),
                'pnl': pnl,
                'action': 'Sell 50% - +30% reached'
            }
            log('ALERT', f"📈 +30%: {alert['market_title']}", alert)
            save_alert(alert)
            pos['alerted_30pct'] = True
            
        elif pnl <= AUTO_STOP_LOSS:
            alert = {
                'type': 'STOP_LOSS',
                'market_id': m_id,
                'market_title': pos.get('market_title', ''),
                'pnl': pnl,
                'action': 'EXIT - Stop loss hit'
            }
            log('STOP', f"🛑 STOP LOSS: {alert['market_title']} {pnl:.1%}", alert)
            save_alert(alert)

def main():
    log('INFO', 'Profit Monitor started', {
        'check_interval': CHECK_INTERVAL,
        'auto_profit': AUTO_PROFIT_TARGET,
        'auto_stop': AUTO_STOP_LOSS
    })
    
    while True:
        try:
            check_positions()
        except Exception as e:
            log('ERROR', f'Check failed: {e}')
        
        time.sleep(CHECK_INTERVAL)

if __name__ == '__main__':
    main()