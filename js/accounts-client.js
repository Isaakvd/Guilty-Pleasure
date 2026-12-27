/**
 * Shared Accounts & Stats Client (Guilty Tracker + Party Hub Games)
 *
 * Drop-in ES module with zero dependencies.
 * Point ACCOUNTS_API_URL to your deployed `party-accounts-api` Cloudflare Worker URL.
 * You can also override it at runtime via `window.PARTY_ACCOUNTS_API_URL` or
 * `localStorage.setItem("party_accounts_api_url", "https://...")`.
 */

export const ACCOUNTS_API_URL = "https://party-accounts-api.isaakvanduijn.workers.dev";
export const GOOGLE_CLIENT_ID = "1022925160270-otbvb3hp9rrbga917eio6ujj7icvmsb9.apps.googleusercontent.com";

const STORAGE_SESSION_KEY = "party_accounts_session_v1";
const STORAGE_API_OVERRIDE_KEY = "party_accounts_api_url";
const STORAGE_GOOGLE_CLIENT_OVERRIDE_KEY = "party_accounts_google_client_id";
const STORAGE_RECORDED_MATCHES_KEY = "party_accounts_recorded_matches_v1";

export function getGoogleClientId() {
  try {
    return String(
      window.PARTY_ACCOUNTS_GOOGLE_CLIENT_ID ||
        localStorage.getItem(STORAGE_GOOGLE_CLIENT_OVERRIDE_KEY) ||
        GOOGLE_CLIENT_ID ||
        ""
    ).trim();
  } catch {
    return String(GOOGLE_CLIENT_ID || "").trim();
  }
}

export function isGoogleAuthConfigured() {
  return Boolean(getGoogleClientId());
}

export function getAccountsApiUrl() {
  let raw = "";
  try {
    raw = String(
      window.PARTY_ACCOUNTS_API_URL ||
        localStorage.getItem(STORAGE_API_OVERRIDE_KEY) ||
        ACCOUNTS_API_URL ||
        ""
    ).trim();
  } catch {
    raw = String(ACCOUNTS_API_URL || "").trim();
  }
  return raw.replace(/\/+$/, "");
}

export function isAccountsConfigured() {
  return Boolean(getAccountsApiUrl());
}

export function loadStoredSession() {
  try {
    const raw = localStorage.getItem(STORAGE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.sessionToken !== "string" || !parsed.user) return null;
    if (parsed.expiresAt && Number(parsed.expiresAt) <= Date.now()) {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredSession(session) {
  try {
    if (!session) {
      localStorage.removeItem(STORAGE_SESSION_KEY);
      return;
    }
    localStorage.setItem(STORAGE_SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota errors
  }
}

function getRecordedMatchKeys() {
  try {
    const raw = localStorage.getItem(STORAGE_RECORDED_MATCHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function markMatchKeyRecorded(matchKey) {
  try {
    const list = getRecordedMatchKeys();
    if (!list.includes(matchKey)) {
      list.unshift(matchKey);
      localStorage.setItem(STORAGE_RECORDED_MATCHES_KEY, JSON.stringify(list.slice(0, 60)));
    }
  } catch {
    // Ignore storage errors
  }
}

async function apiRequest(path, { method = "GET", body = null, token = "" } = {}) {
  const baseUrl = getAccountsApiUrl();
  if (!baseUrl) {
    return {
      ok: false,
      code: "not_configured",
      error: "Accounts API URL is not configured yet. Deploy party-accounts-api and set ACCOUNTS_API_URL.",
    };
  }

  const headers = { Accept: "application/json" };
  if (body !== null) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    const resp = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== null ? JSON.stringify(body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401 && token) {
        saveStoredSession(null);
      }
      return {
        ok: false,
        status: resp.status,
        code: data.code || "request_failed",
        error: data.error || `Request failed (${resp.status})`,
      };
    }
    return data;
  } catch {
    return {
      ok: false,
      code: "network_error",
      error: "Could not reach the accounts server. Check your connection and try again.",
    };
  }
}

export async function registerAccount({ displayName, avatarColor = "#1ED760", platform = "guilty_tracker" }) {
  const res = await apiRequest("/api/auth/register", {
    method: "POST",
    body: { displayName, avatarColor, platform },
  });
  if (res.ok && res.sessionToken && res.user) {
    saveStoredSession({
      sessionToken: res.sessionToken,
      expiresAt: res.expiresAt,
      user: res.user,
    });
  }
  return res;
}

export async function loginWithSyncCode({ syncCode, platform = "guilty_tracker" }) {
  const res = await apiRequest("/api/auth/sync-login", {
    method: "POST",
    body: { syncCode, platform },
  });
  if (res.ok && res.sessionToken && res.user) {
    saveStoredSession({
      sessionToken: res.sessionToken,
      expiresAt: res.expiresAt,
      user: res.user,
    });
  }
  return res;
}

export async function loginWithGoogle({ credential, platform = "guilty_tracker" }) {
  const res = await apiRequest("/api/auth/google", {
    method: "POST",
    body: { credential, platform },
  });
  if (res.ok && res.sessionToken && res.user) {
    saveStoredSession({
      sessionToken: res.sessionToken,
      expiresAt: res.expiresAt,
      user: res.user,
    });
  }
  return res;
}

export async function logoutAccount() {
  const session = loadStoredSession();
  if (session?.sessionToken && isAccountsConfigured()) {
    await apiRequest("/api/auth/logout", {
      method: "POST",
      token: session.sessionToken,
    });
  }
  saveStoredSession(null);
  return { ok: true };
}

export async function fetchProfile() {
  const session = loadStoredSession();
  if (!session?.sessionToken) return { ok: false, code: "signed_out", error: "Not signed in." };
  const res = await apiRequest("/api/me", { token: session.sessionToken });
  if (res.ok && res.user) {
    saveStoredSession({ ...session, user: res.user });
  }
  return res;
}

export async function updateProfile({ displayName, avatarColor }) {
  const session = loadStoredSession();
  if (!session?.sessionToken) return { ok: false, code: "signed_out", error: "Not signed in." };
  const res = await apiRequest("/api/me", {
    method: "PATCH",
    token: session.sessionToken,
    body: { displayName, avatarColor },
  });
  if (res.ok && res.user) {
    saveStoredSession({ ...session, user: res.user });
  }
  return res;
}

export async function fetchMatchHistory(limit = 15) {
  const session = loadStoredSession();
  if (!session?.sessionToken) return { ok: false, code: "signed_out", error: "Not signed in." };
  return apiRequest(`/api/me/history?limit=${encodeURIComponent(limit)}`, {
    token: session.sessionToken,
  });
}

export async function recordMatch({ matchKey, platform = "guilty_tracker", gameMode, playerCount, score, placement }) {
  const session = loadStoredSession();
  if (!session?.sessionToken || !isAccountsConfigured()) {
    return { ok: false, skipped: true };
  }
  if (!matchKey || getRecordedMatchKeys().includes(matchKey)) {
    return { ok: true, alreadyRecorded: true, skipped: true };
  }

  const res = await apiRequest("/api/matches/record", {
    method: "POST",
    token: session.sessionToken,
    body: { matchKey, platform, gameMode, playerCount, score, placement },
  });
  if (res.ok) {
    markMatchKeyRecorded(matchKey);
  }
  return res;
}
