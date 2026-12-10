# SongPot (Guilty Pleasure)

A club party web app where everyone secretly drops songs into a pot, takes turns pulling a slip out to spin on Spotify, and scores points for guessing who submitted each song.

## Quick start

```powershell
python server.py
```

Open `http://127.0.0.1:8080` in your browser.

## How it works

1. **Club setup**: Choose **Pass the pot** (single device passed around with privacy screens) or **Phone room** (everyone scans a QR code on the club Wi-Fi to submit songs and vote from their own phone).
2. **Fill the pot**: Each player secretly drops 1 to 4 song slips via song search, pasted Spotify links, or manual song + artist entry.
3. **Play & guess**: The pot rotates around the table. Pull a slip, play it on Spotify (via Spotify Connect speaker playback, Spotify Embed, Hitster-style QR code, or Spotify app link), and lock in everyone's guesses.
4. **Reveal & standings**: Unmask who put the track in the pot, award `+1` point for correct guesses (plus an optional `+1` sneaky bonus if nobody guesses the owner), and export tonight's shuffled pot as a Spotify playlist.

## Optional Spotify Connect & Playlist Setup

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and click **Create app** (select **Web API**).
2. Add this exact Redirect URI:
   - Locally: `http://127.0.0.1:8080/callback.html`
   - On GitHub Pages: `https://<your-username>.github.io/<repo-name>/callback.html`
3. Click **Connect Spotify** in SongPot and paste your **Client ID**.
