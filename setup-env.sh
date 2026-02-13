#!/bin/bash
# WeatherClaw Environment Setup
# Run this to set up the environment variables

export BANKR_API_KEY="bk_YWENNRLHMYUV5XEKARDT56B22FFH9DUB"
export BANKRBOT_API_KEY="bk_YWENNRLHMYUV5XEKARDT56B22FFH9DUB"
export BANKRBOT_API_URL="https://api.bankr.bot"
export TELEGRAM_BOT_TOKEN="8540594069:AAGhgftM8lWoLMyeAh3l_Dx4Ph2DrZon0cA"
export TELEGRAM_CHAT_ID="6166335177"
export AUTHORIZED_USER_ID="6166335177"

echo "WeatherClaw environment variables set!"
echo "Bankr API Key: ${BANKR_API_KEY:0:20}..."
echo "Telegram Bot: @weather_claw_bot"
echo "Chat ID: $TELEGRAM_CHAT_ID"
