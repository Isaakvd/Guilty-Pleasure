/**
 * Spotify integration module for SongPot.
 * Supports:
 * 1) Full Spotify OAuth 2.0 PKCE (loopback 127.0.0.1 compliant, no backend secret needed)
 *    - Live Spotify catalog search
 *    - Spotify Connect remote playback (play/pause on club speakers, laptop, phone)
 *    - One-click Shuffled Spotify Playlist creation (POST /v1/me/playlists + /items with /tracks fallback)
 * 2) Zero-Setup Instant Mode (no Spotify Developer Client ID needed)
 *    - Parse pasted Spotify track URLs / URIs + oEmbed metadata
 *    - Free catalog search proxy via server.py (/api/search) for album art & 30s previews
 *    - Direct Spotify app links + Hitster-style QR targets + Spotify Embed player URLs
 */

const STORAGE_CLIENT_ID = "songpot_spotify_client_id";
const STORAGE_TOKEN = "songpot_spotify_token";
const STORAGE_PKCE_VERIFIER = "songpot_pkce_verifier";
const STORAGE_PKCE_STATE = "songpot_pkce_state";

const SPOTIFY_SCOPES = [
  "user-read-private",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-modify-private",
  "playlist-modify-public",
].join(" ");

export function getSavedClientId() {
  return (localStorage.getItem(STORAGE_CLIENT_ID) || "").trim();
}

export function saveClientId(clientId) {
  const clean = String(clientId || "").trim();
  if (clean) {
    localStorage.setItem(STORAGE_CLIENT_ID, clean);
  } else {
    localStorage.removeItem(STORAGE_CLIENT_ID);
  }
  return clean;
}

export function getRedirectUri() {
  const { protocol, hostname, port } = window.location;
  // Spotify requires 127.0.0.1 instead of localhost for loopback URIs
  const safeHost = hostname === "localhost" ? "127.0.0.1" : hostname;
  const portPart = port ? `:${port}` : "";
  return `${protocol}//${safeHost}${portPart}/callback`;
}

export function isUsingLocalhostInsteadOfLoopback() {
  return window.location.hostname === "localhost";
}

export function getLoopbackUrl() {
  const { protocol, port, pathname, search } = window.location;
  const portPart = port ? `:${port}` : "";
  return `${protocol}//127.0.0.1${portPart}${pathname}${search}`;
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
  sessionStorage.removeItem(STORAGE_PKCE_VERIFIER);
  sessionStorage.removeItem(STORAGE_PKCE_STATE);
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

export async function beginSpotifyLogin(clientId) {
  const cleanId = saveClientId(clientId);
  if (!cleanId) {
    throw new Error("Enter your Spotify Client ID first.");
  }
  if (!window.crypto || !window.crypto.subtle) {
    throw new Error("Web Crypto is required. Open SongPot at http://127.0.0.1:8080.");
  }

  const verifier = generateRandomString(64);
  const challenge = await sha256Base64Url(verifier);
  const state = generateRandomString(24);
  const redirectUri = getRedirectUri();

  sessionStorage.setItem(STORAGE_PKCE_VERIFIER, verifier);
  sessionStorage.setItem(STORAGE_PKCE_STATE, state);

  const params = new URLSearchParams({
    client_id: cleanId,
    response_type: "code",
    redirect_uri: redirectUri,
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
    scope: SPOTIFY_SCOPES,
  });

  window.location.assign(`https://accounts.spotify.com/authorize?${params.toString()}`);
}

export async function handleSpotifyCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code");
  const error = params.get("error");
  const state = params.get("state");

  if (!code && !error) return { handled: false };

  // Strip OAuth params from the URL cleanly
  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("code");
  cleanUrl.searchParams.delete("state");
  cleanUrl.searchParams.delete("error");
  window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);

  if (error) {
    return { handled: true, ok: false, error: `Spotify login cancelled (${error}).` };
  }

  const expectedState = sessionStorage.getItem(STORAGE_PKCE_STATE);
  const verifier = sessionStorage.getItem(STORAGE_PKCE_VERIFIER);
  const clientId = getSavedClientId();

  if (!verifier || !clientId) {
    return { handled: true, ok: false, error: "Spotify login session expired. Please try connecting again." };
  }
  if (expectedState && state && expectedState !== state) {
    return { handled: true, ok: false, error: "OAuth state mismatch. Please try connecting again." };
  }

  const body = new URLSearchParams({
    client_id: clientId,
    grant_type: "authorization_code",
    code,
    redirect_uri: getRedirectUri(),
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
      handled: true,
      ok: false,
      error: data.error_description || data.error || "Could not complete Spotify token exchange.",
    };
  }

  sessionStorage.removeItem(STORAGE_PKCE_VERIFIER);
  sessionStorage.removeItem(STORAGE_PKCE_STATE);
  saveToken(data);
  return { handled: true, ok: true };
}

export async function getValidAccessToken() {
  const token = getStoredToken();
  if (!token) return null;
  if (Date.now() < token.expiresAt) return token.accessToken;

  // Attempt refresh
  const clientId = getSavedClientId();
  if (!token.refreshToken || !clientId) {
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

async function spotifyFetch(path, options = {}) {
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
    throw err;
  }
  return json;
}

export async function getSpotifyProfile() {
  return spotifyFetch("/me");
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

export async function playOnSpotifyDevice(spotifyUri, deviceId = "") {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : "";
  await spotifyFetch(`/me/player/play${query}`, {
    method: "PUT",
    body: JSON.stringify({ uris: [spotifyUri] }),
  });
}

export async function pauseOnSpotifyDevice(deviceId = "") {
  const query = deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : "";
  await spotifyFetch(`/me/player/pause${query}`, { method: "PUT" });
}

export async function createSpotifyPlaylistFromSlips(slips, { name, description, isPublic = false }) {
  // Resolve any slips that don't yet have a Spotify URI by searching Spotify
  const uris = [];
  const unresolved = [];

  for (const slip of slips) {
    if (slip.spotifyUri) {
      uris.push(slip.spotifyUri);
      continue;
    }
    if (slip.spotifyId) {
      uris.push(`spotify:track:${slip.spotifyId}`);
      continue;
    }
    try {
      const results = await searchSpotifyTracks(`${slip.title} ${slip.artist}`);
      if (results.length > 0 && results[0].spotifyUri) {
        uris.push(results[0].spotifyUri);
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

  // Create playlist via current Spotify endpoint: POST /v1/me/playlists
  const playlist = await spotifyFetch("/me/playlists", {
    method: "POST",
    body: JSON.stringify({
      name: name || "SongPot Club Night",
      description: description || "Shuffled tracks from tonight's SongPot club game.",
      public: Boolean(isPublic),
    }),
  });

  // Add tracks in batches of 100 using /items (2026 standard) with fallback to /tracks
  for (let i = 0; i < uris.length; i += 100) {
    const batch = uris.slice(i, i + 100);
    try {
      await spotifyFetch(`/playlists/${playlist.id}/items`, {
        method: "POST",
        body: JSON.stringify({ uris: batch }),
      });
    } catch (err) {
      if (err.status === 404 || err.status === 405) {
        await spotifyFetch(`/playlists/${playlist.id}/tracks`, {
          method: "POST",
          body: JSON.stringify({ uris: batch }),
        });
      } else {
        throw err;
      }
    }
  }

  return {
    id: playlist.id,
    name: playlist.name,
    url: playlist.external_urls?.spotify || `https://open.spotify.com/playlist/${playlist.id}`,
    addedCount: uris.length,
    unresolved,
  };
}

/**
 * Parse a Spotify track URL or URI into a track ID, e.g.:
 * - https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=...
 * - spotify:track:4cOdK2wGLETKBW3PvgPWqT
 */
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
  const resp = await fetch(`/api/oembed?url=${encodeURIComponent(url)}`);
  if (!resp.ok) throw new Error("Could not fetch Spotify track details");
  const data = await resp.json();
  if (!data.ok) throw new Error(data.error || "Lookup failed");

  // Spotify oEmbed title is usually "Song Title" or "Song Title - song and lyrics by Artist"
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

export async function searchFallbackCatalog(query) {
  const q = String(query || "").trim();
  if (!q) return [];
  const resp = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
  if (!resp.ok) return [];
  const data = await resp.json();
  return data.tracks || [];
}

export async function searchTracksUnified(query, isSpotifyConnected) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return [];

  // Check if user pasted a Spotify track URL or URI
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
