#!/bin/bash
#
# noaa-fetch.sh - Fetch weather forecasts for specified locations
# Uses wttr.in and Open-Meteo APIs (no API keys required)
#
# Usage: ./noaa-fetch.sh [location1] [location2] ...
#        or pipe JSON with "markets" array containing "location" fields
#

set -e

# Default cities if none provided (major US cities for common weather markets)
DEFAULT_CITIES=("New York" "Los Angeles" "Chicago" "Houston" "Phoenix" "Philadelphia" "San Antonio" "San Diego" "Dallas" "San Jose")

# Parse input - either command line args or JSON from stdin
CITIES=()

if [ $# -gt 0 ]; then
    # Command line arguments
    for city in "$@"; do
        CITIES+=("$city")
    done
else
    # Check if JSON is being piped in
    if [ ! -t 0 ]; then
        # Read from stdin and extract locations
        INPUT=$(cat)
        if echo "$INPUT" | jq -e '.markets' >/dev/null 2>&1; then
            # Extract unique locations from markets array
            while IFS= read -r location; do
                if [ -n "$location" ] && [ "$location" != "null" ]; then
                    CITIES+=("$location")
                fi
            done < <(echo "$INPUT" | jq -r '.markets[].location' | sort -u)
        fi
    fi
    
    # If still no cities, use defaults
    if [ ${#CITIES[@]} -eq 0 ]; then
        CITIES=("${DEFAULT_CITIES[@]}")
    fi
fi

# Output structure
echo "{"
echo '  "fetchTime": "'$(date -Iseconds)'",'
echo '  "forecasts": ['

FIRST=true
for city in "${CITIES[@]}"; do
    # URL encode the city name
    encoded_city=$(echo "$city" | sed 's/ /%20/g')
    
    # Fetch from wttr.in
    WTTRO_DATA=$(curl -s --max-time 10 "https://wttr.in/${encoded_city}?format=j1" 2>/dev/null || echo "{}")
    
    # Fetch from Open-Meteo for additional data
    # First geocode the city to get lat/lon
    GEO_DATA=$(curl -s --max-time 10 "https://geocoding-api.open-meteo.com/v1/search?name=${encoded_city}&count=1" 2>/dev/null || echo "{}")
    
    LAT=$(echo "$GEO_DATA" | jq -r '.results[0].latitude // empty' 2>/dev/null)
    LON=$(echo "$GEO_DATA" | jq -r '.results[0].longitude // empty' 2>/dev/null)
    
    OPEN_METEO_DATA="{}"
    if [ -n "$LAT" ] && [ -n "$LON" ]; then
        OPEN_METEO_DATA=$(curl -s --max-time 10 "https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&daily=precipitation_probability_max,temperature_2m_max,temperature_2m_min&timezone=auto" 2>/dev/null || echo "{}")
    fi
    
    # Calculate precipitation probability (prefer Open-Meteo, fallback to wttr.in)
    PRECIP_PROB=$(echo "$OPEN_METEO_DATA" | jq -r '.daily.precipitation_probability_max[0] // empty' 2>/dev/null)
    if [ -z "$PRECIP_PROB" ] || [ "$PRECIP_PROB" = "null" ]; then
        # Fallback to wttr.in weather codes
        WCODE=$(echo "$WTTRO_DATA" | jq -r '.weather[0].hourly[0].weatherCode // "0"' 2>/dev/null)
        # Rough mapping of weather codes to precipitation probability
        case "$WCODE" in
            176|185|263|266|281|284|293|296|299|302|305|308|311|314|317|320|323|326|329|332|335|338|350|353|356|359|362|365|368|371|374|377|386|389|392|395)
                PRECIP_PROB="80"
                ;;
            143|248|260)
                PRECIP_PROB="30"
                ;;
            *)
                PRECIP_PROB="10"
                ;;
        esac
    fi
    
    # Get temperature range
    TEMP_MAX=$(echo "$OPEN_METEO_DATA" | jq -r '.daily.temperature_2m_max[0] // empty' 2>/dev/null)
    TEMP_MIN=$(echo "$OPEN_METEO_DATA" | jq -r '.daily.temperature_2m_min[0] // empty' 2>/dev/null)
    
    if [ -z "$TEMP_MAX" ] || [ "$TEMP_MAX" = "null" ]; then
        TEMP_MAX=$(echo "$WTTRO_DATA" | jq -r '.weather[0].maxtempF // "N/A"' 2>/dev/null)
        TEMP_MIN=$(echo "$WTTRO_DATA" | jq -r '.weather[0].mintempF // "N/A"' 2>/dev/null)
        TEMP_UNIT="F"
    else
        TEMP_UNIT="C"
    fi
    
    # Get condition description
    CONDITION=$(echo "$WTTRO_DATA" | jq -r '.weather[0].hourly[0].weatherDesc[0].value // "Unknown"' 2>/dev/null)
    if [ -z "$CONDITION" ] || [ "$CONDITION" = "null" ]; then
        CONDITION="Unknown"
    fi
    
    # Build forecast object
    if [ "$FIRST" = true ]; then
        FIRST=false
    else
        echo ","
    fi
    
    cat << FORECAST_JSON
    {
      "location": $(echo "$city" | jq -R .),
      "precipitationProbability": $PRECIP_PROB,
      "temperatureMax": $(if [ "$TEMP_MAX" != "N/A" ]; then echo "$TEMP_MAX"; else echo "null"; fi),
      "temperatureMin": $(if [ "$TEMP_MIN" != "N/A" ]; then echo "$TEMP_MIN"; else echo "null"; fi),
      "temperatureUnit": "$TEMP_UNIT",
      "condition": $(echo "$CONDITION" | jq -R .),
      "sources": ["wttr.in", "open-meteo"],
      "confidence": $(if [ "$PRECIP_PROB" -ge 70 ] || [ "$PRECIP_PROB" -le 30 ]; then echo "80"; else echo "60"; fi)
    }
FORECAST_JSON
    
done

echo ""
echo "  ],"
echo '  "status": "complete"'
echo "}"
