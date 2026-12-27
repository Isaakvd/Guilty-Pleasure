# Guilty Tracker — Free Dedicated WebSocket Server (Cloudflare Workers)

This folder contains a zero-dependency **Cloudflare Worker + Durable Objects** WebSocket relay server that runs on the **Cloudflare Workers Free plan** (no credit card required, zero cold starts, built-in WebSocket hibernation).

## How to Deploy (2 minutes, Free)

### Option A: Deploy directly from GitHub (No Node.js needed!)
1. Push this repo to GitHub.
2. Create a free account at [dash.cloudflare.com](https://dash.cloudflare.com).
3. Go to **Workers & Pages** → **Create** → **Workers** → **Connect to Git**.
4. Select your Guilty Tracker repository.
5. Set **Root directory** to `ws-server` and click **Deploy**.
6. Copy your new Worker URL (e.g., `https://guilty-tracker-ws.<your-subdomain>.workers.dev`).

### Option B: Deploy from terminal (if Node.js is installed)
```powershell
cd ws-server
npx wrangler login
npx wrangler deploy
```

## Connect Guilty Tracker to Your New Server
1. Open `js/room-sync.js`.
2. Set `WS_SERVER_URL` near the top of the file to your Worker URL using `wss://`:
   ```js
   export const WS_SERVER_URL = "wss://guilty-tracker-ws.<your-subdomain>.workers.dev";
   ```
3. Push/redeploy your frontend (Vercel / GitHub Pages). Every host and player will now connect over your dedicated WebSocket server!
