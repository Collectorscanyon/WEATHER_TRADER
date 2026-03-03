#!/usr/bin/env python3
"""
dip-buyer-bot.py - Combined Dip Detection + Profit Alert System
Manual control - start/stop as needed

Features:
- 10s dip polling (15% threshold)
- 10min profit alerts (+20% / -30%)
- Tracks positions from positions.json
"""

import requests
import time
import json
import sys
import os
from collections import defaultdict
from datetime import datetime

# Configuration
API_URL = "https://gamma-api.polymarket.com/markets"
PARAMS = {
    "tag_id": 84,  # Weather
    "closed": False,
    "active": True,
    "limit": 1000
}

POLL_INTERVAL = 10  # seconds
PROFIT_INTERVAL = 600  # 10 minutes
DIP_THRESHOLD = 0.15  # 15%
PROFIT_GAIN_ALERT = 0.20  # +20%
PROFIT_LOSS_ALERT = -0.30  # -30%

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
LOG_FILE = os.path.join(BASE_DIR, "logs", "dip-buyer.log")

# State
PRICE_HISTORY = defaultdict(lambda: defaultdict(float))
LAST_PROFIT_CHECK = 0
POSITIONS = []

def log(level, msg, data=None):
    """Log to console and file"""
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
    """Load tracked positions from file"""
    global POSITIONS
    try:
        with open(POSITIONS_FILE, 'r') as f:
            data = json.load(f)
            POSITIONS = data.get('positions', [])
            log('INFO', f'Loaded {len(POSITIONS)} positions', None)
    except FileNotFoundError:
        log('WARN', 'No positions.json found - create it to enable profit alerts', None)
        POSITIONS = []

def get_mid_price(bid, ask):
    """Calculate mid price"""
    bid_f = float(bid) if bid else 0
    ask_f = float(ask) if ask else 0
    if bid_f > 0 and ask_f > 0:
        return (bid_f + ask_f) / 2
    return bid_f or ask_f

def is_temp_market(question):
    """Check if market is temperature-related"""
    keywords = ['highest temperature', 'max temp', 'daily high', 'highest temp', 'maximum temperature']
    q_lower = question.lower()
    return any(kw in q_lower for kw in keywords)

def poll_dips():
    """Check for price dips from recent highs"""
    try:
        resp = requests.get(API_URL, params=PARAMS, timeout=15)
        resp.raise_for_status()
        markets = resp.json()
        
        dip_alerts = []
        
        for market in markets:
            m_id = market.get('id')
            question = market.get('question', '')
            
            if not is_temp_market(question):
                continue
            
            best_bid = market.get('bestBid')
            best_ask = market.get('bestAsk')
            mid = get_mid_price(best_bid, best_ask)
            
            if mid is None or mid <= 0:
                continue
            
            # Track high
            high = PRICE_HISTORY[m_id]['mid']
            
            if mid > high:
                PRICE_HISTORY[m_id]['mid'] = mid
                PRICE_HISTORY[m_id]['timestamp'] = datetime.now().isoformat()
            elif high > 0 and (high - mid) / high >= DIP_THRESHOLD:
                dip_pct = (high - mid) / high * 100
                alert = f"🚨 DIP: {question[:50]}... @ {mid:.3f}¢ (was {high:.3f}¢, -{dip_pct:.1f}%)"
                dip_alerts.append(alert)
                log('DIP', alert, {'market_id': m_id, 'mid': mid, 'high': high})
        
        if dip_alerts:
            print("\n" + "="*70)
            for alert in dip_alerts:
                print(alert)
            print("="*70 + "\n")
            
    except Exception as e:
        log('ERROR', f'Dip poll error: {str(e)}', None)

def check_profits():
    """Check P&L on open positions every 10 min"""
    global LAST_PROFIT_CHECK
    
    if time.time() - LAST_PROFIT_CHECK < PROFIT_INTERVAL:
        return
    
    LAST_PROFIT_CHECK = time.time()
    
    if not POSITIONS:
        return
    
    try:
        resp = requests.get(API_URL, params=PARAMS, timeout=15)
        markets = resp.json()
        
        # Build price lookup
        market_prices = {}
        for m in markets:
            m_id = m.get('id')
            market_prices[m_id] = {
                'bid': m.get('bestBid'),
                'ask': m.get('bestAsk'),
                'mid': get_mid_price(m.get('bestBid'), m.get('bestAsk'))
            }
        
        profit_alerts = []
        
        for pos in POSITIONS:
            m_id = pos.get('market_id')
            entry = pos.get('entry_price', 0)
            
            current = market_prices.get(m_id, {}).get('mid')
            if current is None or entry <= 0:
                continue
            
            pnl = (current - entry) / entry
            
            if pnl >= PROFIT_GAIN_ALERT:
                alert = f"💰 PROFIT: {pos.get('market_title', m_id)[:40]}... UP {pnl:.1%} to {current:.3f}¢"
                profit_alerts.append(alert)
                log('PROFIT', alert, {'market_id': m_id, 'pnl': pnl, 'current': current})
            elif pnl <= PROFIT_LOSS_ALERT:
                alert = f"🛑 LOSS: {pos.get('market_title', m_id)[:40]}... DOWN {pnl:.1%} to {current:.3f}¢"
                profit_alerts.append(alert)
                log('LOSS', alert, {'market_id': m_id, 'pnl': pnl, 'current': current})
        
        if profit_alerts:
            print("\n" + "="*70)
            for alert in profit_alerts:
                print(alert)
            print("="*70 + "\n")
            
    except Exception as e:
        log('ERROR', f'Profit check error: {str(e)}', None)

def main():
    """Main loop"""
    log('INFO', 'Dip Buyer Bot + Profit Alert started', {
        'poll_interval': POLL_INTERVAL,
        'profit_interval': PROFIT_INTERVAL,
        'dip_threshold': DIP_THRESHOLD
    })
    
    load_positions()
    
    try:
        while True:
            poll_dips()
            check_profits()
            time.sleep(POLL_INTERVAL)
    except KeyboardInterrupt:
        log('INFO', 'Bot stopped by user', None)
        sys.exit(0)

if __name__ == '__main__':
    main()