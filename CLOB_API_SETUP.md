# Getting Polymarket CLOB API Credentials

## Prerequisites (You Have ✓)
- ✅ Funded wallet with USDC on Polygon
- ✅ Polymarket account connected to wallet
- ✅ Node.js environment with CLOB client installed

## Step-by-Step Instructions

### Step 1: Go to API Settings
1. Visit: **https://polymarket.com/settings/api-keys**
2. Sign in with your wallet if prompted
3. Connect your wallet (MetaMask, Rainbow, etc.)

### Step 2: Generate API Key
1. Click **"Create API Key"** or **"Generate New Key"**
2. Give it a name (e.g., "WeatherClaw Bot")
3. Copy the three credentials shown:
   - **API Key** (starts with something like `0x...` or alphanumeric)
   - **Secret** (long string)
   - **Passphrase** (shorter string)

⚠️ **IMPORTANT**: The Secret is only shown once. Copy it immediately!

### Step 3: Add to .env

Edit `/home/perry/clawd/WEATHER_TRADER/.env`:

```bash
# Add these lines (keep your existing config)
CLOB_API_KEY=your_api_key_here
CLOB_API_SECRET=your_secret_here
CLOB_API_PASSPHRASE=your_passphrase_here

# Wallet configuration (from MetaMask export)
POLYMARKET_PRIVATE_KEY=your_polygon_private_key_here
POLYMARKET_FUNDER_ADDRESS=your_funder_address_from_settings
POLYMARKET_SIGNATURE_TYPE=0  # 0 = standard EOA wallet

# Set execution provider
EXECUTION_PROVIDER=clob
```

### Step 4: Secure the File
```bash
chmod 600 /home/perry/clawd/WEATHER_TRADER/.env
```

### Step 5: Test Connection
```bash
cd /home/perry/clawd/WEATHER_TRADER
node scripts/clob-client.js open-orders
```

Expected output if working:
```json
{
  "orders": [],
  "status": "success"
}
```

Or if you have open orders, you'll see them listed.

---

## Getting Your Wallet Private Key

### From MetaMask:
1. Open MetaMask
2. Click the 3 dots next to your account
3. **Account Details** → **Export Private Key**
4. Enter password
5. Copy the private key (starts with `0x`)

### From Rainbow:
1. Open Rainbow app
2. Tap wallet → **Settings** → **Backup**
3. Show private key

⚠️ **SECURITY WARNINGS**:
- Never share your private key
- Never commit it to git
- Use a dedicated trading wallet (not your main wallet)
- The .env file has 600 permissions (only you can read it)

---

## Troubleshooting

### "API credentials not configured"
- Check that all three CLOB variables are set in .env
- Make sure there's no extra whitespace
- Verify the file was saved

### "Invalid API key" or "Unauthorized"
- Regenerate the API key on Polymarket
- Ensure your wallet is funded with USDC
- Check that the wallet connected to Polymarket matches the private key

### "Insufficient balance"
- You need USDC on Polygon, not just in your wallet
- Bridge from Ethereum if needed: https://portal.polygon.technology/bridge

---

## Quick Test Commands

Once credentials are set:

```bash
# Check if API is working
curl -H "POLYMARKET_API_KEY: $CLOB_API_KEY" \
     https://clob.polymarket.com/orders

# Or use the client
node scripts/clob-client.js orderbook <token_id>
```

Need help with a specific step?