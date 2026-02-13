#!/bin/bash
# Weather Trader - Reference Implementation
# Source: Perry's research
# Threshold: 25% edge for balanced opportunity vs noise

# Config
THRESHOLD=25 # Min edge % (forecast prob - market implied)
MAX_BET_PCT=0.05 # Max 5% of portfolio per trade
PORTFOLIO=21900 # Your ~$21.9k
CITIES=("New_York" "Los_Angeles" "Chicago") # Add more as needed
SIMULATE=true # Set to false for live trades
LOG_FILE="weather-trades.log"

# Help/Args
if [[ "$1" == "--live" ]]; then SIMULATE=false; fi
if [[ "$1" == "--simulate" ]]; then SIMULATE=true; fi

echo "$(date): Starting scan" >> $LOG_FILE

# Step 1: Scan Polymarket for weather markets
MARKETS=$(./polymarket-scan.sh --tags=weather)

# Parse with jq
echo "$MARKETS" | jq -c '.[]' | while read -r market; do
    MARKET_ID=$(echo "$market" | jq -r '.market_id')
    QUESTION=$(echo "$market" | jq -r '.question')
    YES_PRICE=$(echo "$market" | jq -r '.yes_price')
    NO_PRICE=$(echo "$market" | jq -r '.no_price')
    CITY=$(echo "$market" | jq -r '.city')
    DATE=$(echo "$market" | jq -r '.date')

    # Implied probs
    IMPLIED_YES=$(awk "BEGIN {print $YES_PRICE * 100}")
    IMPLIED_NO=$(awk "BEGIN {print $NO_PRICE * 100}")

    # Step 2: Pull forecast (Open-Meteo)
    LAT_LONG=""
    case $CITY in
        "New_York") LAT_LONG="40.7128,-74.0060" ;;
        "Los_Angeles") LAT_LONG="34.0522,-118.2437" ;;
        "Chicago") LAT_LONG="41.8781,-87.6298" ;;
        *) continue ;;
    esac

    if [[ -z "$LAT_LONG" ]]; then continue; fi

    FORECAST=$(curl -s "https://api.open-meteo.com/v1/forecast?latitude=${LAT_LONG%%,*}&longitude=${LAT_LONG##*,}&daily=precipitation_probability_max&start_date=$DATE&end_date=$DATE&timezone=America/New_York")
    PROB_MAX=$(echo "$FORECAST" | jq -r '.daily.precipitation_probability_max[0]')

    if [[ "$PROB_MAX" == "null" ]]; then
        WTTR=$(curl -s "wttr.in/$CITY?format=3&date=$DATE")
        if [[ "$WTTR" == *"rain"* ]]; then PROB_MAX=70; else PROB_MAX=30; fi
    fi

    # Step 3: Calc edge
    EDGE_YES=$(awk "BEGIN {print $PROB_MAX - $IMPLIED_YES}")
    EDGE_NO=$(awk "BEGIN {print (100 - $PROB_MAX) - $IMPLIED_NO}")

    BEST_EDGE=0
    SIDE=""
    if (( $(echo "$EDGE_YES > $BEST_EDGE" | bc -l) )); then BEST_EDGE=$EDGE_YES; SIDE="YES"; fi
    if (( $(echo "$EDGE_NO > $BEST_EDGE" | bc -l) )); then BEST_EDGE=$EDGE_NO; SIDE="NO"; fi

    if (( $(echo "$BEST_EDGE >= $THRESHOLD" | bc -l) )); then
        BET_AMOUNT=$(awk "BEGIN {print $PORTFOLIO * $MAX_BET_PCT}")
        LOG="Edge $BEST_EDGE% on $QUESTION ($SIDE). Betting $BET_AMOUNT."
        
        if $SIMULATE; then
            echo "$(date): SIMULATE - $LOG" >> $LOG_FILE
        else
            echo "$(date): LIVE - $LOG" >> $LOG_FILE
            ./bankr-bet.sh --market "$MARKET_ID" --side "$SIDE" --amount "$BET_AMOUNT"
        fi
    fi
done

echo "$(date): Scan complete" >> $LOG_FILE
