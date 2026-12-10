# Guilty Tracker

A club music guessing web app where everyone secretly drops songs into a pot, one host controls the music with automatic playback, and everyone scores points for guessing who submitted each song.

## Quick start

```powershell
python server.py
```

Open `http://127.0.0.1:8080` in your browser, or host directly on **GitHub Pages** / **Cloudflare Pages** / **Netlify** for zero-server play from anywhere.

## Features

- **Kahoot-style 6-digit Game PIN & QR code**: Players join from their phones via PIN or QR code, drop secret songs, and vote live.
- **1 Host DJ controls**: No passing the pot between turns. Each song starts playing automatically (via Spotify Connect or instant audio preview) as soon as its round starts.
- **Instant Spotify playlist sync**: Pick an existing Spotify playlist or create a new one, auto-add every song as it plays, or add any song with one click.
- **Refresh-safe sessions**: Built-in confirmation prompt before accidentally reloading or leaving mid-game, plus automatic session & same-PIN room recovery if a refresh does happen.

## Optional Spotify Connect & Playlist Setup

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and click **Create app** (select **Web API**).
2. Add your exact Redirect URI:
   - Locally: `http://127.0.0.1:8080/callback.html`
   - On GitHub Pages: `https://<your-username>.github.io/<repo-name>/callback.html`
3. Click **Connect Spotify** in Guilty Tracker and paste your **Client ID**.
