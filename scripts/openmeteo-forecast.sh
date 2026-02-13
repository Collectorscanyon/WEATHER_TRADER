#!/bin/bash
#
# openmeteo-forecast.sh - Fetch precise forecasts for temperature markets
# Uses Open-Meteo API with ukmo_seamless and best_match models
#

set -e

CONFIG_DIR="$(dirname "$0")/../config"
AIRPORTS_JSON="$CONFIG_DIR/airport-coordinates.json"

# Read input (list of IC codes or full market data)
INPUT=$(cat)

# If input is just ICAO codes, look up coordinates
if echo "$INPUT" | jq -e 'if type == "array" and (.[0] | type == "string") then true else false end' >/dev/null 2>&1; then
  ICAO_LIST=$(echo "$INPUT" | jq -r '.[]')
else
  # Extract ICAO codes from market data
  ICAO_LIST=$(echo "$INPUT" | jq -r '.markets[]?.icao // .[]?' 2>/dev/null | grep -v null || echo "")
fi

if [ -z "$ICAO_LIST" ]; then
  echo '{"error": "No ICAO codes provided", "forecasts": []}'
  exit 1
fi

# Load airport data
AIRPORT_DATA=$(cat "$AIRPORTS_JSON")

# Build forecasts array
FORECASTS=()

for ICAO in $ICAO_LIST; do
  AIRPORT=$(echo "$AIRPORT_DATA" | jq -r ".airports[\"$ICAO\"] // empty")
  
  if [ -z "$AIRPORT" ] || [ "$AIRPORT" = "null" ]; then
    echo "Unknown airport: $ICAO" >&2
    continue
  fi
  
  LAT=$(echo "$AIRPORT" | jq -r '.latitude')
  LON=$(echo "$AIRPORT" | jq -r '.longitude')
  TZ=$(echo "$AIRPORT" | jq -r '.timezone')
  CITY=$(echo "$AIRPORT" | jq -r '.city')
  
  echo "Fetching forecast for $ICAO ($CITY): $LAT, $LON" >&2
  
  # Open-Meteo API with dual models as specified
  API_URL="https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&daily=temperature_2m_max&hourly=temperature_2m&models=ukmo_seamless,best_match&timezone=${TZ}&forecast_days=3"
  
  RESPONSE=$(curl -s --max-time 20 "$API_URL" 2>/dev/null || echo '{"error": "API failed"}')
  
  if echo "$RESPONSE" | jq -e '.error' >/dev/null 2>&1; then
    echo "Failed to fetch forecast for $ICAO" >&2
    continue
  fi
  
  # Calculate daily max from hourly if needed
  FORECAST=$(echo "$RESPONSE" | jq --arg icao "$ICAO" --arg city "$CITY" --arg lat "$LAT" --arg lon "$LON" '{
    icao: $icao,
    city: $city,
    latitude: ($lat | tonumber),
    longitude: ($lon | tonumber),
    daily: .daily,
    hourly: .hourly,
    models: [.hourly | keys[] | select(contains("temperature_2m_"))] | map(sub("temperature_2m_"; ""))
  }')
  
  FORECASTS+=("$FORECAST")
done

# Output combined forecasts
if [ ${#FORECASTS[@]} -eq 0 ]; then
  echo '{"forecasts": [], "status": "error", "error": "No forecasts retrieved"}'
else
  printf '%s\n' "${FORECASTS[@]}" | jq -s '{
    forecasts: .,
    status: "complete",
    fetchTime: "'$(date -Iseconds)'"
  }'
fi