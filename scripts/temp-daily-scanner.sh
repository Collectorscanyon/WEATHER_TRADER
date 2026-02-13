#!/bin/bash
#
# temp-daily-scanner.sh - Daily Temperature Market Scanner
# Precise Polymarket Gamma API integration with airport coordinates
# Scans every 6 hours for "Highest temperature in" markets
#

set -e

# Load airport coordinates
CONFIG_DIR="$(dirname "$0")/../config"
AIRPORTS_JSON="$CONFIG_DIR/airport-coordinates.json"

# Gamma API endpoint with weather category filter
GAMMA_API="https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume&ascending=false&offset=0&limit=100&category=weather"

# Alternative: Direct title filter
# GAMMA_API="https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume&ascending=false&offset=0&limit=100&title=Highest%20temperature%20in"

echo "Scanning Gamma API for daily temperature markets..." >&2

# Fetch markets
MARKETS_JSON=$(curl -s --max-time 15 "$GAMMA_API" 2>/dev/null || echo "[]")

# Check valid JSON
if ! echo "$MARKETS_JSON" | jq -e '.' >/dev/null 2>&1; then
  echo '{"scanTime": "'$(date -Iseconds)'", "markets": [], "totalFound": 0, "status": "error", "error": "Failed to fetch markets from Gamma API"}'
  exit 1
fi

# Load airport data for matching
AIRPORT_DATA=$(cat "$AIRPORTS_JSON" 2>/dev/null || echo '{"airports": {}}')

# Parse temperature markets with precise matching
echo "$MARKETS_JSON" | jq --argjson airports "$AIRPORT_DATA" '
  def get_airport_from_text(text):
    text | ascii_downcase |
    if test("la guardia|klga|lga"; "i") then "KLGA"
    elif test("sea-tac|ksea|sea"; "i") then "KSEA"
    elif test("dallas|kdfw|dfw"; "i") then "KDFW"
    elif test("miami|kmia|mia"; "i") then "KMIA"
    elif test("o'hare|kord|ord|chicago"; "i") then "KORD"
    elif test("atlanta|katl|atl"; "i") then "KATL"
    elif test("london|city|eglc"; "i") then "EGLC"
    elif test("seoul|gimpo|gmp|incheon|rksi"; "i") then "RKSI"
    elif test("toronto|cyyz|yyz"; "i") then "CYYZ"
    elif test("buenos aires|eze|sabe"; "i") then "SABE"
    elif test("ankara|esb|ltac"; "i") then "LTAC"
    elif test("wellington|wlg|nzwn"; "i") then "NZWN"
    elif test("auckland|akl|nzaa"; "i") then "NZAA"
    else null
    end;
  
  def parse_temp_buckets(question):
    question |
    # Match patterns like "7°C or below", "8-9°C", "10-11°F", "below 50°F"
    [capture("(?<lower>\\d+)[°\\s]*[CcFf]?\\s*(?:or\\s*)?below"; "i"),
     capture("(?<lower>\\d+)[°\\s]*[CcFf]?\\s*[-~to]\\s*(?<upper>\\d+)"; "i"),
     capture("above\\s*(?<lower>\\d+)"; "i")] |
    map(select(. != null)) |
    if length > 0 then .[0] else null end;
  
  [.[] | select(
    (.question // .title // "" | ascii_downcase | test("highest temperature|max temp|daily high|maximum|high temp"; "i")) or
    (.question // "" | test("on February"; "i"))
  ) | 
  (get_airport_from_text(.question + " " + .description)) as $icao |
  ($airports.airports[$icao] // null) as $airport |
  {
    id: .id,
    conditionId: (.conditionId // ""),
    tokenId: (.tokens[0].token_id // ""),
    question: (.question // .title // ""),
    description: (.description // ""),
    icao: $icao,
    location: ($airport.city // "Unknown"),
    coordinates: {
      lat: ($airport.latitude // null),
      lon: ($airport.longitude // null),
      timezone: ($airport.timezone // null)
    },
    tempBucket: parse_temp_buckets(.question),
    bestBid: (.bestBid // 0.5 | tonumber),
    bestAsk: (.bestAsk // 0.5 | tonumber),
    impliedProb: (((.bestBid // 0.5 | tonumber) + (.bestAsk // 0.5 | tonumber)) / 2 * 100 | round),
    endDate: (.endDate // .resolutionDate // ""),
    volume: (.volume // "0" | tonumber),
    slug: (.slug // ""),
    wundergroundUrl: (.description | capture("https://www\\.wunderground\\.com/history/daily/[^\\s]+"; "i") | .[0] // null)
  } | select(.icao != null)]
' | jq '{
  scanTime: "'$(date -Iseconds)'",
  markets: .,
  totalFound: length,
  status: "complete",
  scanParams: {
    api: "gamma-api.polymarket.com",
    category: "weather",
    filter: "highest temperature"
  }
}'

echo "Scan complete - found $(echo "$MARKETS_JSON" | jq 'length') total weather markets" >&2