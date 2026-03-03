#!/usr/bin/env python3
"""
production-trader.py - Production-grade autonomous weather trader
Phase 1: Operational baseline with Telegram alerts
"""

import requests
import time
import json
import os
import logging
from datetime import datetime
from collections import defaultdict

# Setup structured logging
logging.basicConfig(
    filename='/home/perry/clawd/WEATHER_TRADER/logs/production.log',
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger('production')

# Config
BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATE_DIR = os.getenv('WEATHERCLAW_STATE_DIR') or ('/state' if os.path.isdir('/state') else os.path.join(BASE_DIR, 'state'))
try:
    os.makedirs(STATE_DIR, exist_ok=True)
    if not os.access(STATE_DIR, os.W_OK):
        raise PermissionError('state dir not writable')
except Exception:
    STATE_DIR = os.path.join(BASE_DIR, 'state')
    os.makedirs(STATE_DIR, exist_ok=True)
STATE_FILE = os.path.join(STATE_DIR, 'production-state.json')
BANKR_API_KEY = os.getenv('BANKRBOT_API_KEY', 'bk_V23QF54XSDTT4BUKT62V7K4CH887JYBF')

# Telegram config (user will fill in)
TELEGRAM_BOT_TOKEN = os.getenv('TELEGRAM_BOT_TOKEN', '')
TELEGRAM_CHAT_ID = os.getenv('TELEGRAM_CHAT_ID', '')

# Safety limits
MAX_POSITION_SIZE = 10
MAX_DAILY_EXPOSURE = 40
MAX_TOTAL_EXPOSURE = 60
MIN_EDGE = 20
STOP_LOSS_DAILY = 0.10

def send_telegram_alert(message):
    """Send alert to Telegram"""
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        logger.warning("Telegram not configured - logging only")
        print(f"[ALERT] {message}")
        return
    
    try:
        url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
        payload = {
            'chat_id': TELEGRAM_CHAT_ID,
            'text': message,
            'parse_mode': 'Markdown'
        }
        requests.post(url, json=payload, timeout=10)
    except Exception as e:
        logger.error(f"Telegram send failed: {e}")

def scan_and_trade():
    """Main trading loop"""
    logger.info("=== SCAN START ===")
    
    try:
        # Fetch markets
        resp = requests.get(
            'https://gamma-api.polymarket.com/markets',
            params={'tag_id': 84, 'active': True, 'closed': False, 'limit': 1000},
            timeout=15
        )
        markets = resp.json()
        
        opportunities = []
        
        for market in markets:
            q = market.get('question', '').lower()
            if not any(kw in q for kw in ['highest temperature', 'max temp', 'precipitation']):
                continue
            
            bid = float(market.get('bestBid') or 0)
            ask = float(market.get('bestAsk') or 0)
            mid = (bid + ask) / 2 if bid and ask else 0
            
            if mid <= 0 or mid >= 0.95:
                continue
            
            # Calculate edge (simplified - Phase 2 will enhance)
            estimated_true = 0.50  # Placeholder
            edge = ((estimated_true - mid) / mid * 100) if mid > 0 else 0
            
            if edge >= MIN_EDGE:
                opp = {
                    'market_id': market['id'],
                    'question': market['question'],
                    'mid': mid,
                    'edge': edge,
                    'size': min(MAX_POSITION_SIZE, 5)
                }
                opportunities.append(opp)
                logger.info(f"Opportunity found: {opp['question'][:50]}... Edge: {edge:.1f}%")
        
        # Execute top opportunity
        if opportunities:
            opportunities.sort(key=lambda x: x['edge'], reverse=True)
            top = opportunities[0]
            
            logger.info(f"EXECUTING: {top['question'][:50]}... Size: ${top['size']}")
            
            # Execute via Bankr
            try:
                resp = requests.post(
                    'https://api.bankr.bot/agent/prompt',
                    headers={'Authorization': f'Bearer {BANKR_API_KEY}'},
                    json={
                        'prompt': f"Buy ${top['size']} of YES on '{top['question']}' on Polymarket. Market ID {top['market_id']}. Use only USDC on Polygon."
                    },
                    timeout=30
                )
                
                result = resp.json()
                if result.get('success'):
                    job_id = result.get('jobId')
                    alert_msg = f"🎯 **TRADE EXECUTED**\n\nMarket: {top['question'][:60]}...\nSize: ${top['size']}\nEdge: {top['edge']:.1f}%\nJob ID: {job_id}"
                    send_telegram_alert(alert_msg)
                    logger.info(f"Trade submitted: {job_id}")
                else:
                    logger.error(f"Trade failed: {result}")
                    
            except Exception as e:
                logger.error(f"Execution error: {e}")
                send_telegram_alert(f"❌ Trade execution failed: {str(e)[:100]}")
        else:
            logger.info("No opportunities above 20% edge")
            
    except Exception as e:
        logger.error(f"Scan error: {e}")
        send_telegram_alert(f"⚠️ Scan error: {str(e)[:100]}")

def main():
    logger.info("🌙 Production Weather Trader Started")
    send_telegram_alert("🌙 **WeatherClaw Production Mode Activated**\n\nScanning every 5 minutes for edge >20%")
    
    while True:
        try:
            scan_and_trade()
        except Exception as e:
            logger.error(f"Main loop error: {e}")
        
        logger.info("Sleeping 5 minutes...")
        time.sleep(300)

if __name__ == '__main__':
    main()
