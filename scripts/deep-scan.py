#!/usr/bin/env python3
"""
deep-scan.py - Deep analysis with weather API cross-check
Run via cron: 0 */6 * * * python3 scripts/deep-scan.py
"""

import requests
import json
from datetime import datetime
import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_FILE = os.path.join(BASE_DIR, "logs", "deep-scan.log")

def log(msg):
    entry = {"timestamp": datetime.now().isoformat(), "message": msg}
    print(json.dumps(entry))
    with open(LOG_FILE, 'a') as f:
        f.write(json.dumps(entry) + '\n')

def main():
    log("Deep scan: Analyzing temperature markets vs weather models...")
    
    # Fetch markets
    API_URL = "https://gamma-api.polymarket.com/markets"
    PARAMS = {"tag_id": 84, "closed": False, "active": True, "limit": 1000}
    
    try:
        resp = requests.get(API_URL, params=PARAMS, timeout=15)
        markets = resp.json()
        
        # Find markets with potential edge
        opportunities = []
        for m in markets:
            q = m.get('question', '').lower()
            if 'highest temperature' not in q:
                continue
            
            # Check for wide spreads (potential edge)
            bid = float(m.get('bestBid') or 0)
            ask = float(m.get('bestAsk') or 0)
            spread = ask - bid if ask > bid else 0
            
            if spread > 0.05:  # >5% spread
                opportunities.append({
                    'id': m['id'],
                    'question': m['question'][:60],
                    'bid': bid,
                    'ask': ask,
                    'spread': spread
                })
        
        log(f"Deep scan: {len(opportunities)} markets with wide spreads")
        
        # Would cross-reference with Open-Meteo here
        # For now, just log the candidates
        for opp in opportunities[:10]:
            log(f"  - {opp['question']}... Spread: {opp['spread']:.2%}")
        
        log("Deep scan complete - integrate Open-Meteo for full edge calc")
        
    except Exception as e:
        log(f"Deep scan error: {str(e)}")

if __name__ == '__main__':
    main()