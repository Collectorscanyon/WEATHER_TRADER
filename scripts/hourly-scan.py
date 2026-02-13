#!/usr/bin/env python3
"""
hourly-scan.py - Quick scan for new temperature markets
Run via cron: 0 * * * * python3 scripts/hourly-scan.py
"""

import requests
import json
from datetime import datetime
import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOG_FILE = os.path.join(BASE_DIR, "logs", "hourly-scan.log")

def log(msg):
    entry = {"timestamp": datetime.now().isoformat(), "message": msg}
    print(json.dumps(entry))
    with open(LOG_FILE, 'a') as f:
        f.write(json.dumps(entry) + '\n')

def main():
    API_URL = "https://gamma-api.polymarket.com/markets"
    PARAMS = {
        "tag_id": 84,  # Weather
        "closed": False,
        "active": True,
        "limit": 1000
    }
    
    try:
        resp = requests.get(API_URL, params=PARAMS, timeout=15)
        resp.raise_for_status()
        markets = resp.json()
        
        # Filter for temperature markets
        temp_markets = []
        for m in markets:
            q = m.get('question', '').lower()
            if any(kw in q for kw in ['highest temperature', 'max temp', 'daily high']):
                temp_markets.append({
                    'id': m['id'],
                    'question': m['question'][:80],
                    'volume': m.get('volume', 0),
                    'end_date': m.get('endDate')
                })
        
        log(f"Hourly scan: {len(temp_markets)} temperature markets found")
        
        # Alert on new high-volume markets
        high_volume = [m for m in temp_markets if float(m['volume']) > 50000]
        if high_volume:
            log(f"High volume markets: {len(high_volume)}")
            for m in high_volume[:5]:
                log(f"  - {m['question']}... (Vol: {m['volume']})")
        
    except Exception as e:
        log(f"Hourly scan error: {str(e)}")

if __name__ == '__main__':
    main()