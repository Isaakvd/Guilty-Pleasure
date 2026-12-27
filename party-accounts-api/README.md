# Party Accounts API (Cloudflare Workers + D1)

Zero-dependency shared accounts and lifetime stats API for **Guilty Tracker** and **Party Hub Games**. Runs entirely on the **Cloudflare Workers + D1 Free tier**.

## Quick Setup (5 minutes, Free)

### 1. Create the D1 Database
In the **Cloudflare Dashboard**:
1. Go to **Storage & Databases → D1 SQL Database → Create**.
2. Name it `party-accounts-db`.
3. Copy its **Database ID** and paste it into `party-accounts-api/wrangler.jsonc` (`database_id`).
4. Open the database's **Console** tab and run the SQL from `migrations/0001_init.sql` (or run via CLI below).

### 2. Deploy the Worker

#### Option A: Deploy directly from GitHub (No Node.js needed)
1. Push this repo to GitHub.
2. Go to **Workers & Pages → Create → Workers → Connect to Git**.
3. Select this repository and set **Root directory** to `party-accounts-api`.
4. Deploy and copy your Worker URL (e.g., `https://party-accounts-api.<your-subdomain>.workers.dev`).

#### Option B: Deploy from terminal (with Node.js)
```powershell
cd party-accounts-api
npx wrangler login
npx wrangler d1 create party-accounts-db
# Update database_id in wrangler.jsonc, then:
npx wrangler d1 execute party-accounts-db --remote --file=./migrations/0001_init.sql
npx wrangler deploy
```

### 3. Connect Guilty Tracker (and Party Hub Games)
1. Open `js/accounts-client.js` and set `ACCOUNTS_API_URL` to your Worker URL:
   ```js
   export const ACCOUNTS_API_URL = "https://party-accounts-api.<your-subdomain>.workers.dev";
   ```
2. Optionally restrict `ALLOWED_ORIGINS` in `wrangler.jsonc` to a comma-separated list of your frontend origins:
   ```jsonc
   "ALLOWED_ORIGINS": "https://your-guilty-tracker.vercel.app,https://your-party-hub.vercel.app,http://127.0.0.1:8080"
   ```
3. To connect **Party Hub Games**, copy `js/accounts-client.js` into that project and call `recordMatch({ matchKey, platform: "party_hub", gameMode, playerCount, score, placement })` when a match ends.

## Endpoints

- `GET /health` — Service check
- `POST /api/auth/register` — Create profile, return one-time Sync Code & session token
- `POST /api/auth/sync-login` — Sign in on any device/platform with a Sync Code
- `POST /api/auth/logout` — Revoke current session
- `GET /api/me` — Profile + combined stats + per-platform/per-mode breakdown
- `PATCH /api/me` — Update `displayName` and `avatarColor`
- `POST /api/matches/record` — Save a finished match result (idempotent via `matchKey`)
- `GET /api/me/history?limit=20` — Recent matches across both platforms
- `GET /api/leaderboard?platform=all&mode=all&limit=25` — Top players leaderboard
