#!/bin/bash
#
# polly-weather-scan.sh - Scan Polymarket for weather-related prediction markets
# Outputs: JSON array of weather markets with relevant metadata
#

set -e

# Weather-related keywords to search for
# Note: Using specific patterns to avoid matching "Ukraine" (contains "rain")
WEATHER_KEYWORDS="(rain[^k]|precipitation|snow|storm|tornado|temperature|celsius|fahrenheit|weather|forecast|sunny|cloudy|drought|flood|degrees|heat|cold|wind|humidity|atmospheric)"

# Exclude sports team names that contain weather words
EXCLUDE_PATTERN="carolina hurricanes|tampa bay lightning|oklahoma city thunder|miami heat|colorado avalanche|calgary flames|stanley cup|nba finals|nhl|win the.*cup|win the.*finals"

# Temp files
TEMP_FILE=$(mktemp)
MARKETS_TEMP=$(mktemp)
trap "rm -f $TEMP_FILE $MARKETS_TEMP" EXIT

echo "Scanning Polymarket for weather markets..." >&2

# Fetch active markets from Polymarket Gamma API
API_URL="https://gamma-api.polymarket.com/markets?active=true&closed=false&archived=false&limit=200"

MARKETS_JSON=$(curl -s --max-time 15 "$API_URL" 2>/dev/null || echo "[]")

# Check if we got valid JSON
if ! echo "$MARKETS_JSON" | jq -e '.' >/dev/null 2>&1; then
    echo '{"scanTime": "'$(date -Iseconds)'", "markets": [], "totalFound": 0, "status": "error", "error": "Failed to fetch markets"}'
    exit 1
fi

# Check if empty
if [ "$MARKETS_JSON" = "[]" ] || [ -z "$MARKETS_JSON" ]; then
    echo '{"scanTime": "'$(date -Iseconds)'", "markets": [], "totalFound": 0, "status": "complete"}'
    exit 0
fi

# Build markets array using jq for proper JSON handling
echo "$MARKETS_JSON" | jq --arg keywords "$WEATHER_KEYWORDS" --arg exclude "$EXCLUDE_PATTERN" '
    def match_weather(text; keywords):
        text | ascii_downcase | test(keywords; "i");
    
    def is_ukraine(text):
        text | ascii_downcase | test("ukraine|russia-ukraine|ukrainian"; "i");
    
    def get_location(title; description; slug):
        (title + " " + description + " " + slug) as $text |
        if ($text | ascii_downcase | test("new york|nyc|manhattan"; "i")) then "New York"
        elif ($text | ascii_downcase | test("los angeles|\\bla\\b"; "i")) then "Los Angeles"
        elif ($text | ascii_downcase | test("chicago"; "i")) then "Chicago"
        elif ($text | ascii_downcase | test("houston"; "i")) then "Houston"
        elif ($text | ascii_downcase | test("phoenix"; "i")) then "Phoenix"
        elif ($text | ascii_downcase | test("philadelphia"; "i")) then "Philadelphia"
        elif ($text | ascii_downcase | test("san antonio"; "i")) then "San Antonio"
        elif ($text | ascii_downcase | test("san diego"; "i")) then "San Diego"
        elif ($text | ascii_downcase | test("dallas"; "i")) then "Dallas"
        elif ($text | ascii_downcase | test("san jose"; "i")) then "San Jose"
        elif ($text | ascii_downcase | test("london"; "i")) then "London"
        elif ($text | ascii_downcase | test("paris"; "i")) then "Paris"
        elif ($text | ascii_downcase | test("tokyo"; "i")) then "Tokyo"
        elif ($text | ascii_downcase | test("seoul"; "i")) then "Seoul"
        elif ($text | ascii_downcase | test("buenos aires"; "i")) then "Buenos Aires"
        elif ($text | ascii_downcase | test("sydney"; "i")) then "Sydney"
        elif ($text | ascii_downcase | test("mumbai"; "i")) then "Mumbai"
        else null
        end;
    
    def get_market_type(text; keywords):
        text | ascii_downcase |
        if test("rain|precipitation|wet"; "i") then "precipitation"
        elif test("snow"; "i") then "snow"
        elif test("temp|temperature|celsius|fahrenheit"; "i") then "temperature"
        elif test("storm|hurricane|tornado|wind"; "i") then "storm"
        elif test("sun|sunny|clear"; "i") then "sunshine"
        else "general"
        end;
    
    def calc_implied_prob(ask; bid):
        ((ask + bid) / 2 * 100) | round;
    
    def is_sports_team(text; exclude):
        text | ascii_downcase | test(exclude; "i");
    
    [.[] | select(
        (.question // .title // "" | ascii_downcase | test($exclude; "i") | not) and
        (.description // "" | ascii_downcase | test($exclude; "i") | not) and
        (is_ukraine(.question // .title // .description // "") | not) and
        (match_weather(.question // .title // ""; $keywords) or
         match_weather(.description // ""; $keywords) or
         match_weather(.slug // ""; $keywords))
    ) | {
        id: (.conditionId // .id // ""),
        slug: (.slug // ""),
        title: (.question // .title // ""),
        description: (.description // ""),
        location: get_location(.question // .title // ""; .description // ""; .slug // ""),
        marketType: get_market_type(.question // .title // .description // ""; $keywords),
        impliedProbability: calc_implied_prob((.bestAsk // 0.5 | tonumber); (.bestBid // 0.5 | tonumber)),
        bestAsk: (.bestAsk // 0.5 | tonumber),
        bestBid: (.bestBid // 0.5 | tonumber),
        volume: (.volume // "0" | tonumber),
        liquidity: (.liquidity // "0" | tonumber),
        endDate: (.endDate // .resolutionDate // ""),
        active: (.active // true)
    }]
' > "$MARKETS_TEMP"

# Count markets found
MARKET_COUNT=$(jq 'length' "$MARKETS_TEMP")

# Build final output
jq -n \
    --arg scanTime "$(date -Iseconds)" \
    --slurpfile markets "$MARKETS_TEMP" \
    '{
        scanTime: $scanTime,
        markets: $markets[0],
        totalFound: ($markets[0] | length),
        status: "complete"
    }'

echo "Found $MARKET_COUNT weather markets" >&2
