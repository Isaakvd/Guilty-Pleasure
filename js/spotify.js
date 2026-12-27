/**
 * Spotify integration module for Guilty Tracker.
 * Supports:
 * 1) Full Spotify OAuth 2.0 PKCE via popup callback window (with same-tab fallback)
 *    - Works on local http://127.0.0.1:<port>/callback.html AND static hosts like GitHub Pages!
 *    - Live Spotify catalog search
 *    - Spotify Connect remote playback (play/pause on club speakers, laptop, phone)
 *    - One-click Shuffled Spotify Playlist creation (POST /v1/me/playlists + /items with /tracks fallback)
 * 2) Zero-Setup Instant Mode (no Spotify Developer Client ID & no backend required)
 *    - Parse pasted Spotify track URLs / URIs + Spotify oEmbed metadata
 *    - Live song search via direct iTunes Search API (with /api/search local fallback) for album art & 30s previews
 *    - Direct Spotify app links + Hitster-style QR targets + Spotify Embed player URLs
 */

import { lookupYouTubeTrack, parseYouTubeVideoId } from "./youtube.js";

export const DEFAULT_SPOTIFY_CLIENT_ID = "f06a94ee78534e6ebd63214dc1a96097";

const STORAGE_CLIENT_ID = "songpot_spotify_client_id";
const STORAGE_TOKEN = "songpot_spotify_token";
const STORAGE_PKCE_VERIFIER = "songpot_pkce_verifier";
const STORAGE_PKCE_STATE = "songpot_pkce_state";
const STORAGE_PKCE_REDIRECT = "songpot_pkce_redirect";

const SPOTIFY_SCOPES = [
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-read-private",
  "playlist-read-collaborative",
  "playlist-modify-private",
  "playlist-modify-public",
].join(" ");

export function getSavedClientId() {
  const custom = (localStorage.getItem(STORAGE_CLIENT_ID) || "").trim();
  return custom || DEFAULT_SPOTIFY_CLIENT_ID;
}

export function getCustomClientIdOverride() {
  return (localStorage.getItem(STORAGE_CLIENT_ID) || "").trim();
}

export function saveClientId(clientId) {
  const clean = String(clientId || "").trim();
  if (clean && clean !== DEFAULT_SPOTIFY_CLIENT_ID) {
    localStorage.setItem(STORAGE_CLIENT_ID, clean);
  } else {
    localStorage.removeItem(STORAGE_CLIENT_ID);
  }
  return clean || DEFAULT_SPOTIFY_CLIENT_ID;
}

export function isFileProtocol() {
  return window.location.protocol === "file:";
}

export function isUsingLocalhostInsteadOfLoopback() {
  return window.location.hostname === "localhost";
}

export function getLoopbackUrl() {
  const { protocol, port, pathname, search } = window.location;
  const portPart = port ? `:${port}` : "";
  return `${protocol}//127.0.0.1${portPart}${pathname}${search}`;
}

/**
 * Returns the exact static callback.html URL relative to the current app directory.
 * Examples:
 *  - http://127.0.0.1:8080/ -> http://127.0.0.1:8080/callback.html
 *  - https://isaakvd.github.io/Guilty-Pleasure/ -> https://isaakvd.github.io/Guilty-Pleasure/callback.html
 */
export function getRedirectUri() {
  if (isFileProtocol()) {
    return "http://127.0.0.1:8080/callback.html";
  }
  const base = new URL("./callback.html", window.location.href);
  if (base.hostname === "localhost") {
    base.hostname = "127.0.0.1";
  }
  base.search = "";
  base.hash = "";
  return base.href;
}

export function getStoredToken() {
  try {
    const raw = localStorage.getItem(STORAGE_TOKEN);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.accessToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearSpotifySession() {
  localStorage.removeItem(STORAGE_TOKEN);
  localStorage.removeItem(STORAGE_PKCE_VERIFIER);
  localStorage.removeItem(STORAGE_PKCE_STATE);
  localStorage.removeItem(STORAGE_PKCE_REDIRECT);
}

function saveToken(tokenData) {
  const now = Date.now();
  const payload = {
    accessToken: tokenData.access_token,
    refreshToken: tokenData.refresh_token || getStoredToken()?.refreshToken || "",
    expiresAt: now + Math.max(60, Number(tokenData.expires_in || 3600) - 60) * 1000,
    scope: tokenData.scope || SPOTIFY_SCOPES,
  };
  localStorage.setItem(STORAGE_TOKEN, JSON.stringify(payload));
  return payload;
}

function generateRandomString(length = 64) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function sha256Base64Url(plain) {
  const encoder = new TextEncoder();
  const data = encoder.encode(plain);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const bytes = new Uint8Array(digest);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function exchangeAuthCode({ code, state, error, redirectUri }) {
  if (error) {
    return { ok: false, error: `Spotify login cancelled (${error}).` };
  }

  const expectedState = localStorage.getItem(STORAGE_PKCE_STATE);
  const verifier = localStorage.getItem(STORAGE_PKCE_VERIFIER);
  const savedRedirect = localStorage.getItem(STORAGE_PKCE_REDIRECT);
  const clientId = getSavedClientId();

  if (!verifier || !clientId) {
    return { ok: false, error: "Spotify login session expired. Please try connecting again." };
  }
  if (expectedState && state && expectedState !== state) {
    return { ok: false, error: "OAuth state mismatch. Please try connecting again." };
  }

  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri || savedRedirect || getRedirectUri(),
    code_verifier: verifier,
  });

  const resp = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.access_token) {
    return {
      ok: false,
      error: data.error_description || data.error || "Could not complete Spotify token exchange.",
    };
  }

  localStorage.removeItem(STORAGE_PKCE_VERIFIER);
  localStorage.removeItem(STORAGE_PKCE_STATE);
  localStorage.removeItem(STORAGE_PKCE_REDIRECT);
  saveToken(data);
  return { ok: true };
}

/**
 * Starts Spotify OAuth 2.0 PKCE login in a clean popup window (so your game/room stays alive),
 * automatically falling back to a full-page redirect if popups are blocked.
 * Resolves with `{ ok: true }` on popup completion or `{ redirected: true }` on same-tab redirect.
 */
export async function beginSpotifyLogin(clientId = "") {
  const cleanId = clientId ? saveClientId(clientId) : getSavedClientId();
  if (!cleanId) {
    throw new Error("Spotify Client ID is missing.");
  }
  if (isFileProtocol()) {
    throw new Error("Spotify sign-in cannot run from file://. Run python server.py and open http://127.0.0.1:8080 or use your hosted HTTPS URL.");
  }
  if (isUsingLocalhostInsteadOfLoopback()) {
    throw new Error("Spotify blocks 'localhost'. Switch to http://127.0.0.1 first.");
  }
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error("Web Crypto is required. Open Guilty Tracker via HTTPS or http://127.0.0.1:8080.");
  }

  const verifier = generateRandomString(64);
  const challenge = await sha256Base64Url(verifier);
  const state = generateRandomString(24);
  const redirectUri = getRedirectUri();

  localStorage.setItem(STORAGE_PKCE_VERIFIER, verifier);
  localStorage.setItem(STORAGE_PKCE_STATE, state);
  localStorage.setItem(STORAGE_PKCE_REDIRECT, redirectUri);

  const params = new URLSearchParams({
    client_id: cleanId,
    response_type: "code",
    redirect_uri: redirectUri,
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    scope: SPOTIFY_SCOPES,
  });

  const authUrl = `https://accounts.spotify.com/authorize?${params.toString()}`;

  // Try clean centered popup callback window first
  const width = 520;
  const height = 720;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const popup = window.open(
    authUrl,
    "songpot_spotify_auth",
    `popup=yes,width=${width},height=${height},left=${left},top=${top}`
  );

  if (!popup) {
    // Popup blocked: fall back to same-tab redirect
    window.location.assign(authUrl);
    return { redirected: true };
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(pollClosed);
    };

    const onMessage = async (event) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || msg.type !== "songpot-spotify-callback") return;

      settled = true;
      cleanup();
      try {
        popup.close();
      } catch {
        // Ignore
      }

      try {
        const res = await exchangeAuthCode({
          code: msg.code,
          state: msg.state,
          error: msg.error,
          redirectUri: msg.redirectUri || redirectUri,
        });
        if (res.ok) {
          resolve({ ok: true });
        } else {
          reject(new Error(res.error || "Spotify sign-in failed."));
        }
      } catch (err) {
        reject(err);
      }
    };

    const pollClosed = window.setInterval(() => {
      if (!settled && popup.closed) {
        settled = true;
        cleanup();
        reject(new Error("Spotify sign-in window was closed before finishing."));
      }
    }, 500);

    window.addEventListener("message", onMessage);
  });
}

export async function handleSpotifyCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  const state = params.get("state");
  const cbUri = params.get("cb_uri");

  if (!code && !error) return { handled: false };

  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("code");
  cleanUrl.searchParams.delete("state");
  cleanUrl.searchParams.delete("error");
  cleanUrl.searchParams.delete("cb_uri");
  window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);

  const res = await exchangeAuthCode({ code, state, error, redirectUri: cbUri || "" });
  return { handled: true, ...res };
}

async function refreshSpotifyAccessToken(token) {
  const clientId = getSavedClientId();
  if (!token?.refreshToken || !clientId) {
    clearSpotifySession();
    return null;
  }

  try {
    const body = new URLSearchParams({
      client_id: clientId,
      grant_type: "refresh_token",
      refresh_token: token.refreshToken,
    });
    const resp = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!resp.ok) {
      clearSpotifySession();
      return null;
    }
    const data = await resp.json();
    const updated = saveToken(data);
    return updated.accessToken;
  } catch {
    return null;
  }
}

export async function getValidAccessToken({ forceRefresh = false } = {}) {
  const token = getStoredToken();
  if (!token) return null;
  if (!forceRefresh && Date.now() < token.expiresAt) return token.accessToken;
  return refreshSpotifyAccessToken(token);
}

async function spotifyFetch(path, options = {}, { retryOn401 = true } = {}) {
  const token = await getValidAccessToken();
  if (!token) {
    throw new Error("Spotify is not connected.");
  }

  const resp = await fetch(`https://api.spotify.com/v1${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  });

  if (resp.status === 401 && retryOn401) {
    const refreshed = await getValidAccessToken({ forceRefresh: true });
    if (refreshed) {
      return spotifyFetch(path, options, { retryOn401: false });
    }
  }

  if (resp.status === 204) return null;

  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!resp.ok) {
    const msg = json?.error?.message || `Spotify API error (${resp.status})`;
    const err = new Error(msg);
    err.status = resp.status;
    err.reason = json?.error?.reason || "";
    throw err;
  }
  return json;
}

export async function getSpotifyProfile() {
  return spotifyFetch("/me");
}

function parseReleaseYear(raw) {
  const m = String(raw || "").match(/(\d{4})/);
  if (!m) return null;
  const yr = Number(m[1]);
  return yr >= 1900 && yr <= 2035 ? yr : null;
}

export async function searchSpotifyTracks(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await spotifyFetch(`/search?${new URLSearchParams({ q, type: "track", limit: "6" })}`);
  const items = data?.tracks?.items || [];
  return items.map((t) => ({
    title: t.name,
    artist: (t.artists || []).map((a) => a.name).join(", "),
    album: t.album?.name || "",
    artwork: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url || "",
    releaseYear: parseReleaseYear(t.album?.release_date),
    spotifyId: t.id,
    spotifyUri: t.uri,
    spotifyUrl: t.external_urls?.spotify || `https://open.spotify.com/track/${t.id}`,
    previewUrl: t.preview_url || "",
    durationMs: t.duration_ms || 0,
    source: "spotify",
  }));
}

export async function getSpotifyDevices() {
  const data = await spotifyFetch("/me/player/devices");
  return data?.devices || [];
}

export async function transferSpotifyPlayback(deviceId, play = false) {
  if (!deviceId) return;
  await spotifyFetch("/me/player", {
    method: "PUT",
    body: JSON.stringify({ device_ids: [deviceId], play: Boolean(play) }),
  });
}

export async function playOnSpotifyDevice(spotifyUri, deviceId = "") {
  const tryPlay = async (targetId) => {
    const query = targetId ? `?device_id=${encodeURIComponent(targetId)}` : "";
    await spotifyFetch(`/me/player/play${query}`, {
      method: "PUT",
      body: JSON.stringify({ uris: [spotifyUri] }),
    });
  };

  try {
    await tryPlay(deviceId);
    return { deviceId, deviceName: "" };
  } catch (err) {
    // Spotify Premium required cannot be recovered by device transfer
    if (err?.reason === "PREMIUM_REQUIRED") {
      throw err;
    }
    // Recover from idle / stale / not-yet-active Spotify Connect devices
    if (err?.status === 404 || err?.status === 403 || err?.status === 502 || err?.status === 503) {
      const devices = await getSpotifyDevices().catch(() => []);
      const target =
        (deviceId && devices.find((d) => d.id === deviceId && !d.is_restricted)) ||
        devices.find((d) => d.is_active && !d.is_restricted) ||
        devices.find((d) => !d.is_restricted) ||
        devices[0] ||
        null;

      if (!target) {
        const noDevErr = new Error("No active Spotify app found. Open Spotify on your laptop, phone, or speaker.");
        noDevErr.code = "NO_ACTIVE_DEVICE";
        throw noDevErr;
      }

      try {
        await transferSpotifyPlayback(target.id, false);
        await new Promise((r) => window.setTimeout(r, 350));
      } catch {
        // Proceed to direct play attempt even if transfer returns 202/404
      }
      await tryPlay(target.id);
      return { deviceId: target.id, deviceName: target.name || "" };
    }
    throw err;
  }
}

export async function pauseOnSpotifyDevice(deviceId = "") {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : "";
  await spotifyFetch(`/me/player/pause${query}`, { method: "PUT" });
}

export async function getUserSpotifyPlaylists() {
  const data = await spotifyFetch("/me/playlists?limit=50");
  return (data?.items || []).map((pl) => ({
    id: pl.id,
    name: pl.name,
    url: pl.external_urls?.spotify || `https://open.spotify.com/playlist/${pl.id}`,
    artwork: pl.images?.[0]?.url || "",
    trackCount: pl.tracks?.total ?? pl.items?.total ?? 0,
    ownerId: pl.owner?.id || "",
  }));
}

export function parseSpotifyPlaylistLink(raw) {
  const str = String(raw || "").trim();
  const uriMatch = str.match(/spotify:playlist:([A-Za-z0-9]{16,32})/);
  if (uriMatch) return uriMatch[1];

  const urlMatch = str.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:user\/[^/]+\/)?playlist\/([A-Za-z0-9]{16,32})/);
  if (urlMatch) return urlMatch[1];

  return null;
}

export async function getSpotifyPlaylistMeta(playlistId) {
  const data = await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}`);
  return {
    id: data.id || playlistId,
    name: data.name || "Spotify Playlist",
    url: data.external_urls?.spotify || `https://open.spotify.com/playlist/${playlistId}`,
    artwork: data.images?.[0]?.url || "",
    trackCount: data.tracks?.total ?? data.items?.total ?? 0,
    ownerName: data.owner?.display_name || data.owner?.id || "",
  };
}

export async function getSpotifyPlaylistTracks(playlistId, { maxTracks = 200 } = {}) {
  const collected = [];
  const seenKeys = new Set();

  const fetchPage = async (endpointPath) => {
    try {
      return await spotifyFetch(endpointPath);
    } catch (err) {
      if ((err.status === 404 || err.status === 405) && endpointPath.includes("/items")) {
        return spotifyFetch(endpointPath.replace("/items", "/tracks"));
      }
      throw err;
    }
  };

  let nextPath = `/playlists/${encodeURIComponent(playlistId)}/items?limit=100`;
  let pages = 0;

  while (nextPath && collected.length < maxTracks && pages < 5) {
    pages += 1;
    const data = await fetchPage(nextPath);
    const rows = data?.items || [];

    for (const row of rows) {
      const t = row?.track || row?.item || null;
      if (!t || t.is_local || (t.type && t.type !== "track")) continue;
      const title = String(t.name || "").trim();
      const artist = (t.artists || []).map((a) => a.name).filter(Boolean).join(", ");
      if (!title || !artist) continue;

      const dedupeKey = t.id || `${title.toLowerCase()}::${artist.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      collected.push({
        title,
        artist,
        album: t.album?.name || "",
        albumType: t.album?.album_type || "",
        artwork: t.album?.images?.[1]?.url || t.album?.images?.[0]?.url || "",
        releaseYear: parseReleaseYear(t.album?.release_date),
        spotifyId: t.id || "",
        spotifyUri: t.uri || (t.id ? `spotify:track:${t.id}` : ""),
        spotifyUrl: t.external_urls?.spotify || (t.id ? `https://open.spotify.com/track/${t.id}` : ""),
        previewUrl: t.preview_url || "",
        durationMs: t.duration_ms || 0,
        source: "spotify-playlist",
      });

      if (collected.length >= maxTracks) break;
    }

    if (data?.next && collected.length < maxTracks) {
      try {
        const u = new URL(data.next);
        nextPath = `${u.pathname.replace(/^\/v1/, "")}${u.search}`;
      } catch {
        nextPath = "";
      }
    } else {
      nextPath = "";
    }
  }

  return collected;
}

/**
 * Fetches tracks from a public Spotify playlist via local server.py fallback
 * when the host has not signed into Spotify OAuth.
 */
export async function getPublicSpotifyPlaylistTracks(playlistId) {
  const resp = await fetch(`./api/spotify-playlist?id=${encodeURIComponent(playlistId)}`);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.ok) {
    throw new Error(data.error || "Connect Spotify to import this playlist.");
  }
  return {
    meta: data.playlist || {
      id: playlistId,
      name: "Spotify Playlist",
      url: `https://open.spotify.com/playlist/${playlistId}`,
    },
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
  };
}

const REISSUE_PATTERN =
  /\b(remaster(?:ed)?|greatest\s+hits|best\s+of|anthology|collection|essential|anniversary|deluxe|compilation|ultimate|definitive|platinum|gold\b|reissue|super\s+hits|top\s+\d+|hits\s+of|classics|very\s+best|complete|now\s+that'?s\s+what|soundtrack|singles|box\s+set|expanded)\b/i;

export function stripRemasterSuffix(title) {
  return String(title || "")
    .replace(/\s*[-–—]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?|radio\s+edit|single\s+version|album\s+version|live.*|mono|stereo|bonus\s+track|deluxe.*|anniversary.*)$/i, "")
    .replace(/\s*\((?:[^)]*(?:remaster|version|edit|deluxe|anniversary|live|mono|stereo|feat\.?|ft\.?)[^)]*)\)/gi, "")
    .replace(/\s*\[(?:[^\]]*(?:remaster|version|edit|deluxe|anniversary)[^\]]*)\]/gi, "")
    .trim();
}

export function isLikelyReissueTrack(track) {
  if (!track) return false;
  if (track.albumType === "compilation") return true;
  if (REISSUE_PATTERN.test(track.album || "")) return true;
  if (REISSUE_PATTERN.test(track.title || "")) return true;
  return false;
}

function normalizeMatchText(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function resolveOriginalReleaseYear(track, { useSpotify = false } = {}) {
  if (!track) return track;
  const needsLookup = !track.releaseYear || isLikelyReissueTrack(track);
  if (!needsLookup) return track;

  const cleanTitle = stripRemasterSuffix(track.title) || track.title;
  const primaryArtist = String(track.artist || "").split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim() || track.artist;
  const query = `${cleanTitle} ${primaryArtist}`.trim();
  if (!query) return track;

  const normTitle = normalizeMatchText(cleanTitle);
  const normArtist = normalizeMatchText(primaryArtist);

  let candidates = [];
  try {
    candidates = await searchFallbackCatalog(query);
  } catch {
    candidates = [];
  }

  if (useSpotify && candidates.length === 0) {
    try {
      candidates = await searchSpotifyTracks(query);
    } catch {
      candidates = [];
    }
  }

  let earliestYear = track.releaseYear || null;
  for (const c of candidates) {
    if (!Number.isInteger(c.releaseYear) || c.releaseYear < 1950 || c.releaseYear > 2026) continue;
    const cTitle = normalizeMatchText(stripRemasterSuffix(c.title));
    const cArtist = normalizeMatchText(c.artist);
    const titleMatches = cTitle === normTitle || cTitle.includes(normTitle) || normTitle.includes(cTitle);
    const artistMatches = !normArtist || cArtist.includes(normArtist) || normArtist.includes(cArtist);
    if (!titleMatches || !artistMatches) continue;
    if (earliestYear === null || c.releaseYear < earliestYear) {
      earliestYear = c.releaseYear;
    }
  }

  if (earliestYear && earliestYear !== track.releaseYear) {
    return {
      ...track,
      albumReleaseYear: track.releaseYear || null,
      releaseYear: earliestYear,
      originalYearFixed: Boolean(track.releaseYear),
    };
  }
  return track;
}

export async function resolveBatchOriginalYears(tracks, { useSpotify = false, concurrency = 4 } = {}) {
  const list = Array.isArray(tracks) ? [...tracks] : [];
  const results = new Array(list.length);
  let cursor = 0;

  async function worker() {
    while (cursor < list.length) {
      const idx = cursor++;
      try {
        results[idx] = await resolveOriginalReleaseYear(list[idx], { useSpotify });
      } catch {
        results[idx] = list[idx];
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, list.length)) }, () => worker());
  await Promise.all(workers);
  return results;
}

export async function resolveSlipSpotifyTrack(slip) {
  if (slip.spotifyUri) {
    return {
      spotifyUri: slip.spotifyUri,
      spotifyId: slip.spotifyId || slip.spotifyUri.split(":")[2] || "",
      spotifyUrl: slip.spotifyUrl || (slip.spotifyId ? `https://open.spotify.com/track/${slip.spotifyId}` : ""),
      artwork: slip.artwork || "",
      previewUrl: slip.previewUrl || "",
    };
  }
  if (slip.spotifyId) {
    return {
      spotifyUri: `spotify:track:${slip.spotifyId}`,
      spotifyId: slip.spotifyId,
      spotifyUrl: slip.spotifyUrl || `https://open.spotify.com/track/${slip.spotifyId}`,
      artwork: slip.artwork || "",
      previewUrl: slip.previewUrl || "",
    };
  }

  const rawQuery = `${slip.title || ""} ${slip.artist || ""}`.trim();
  if (rawQuery) {
    const results = await searchSpotifyTracks(rawQuery);
    if (results.length > 0 && results[0].spotifyUri) {
      return results[0];
    }
  }

  // Retry with cleaned title (strips "(Remastered 2011)", "[Radio Edit]", "feat. ...") + primary artist
  const cleanTitle = stripRemasterSuffix(slip.title) || slip.title || "";
  const primaryArtist = String(slip.artist || "").split(/,|&|\bfeat\.?\b|\bft\.?\b/i)[0].trim();
  const cleanQuery = `${cleanTitle} ${primaryArtist}`.trim();
  if (cleanQuery && cleanQuery.toLowerCase() !== rawQuery.toLowerCase()) {
    const cleanedResults = await searchSpotifyTracks(cleanQuery);
    if (cleanedResults.length > 0 && cleanedResults[0].spotifyUri) {
      return cleanedResults[0];
    }
  }

  // Final fallback: title-only search matched against primary artist if possible
  if (cleanTitle && cleanTitle.toLowerCase() !== cleanQuery.toLowerCase()) {
    const titleResults = await searchSpotifyTracks(cleanTitle);
    if (titleResults.length > 0) {
      const normArtist = normalizeMatchText(primaryArtist);
      const artistHit = normArtist
        ? titleResults.find((t) => normalizeMatchText(t.artist).includes(normArtist))
        : null;
      const picked = artistHit || titleResults[0];
      if (picked?.spotifyUri) return picked;
    }
  }

  return null;
}

async function addUrisToPlaylist(playlistId, uris) {
  for (let i = 0; i < uris.length; i += 100) {
    const batch = uris.slice(i, i + 100);
    try {
      await spotifyFetch(`/playlists/${playlistId}/items`, {
        method: "POST",
        body: JSON.stringify({ uris: batch }),
      });
    } catch (err) {
      if (err.status === 404 || err.status === 405) {
        await spotifyFetch(`/playlists/${playlistId}/tracks`, {
          method: "POST",
          body: JSON.stringify({ uris: batch }),
        });
      } else {
        throw err;
      }
    }
  }
}

export async function createEmptySpotifyPlaylist({ name, description, isPublic = false }) {
  const playlist = await spotifyFetch("/me/playlists", {
    method: "POST",
    body: JSON.stringify({
      name: name || "Guilty Tracker Night",
      description: description || "Tracks played during Guilty Tracker.",
      public: Boolean(isPublic),
    }),
  });
  return {
    id: playlist.id,
    name: playlist.name,
    url: playlist.external_urls?.spotify || `https://open.spotify.com/playlist/${playlist.id}`,
    trackCount: 0,
  };
}

export async function addSlipToSpotifyPlaylist(playlistId, slip) {
  const resolved = await resolveSlipSpotifyTrack(slip);
  if (!resolved?.spotifyUri) {
    throw new Error(`Could not find "${slip.title}" on Spotify.`);
  }
  await addUrisToPlaylist(playlistId, [resolved.spotifyUri]);
  return resolved;
}

export async function createSpotifyPlaylistFromSlips(slips, { name, description, isPublic = false, existingPlaylistId = "" }) {
  const uris = [];
  const unresolved = [];

  for (const slip of slips) {
    try {
      const resolved = await resolveSlipSpotifyTrack(slip);
      if (resolved?.spotifyUri) {
        uris.push(resolved.spotifyUri);
      } else {
        unresolved.push(`${slip.title} by ${slip.artist}`);
      }
    } catch {
      unresolved.push(`${slip.title} by ${slip.artist}`);
    }
  }

  if (uris.length === 0) {
    throw new Error("No Spotify tracks could be matched from the current pot.");
  }

  let playlist;
  if (existingPlaylistId) {
    playlist = {
      id: existingPlaylistId,
      name: name || "Selected Playlist",
      url: `https://open.spotify.com/playlist/${existingPlaylistId}`,
    };
  } else {
    playlist = await createEmptySpotifyPlaylist({
      name: name || "Guilty Tracker Night",
      description: description || "Shuffled tracks from tonight's Guilty Tracker game.",
      isPublic,
    });
  }

  await addUrisToPlaylist(playlist.id, uris);

  return {
    id: playlist.id,
    name: playlist.name,
    url: playlist.url,
    addedCount: uris.length,
    unresolved,
  };
}

export function parseSpotifyTrackLink(raw) {
  const str = String(raw || "").trim();
  const uriMatch = str.match(/spotify:track:([A-Za-z0-9]{22})/);
  if (uriMatch) return uriMatch[1];

  const urlMatch = str.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/);
  if (urlMatch) return urlMatch[1];

  return null;
}

export function buildSpotifyOpenUrl(slip) {
  if (slip.spotifyUrl) return slip.spotifyUrl;
  if (slip.spotifyId) return `https://open.spotify.com/track/${slip.spotifyId}`;
  const query = encodeURIComponent(`${slip.title || ""} ${slip.artist || ""}`.trim());
  return `https://open.spotify.com/search/${query}`;
}

export function buildSpotifyAppDeepLink(slip) {
  if (slip.spotifyId) return `spotify:track:${slip.spotifyId}`;
  const query = encodeURIComponent(`${slip.title || ""} ${slip.artist || ""}`.trim());
  return `spotify:search:${query}`;
}

export function buildSpotifyEmbedUrl(slip) {
  if (!slip.spotifyId) return "";
  return `https://open.spotify.com/embed/track/${slip.spotifyId}?utm_source=generator&theme=0`;
}

export async function lookupSpotifyOembed(trackId) {
  const url = `https://open.spotify.com/track/${trackId}`;
  let data = null;

  // Try direct Spotify oEmbed (works on GitHub Pages / static hosts)
  try {
    const direct = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
    if (direct.ok) {
      const json = await direct.json();
      data = {
        ok: true,
        title: json.title || "",
        author: json.author_name || "",
        thumbnail: json.thumbnail_url || "",
      };
    }
  } catch {
    // Fall through to local proxy
  }

  if (!data) {
    const resp = await fetch(`./api/oembed?url=${encodeURIComponent(url)}`);
    if (!resp.ok) throw new Error("Could not fetch Spotify track details");
    data = await resp.json();
    if (!data.ok) throw new Error(data.error || "Lookup failed");
  }

  let title = data.title || "Spotify Track";
  let artist = data.author || "";
  if (!artist && title.includes(" - ")) {
    const parts = title.split(" - ");
    title = parts[0].trim();
    artist = parts.slice(1).join(" - ").replace(/^song and lyrics by\s+/i, "").trim();
  }

  return {
    title,
    artist: artist || "Spotify Artist",
    artwork: data.thumbnail || "",
    spotifyId: trackId,
    spotifyUri: `spotify:track:${trackId}`,
    spotifyUrl: url,
    previewUrl: "",
    source: "spotify-link",
  };
}

function mapItunesResults(items) {
  return (items || [])
    .filter((item) => item.trackName && item.artistName)
    .map((item) => ({
      title: item.trackName,
      artist: item.artistName,
      album: item.collectionName || "",
      artwork: (item.artworkUrl100 || "").replace("100x100bb", "300x300bb"),
      releaseYear: parseReleaseYear(item.releaseDate),
      previewUrl: item.previewUrl || "",
      durationMs: item.trackTimeMillis || 0,
      source: "catalog",
    }));
}

function searchDeezerJsonp(query, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const cbName = `__gtDz_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;
    const script = document.createElement("script");

    const finish = (tracks) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      try { delete window[cbName]; } catch { window[cbName] = undefined; }
      script.remove();
      resolve(tracks);
    };

    const timer = window.setTimeout(() => finish([]), timeoutMs);

    window[cbName] = (payload) => {
      const items = Array.isArray(payload?.data) ? payload.data : [];
      const mapped = items
        .filter((item) => item?.title && item?.artist?.name)
        .map((item) => ({
          title: item.title,
          artist: item.artist.name,
          album: item.album?.title || "",
          artwork: item.album?.cover_medium || item.album?.cover || "",
          releaseYear: null,
          previewUrl: item.preview || "",
          durationMs: (item.duration || 0) * 1000,
          source: "deezer",
        }));
      finish(mapped);
    };

    script.onerror = () => finish([]);
    script.src = `https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=8&output=jsonp&callback=${cbName}`;
    document.head.appendChild(script);
  });
}

export async function searchFallbackCatalog(query) {
  const q = String(query || "").trim();
  if (!q) return [];

  // 1) Try direct iTunes Search API (works on Vercel / GitHub Pages, includes releaseYear + 30s previews)
  try {
    const params = new URLSearchParams({
      term: q,
      media: "music",
      entity: "song",
      limit: "8",
    });
    const direct = await fetch(`https://itunes.apple.com/search?${params.toString()}`);
    if (direct.ok) {
      const json = await direct.json();
      const tracks = mapItunesResults(json.results);
      if (tracks.length > 0) return tracks;
    }
  } catch {
    // Fall through to Deezer JSONP / local proxy
  }

  // 2) Fallback: Deezer JSONP (CORS-proof, huge European/Dutch + international catalog, immune to iTunes IP rate-limits)
  try {
    const dzTracks = await searchDeezerJsonp(q);
    if (dzTracks.length > 0) return dzTracks;
  } catch {
    // Fall through to local proxy
  }

  // 3) Fallback: local server.py proxy if running
  try {
    const resp = await fetch(`./api/search?q=${encodeURIComponent(q)}`);
    if (!resp.ok) return [];
    const data = await resp.json();
    return data.tracks || [];
  } catch {
    return [];
  }
}

export async function searchTracksUnified(query, isSpotifyConnected) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return [];

  // 1) Check if user pasted a YouTube / YouTube Music link
  const ytId = parseYouTubeVideoId(trimmed);
  if (ytId) {
    const ytTrack = await lookupYouTubeTrack(ytId);
    // Quietly enrich releaseYear if catalog recognizes the track (handy for Hitster!)
    if (ytTrack.title && ytTrack.title !== "YouTube Track") {
      try {
        const match = await searchFallbackCatalog(`${ytTrack.title} ${ytTrack.artist}`);
        if (match.length > 0 && match[0].releaseYear) {
          ytTrack.releaseYear = match[0].releaseYear;
        }
      } catch {
        // Optional enrichment
      }
    }
    return [ytTrack];
  }

  // 2) Check if user pasted a Spotify track URL or URI
  const spotifyId = parseSpotifyTrackLink(trimmed);
  if (spotifyId) {
    try {
      const track = await lookupSpotifyOembed(spotifyId);
      return [track];
    } catch {
      return [{
        title: "Spotify Track",
        artist: "Linked from Spotify",
        artwork: "",
        spotifyId,
        spotifyUri: `spotify:track:${spotifyId}`,
        spotifyUrl: `https://open.spotify.com/track/${spotifyId}`,
        previewUrl: "",
        source: "spotify-link",
      }];
    }
  }

  if (isSpotifyConnected) {
    try {
      return await searchSpotifyTracks(trimmed);
    } catch {
      // Fall back smoothly if token expired mid-search
    }
  }

  return searchFallbackCatalog(trimmed);
}
