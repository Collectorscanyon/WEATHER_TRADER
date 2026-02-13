# WeatherClaw Dashboard Deployment Pack

## Architecture
- **Frontend (static/PWA):** `dashboard/frontend` → Vercel
- **Backend (Node + WS):** `dashboard/server.js` → Render or Fly.io
- Frontend connects to backend websocket via:
  - query override: `?ws=wss://<backend-host>`
  - persisted in localStorage (`weatherclaw_ws_url`)

---

## 1) Deploy Frontend (Vercel)
1. Create new Vercel project from repo.
2. Set **Root Directory** = `dashboard/frontend`.
3. Framework preset: **Other** (static).
4. Deploy.
5. Open deployed URL once with websocket override:
   - `https://<vercel-url>/?ws=wss://<backend-url>`

> This stores WS URL in browser for future visits.

---

## 2) Deploy Backend (Render)
1. In Render, create **Web Service** from repo.
2. Root Directory: `dashboard`
3. Build Command: `npm install`
4. Start Command: `node server.js`
5. Add env vars:
   - `DASHBOARD_HOST=0.0.0.0`
   - `DASHBOARD_PORT=10000` (Render default)
   - `BANKRBOT_API_KEY=<secret>`
   - `BANKRBOT_API_URL=https://api.bankr.bot`
   - `DASHBOARD_PASSWORD=<strong-password>`
   - `DASHBOARD_TAILSCALE_ONLY=false` (if using password fallback)

Optional: use `render.yaml` in `dashboard/`.

---

## 3) Deploy Backend (Fly.io alternative)
1. `cd dashboard`
2. `fly launch --copy-config --ha=false`
3. `fly secrets set BANKRBOT_API_KEY=... DASHBOARD_PASSWORD=...`
4. `fly deploy`

Uses `fly.toml` + `Dockerfile`.

---

## 4) Security (Option C)
### Primary: Tailscale
- Keep backend private to tailnet if possible (or behind Tailscale Funnel/serve policy).
- If routed through Tailscale-only path, set `DASHBOARD_TAILSCALE_ONLY=true`.

### Fallback: Password auth
- Set `DASHBOARD_PASSWORD`.
- Backend enforces HTTP Basic auth when password is present.

Recommended: both enabled where infra allows.

---

## 5) Env Checklist
- [ ] `BANKRBOT_API_KEY`
- [ ] `BANKRBOT_API_URL`
- [ ] `DASHBOARD_HOST=0.0.0.0`
- [ ] `DASHBOARD_PORT` (platform default)
- [ ] `DASHBOARD_PASSWORD` (required for public URL)
- [ ] `DASHBOARD_TAILSCALE_ONLY` (`true` for private tailnet-only)

---

## 6) Quick Test URLs
- Backend health-ish: `https://<backend-url>/api/ticker`
- Calibration API: `https://<backend-url>/api/calibration`
- Frontend live: `https://<vercel-url>/?ws=wss://<backend-url>`

---

## 7) Smoke Test
1. Open frontend URL with `?ws=...`.
2. Confirm WS updates (ticker/logs/positions).
3. Click **Scan** and verify chart + logs update.
4. Open Calibration panel: verify overview/table/charts load.
5. Toggle Auto ON/OFF and verify status updates.
