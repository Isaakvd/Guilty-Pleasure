# Guilty Tracker

A club music guessing web app with multiple party game modes where players join from their phones via a 6-digit Game PIN or QR code, one host controls playback, and everyone plays live.

## Quick start

```powershell
python server.py
```

Open `http://127.0.0.1:8080` in your browser, or host directly on **GitHub Pages** / **Cloudflare Pages** / **Netlify** / **Vercel** for zero-server play from anywhere.

> For Spotify sign-in locally, use `http://127.0.0.1:8080` (Spotify blocks `localhost`).

## Features

- **6 party game modes**:
  - **Guilty Pot**: Players secretly drop songs into a pot, the host plays them, and everyone guesses who submitted each song.
  - **Hitster**: Chronological timeline or exact release-year game using either the built-in curated deck (170+ songs with era & genre filters) or player picks.
  - **Music Mr. White**: Social deduction with Civilians, Undercovers, and Mr. White using closely-related song pairs or a secret theme.
  - **Prompt Showdown**: Submit a song for a prompt, listen anonymously, and vote for the best fit.
  - **Audio Twist**: Guess tracks played in Reverse, Speed/Pitch Warp, or Double Track (two songs simultaneously with a live crossfader).
  - **Music Bingo**: Interactive 3×3, 4×4, or 5×5 bingo cards supporting multiple imported playlists.
- **Kahoot-style 6-digit Game PIN & QR code**: Players join from their phones via PIN or QR code, submit songs, and vote live (powered by PeerJS, with an optional `ws-server` Cloudflare Worker backend).
- **1 Host DJ controls**: Automatic playback via Spotify Connect or browser-playable 30s audio previews as soon as each round starts.
- **Zero-setup search & links**: Live song search works out of the box via iTunes Search API and Deezer (with local `server.py` `/api/search` fallback), plus pasted **Spotify** track/playlist links and **YouTube / YouTube Music** links.
- **Spotify playlist import & sync**: Import tracks from your Spotify playlists or public playlist links, pick an existing playlist or create a new one, and add songs as you play.
- **Refresh-safe sessions**: Built-in confirmation prompt before accidentally reloading or leaving mid-game, plus automatic session and room recovery.
- **Optional accounts & stats**: Sign in for cross-platform stats when paired with the optional [`party-accounts-api`](party-accounts-api/) Cloudflare Worker.

## Spotify Connect & Playlist Setup

Guilty Tracker includes a built-in Spotify app (`DEFAULT_SPOTIFY_CLIENT_ID` in `js/spotify.js`) and uses **OAuth 2.0 PKCE** in a popup window (with same-tab redirect fallback). Clicking **Connect Spotify** works out of the box on supported redirect URIs—you do **not** need to create a Spotify Developer app just to play.

### Optional: Use your own Spotify Client ID (for self-hosting)

If you host Guilty Tracker on your own domain or want to use your own Spotify app:

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and click **Create app** (select **Web API**).
2. Add your exact Redirect URI:
   - Locally: `http://127.0.0.1:8080/callback.html`
   - Hosted: `https://<your-domain>/<path>/callback.html` (both `callback.html` and `callback/index.html` are included)
3. Open **Connect Spotify** in Guilty Tracker and enter your custom **Client ID** to override the default.

> Even without connecting Spotify, players can still search songs, paste Spotify or YouTube links, play 30-second previews, and use Spotify embeds.
