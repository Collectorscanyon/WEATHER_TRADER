# 2026-02-12 - Fixed CLOB API Key 400 Error

## Problem
The 400 "Bad Request" error ("Could not create api key") occurred when calling `createOrDeriveApiKey()`. This happens because:
- The method tries to CREATE a new key first
- If a key already exists for nonce 0, creation fails with 400
- The error blocked all authenticated operations (trading)

## Solution
Updated `initClobClient()` to:
1. **Cache credentials** - Store in `state/.clob-creds.json`
2. **Derive first** - Try `deriveApiKey()` before `createApiKey()`
3. **Create only if missing** - Only create if derive fails
4. **Reuse cached** - Skip API calls if credentials exist

## Code Changes

### Added Credential Cache Functions
```javascript
const CRED_PATH = path.join(ROOT, 'state', '.clob-creds.json');

async function loadCreds() {
  // Load from file, return null if not exists
}

async function saveCreds(creds) {
  // Save to file with 600 permissions
}
```

### Updated initClobClient()
```javascript
async function initClobClient() {
  // Step 1: Try cached credentials
  let creds = await loadCreds();
  if (creds) return new ClobClient(...);
  
  // Step 2: Try to derive existing key
  try {
    const derived = await tempClient.deriveApiKey();
    if (derived.key) {
      await saveCreds(derived);
      return new ClobClient(...);
    }
  } catch (err) {
    // Key doesn't exist yet
  }
  
  // Step 3: Create new key
  const created = await tempClient.createApiKey();
  await saveCreds(created);
  return new ClobClient(...);
}
```

## Benefits

1. **No more 400 errors** - Derive before create
2. **Faster startup** - Cached credentials skip API calls
3. **Persistent** - Credentials survive restarts
4. **Secure** - 600 permissions on cache file

## Files Modified
- `scripts/clob-trader.js` - Updated initClobClient()
- `.gitignore` - Added `state/.clob-creds.json`

## Security
- Credentials cached with `mode: 0o600` (owner only)
- Added to `.gitignore`
- Stored in `state/` directory (already secure)

## Testing
```bash
# First run - will create/derive key
node scripts/clob-trader.js --scan

# Subsequent runs - uses cached credentials
node scripts/clob-trader.js --scan
```

## Troubleshooting

If still getting 400 errors:
1. Delete cache: `rm state/.clob-creds.json`
2. Check wallet has MATIC for gas
3. Verify private key is correct
4. Try with fresh nonce: `createApiKey(1)`