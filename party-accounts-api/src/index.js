/**
 * Party Accounts API — Shared Accounts & Stats Worker (Cloudflare Workers + D1)
 *
 * Powers cross-platform profiles and lifetime stats for:
 *   - Guilty Tracker (platform: "guilty_tracker")
 *   - Party Hub Games (platform: "party_hub")
 *
 * Zero dependencies, SHA-256 hashing via Web Crypto API (<0.2 ms CPU on Free tier).
 */

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
const SYNC_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // No 0/O/1/I ambiguity
const ALLOWED_PLATFORMS = new Set(["guilty_tracker", "party_hub"]);
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const MODE_KEY_RE = /^[a-z0-9_]{2,40}$/;

function parseAllowedOrigins(env) {
  const raw = String(env.ALLOWED_ORIGINS || "*").trim();
  if (!raw || raw === "*") return ["*"];
  return raw
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

function buildCorsHeaders(request, env) {
  const allowed = parseAllowedOrigins(env);
  const origin = request.headers.get("Origin") || "";
  let allowOrigin = "*";

  if (!allowed.includes("*")) {
    if (origin && allowed.includes(origin.replace(/\/+$/, ""))) {
      allowOrigin = origin;
    } else if (allowed.length > 0) {
      allowOrigin = allowed[0];
    }
  }

  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

function jsonResponse(data, status, corsHeaders) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...corsHeaders,
    },
  });
}

function errorResponse(message, code, status, corsHeaders) {
  return jsonResponse({ ok: false, error: message, code }, status, corsHeaders);
}

function randomChars(length, alphabet = SYNC_ALPHABET) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function generateId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomChars(10, "abcdefghijklmnopqrstuvwxyz0123456789")}`;
}

function generateSyncCode() {
  // 12 chars (~60 bits entropy), formatted as GP-XXXX-XXXX-XXXX
  return `GP-${randomChars(4)}-${randomChars(4)}-${randomChars(4)}`;
}

function normalizeSyncCode(raw) {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function generateSessionToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return `pt_${hex}`;
}

async function sha256Hex(value) {
  const encoded = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, "0");
  }
  return hex;
}

function sanitizeDisplayName(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 28);
}

function sanitizeColor(raw) {
  const value = String(raw || "").trim();
  return HEX_COLOR_RE.test(value) ? value.toUpperCase() : "#1ED760";
}

function sanitizePlatform(raw) {
  const value = String(raw || "").trim().toLowerCase();
  return ALLOWED_PLATFORMS.has(value) ? value : null;
}

function sanitizeMode(raw) {
  const value = String(raw || "").trim().toLowerCase();
  return MODE_KEY_RE.test(value) ? value : null;
}

async function readJsonBody(request) {
  try {
    const text = await request.text();
    if (!text || text.length > 16_384) return null;
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function extractBearerToken(request) {
  const header = request.headers.get("Authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return "";
  return match[1].trim();
}

async function getAuthenticatedUser(request, env) {
  const token = extractBearerToken(request);
  if (!token || token.length < 16) return null;

  const tokenHash = await sha256Hex(token);
  const now = Date.now();

  const row = await env.DB.prepare(
    `SELECT u.id, u.display_name, u.avatar_color, u.created_at, u.updated_at, s.token_hash, s.expires_at
     FROM sessions s
     INNER JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2
     LIMIT 1`
  )
    .bind(tokenHash, now)
    .first();

  if (!row) return null;
  return {
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    user: {
      id: row.id,
      displayName: row.display_name,
      avatarColor: row.avatar_color,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
  };
}

async function createSession(env, userId, platform) {
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  const sessionToken = generateSessionToken();
  const tokenHash = await sha256Hex(sessionToken);

  await env.DB.prepare(
    `INSERT INTO sessions (token_hash, user_id, platform, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, ?5)`
  )
    .bind(tokenHash, userId, platform, now, expiresAt)
    .run();

  return { sessionToken, expiresAt };
}

function buildStatsPayload(rows) {
  let totalGames = 0;
  let totalWins = 0;
  let totalPodiums = 0;
  let totalPoints = 0;

  const platforms = {
    guilty_tracker: { gamesPlayed: 0, wins: 0, podiums: 0, totalPoints: 0, modes: {} },
    party_hub: { gamesPlayed: 0, wins: 0, podiums: 0, totalPoints: 0, modes: {} },
  };

  for (const r of rows || []) {
    const gamesPlayed = Number(r.games_played) || 0;
    const wins = Number(r.wins) || 0;
    const podiums = Number(r.podiums) || 0;
    const points = Number(r.total_points) || 0;
    const bestScore = Number(r.best_score) || 0;
    const lastPlayedAt = Number(r.last_played_at) || 0;

    totalGames += gamesPlayed;
    totalWins += wins;
    totalPodiums += podiums;
    totalPoints += points;

    if (!platforms[r.platform]) {
      platforms[r.platform] = { gamesPlayed: 0, wins: 0, podiums: 0, totalPoints: 0, modes: {} };
    }
    const p = platforms[r.platform];
    p.gamesPlayed += gamesPlayed;
    p.wins += wins;
    p.podiums += podiums;
    p.totalPoints += points;
    p.modes[r.game_mode] = { gamesPlayed, wins, podiums, totalPoints: points, bestScore, lastPlayedAt };
  }

  return {
    summary: {
      totalGames,
      totalWins,
      totalPodiums,
      winRate: totalGames > 0 ? Math.round((totalWins / totalGames) * 1000) / 10 : 0,
      totalPoints,
    },
    platforms,
  };
}

export default {
  async fetch(request, env) {
    const corsHeaders = buildCorsHeaders(request, env);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      // Health check
      if (path === "/" || path === "/health") {
        return jsonResponse(
          { ok: true, service: "party-accounts-api", platforms: [...ALLOWED_PLATFORMS] },
          200,
          corsHeaders
        );
      }

      if (!env.DB) {
        return errorResponse("D1 database binding 'DB' is not configured.", "db_missing", 500, corsHeaders);
      }

      // POST /api/auth/register
      if (path === "/api/auth/register" && request.method === "POST") {
        const body = await readJsonBody(request);
        if (!body) return errorResponse("Invalid JSON body.", "bad_request", 400, corsHeaders);

        const displayName = sanitizeDisplayName(body.displayName);
        if (displayName.length < 2) {
          return errorResponse("Display name must be at least 2 characters.", "invalid_name", 400, corsHeaders);
        }
        const avatarColor = sanitizeColor(body.avatarColor);
        const platform = sanitizePlatform(body.platform) || "guilty_tracker";

        const userId = generateId("u");
        const identityId = generateId("id");
        const syncCode = generateSyncCode();
        const syncHash = await sha256Hex(normalizeSyncCode(syncCode));
        const now = Date.now();

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO users (id, display_name, avatar_color, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)`
          ).bind(userId, displayName, avatarColor, now, now),
          env.DB.prepare(
            `INSERT INTO auth_identities (id, user_id, provider, provider_subject_hash, created_at)
             VALUES (?1, ?2, 'sync_code', ?3, ?4)`
          ).bind(identityId, userId, syncHash, now),
        ]);

        const { sessionToken, expiresAt } = await createSession(env, userId, platform);

        return jsonResponse(
          {
            ok: true,
            user: { id: userId, displayName, avatarColor, createdAt: now, updatedAt: now },
            syncCode,
            sessionToken,
            expiresAt,
          },
          201,
          corsHeaders
        );
      }

      // POST /api/auth/sync-login
      if (path === "/api/auth/sync-login" && request.method === "POST") {
        const body = await readJsonBody(request);
        if (!body) return errorResponse("Invalid JSON body.", "bad_request", 400, corsHeaders);

        const normalizedCode = normalizeSyncCode(body.syncCode);
        if (normalizedCode.length < 10) {
          return errorResponse("Enter a valid Sync Code (e.g. GP-XXXX-XXXX-XXXX).", "invalid_code", 400, corsHeaders);
        }
        const platform = sanitizePlatform(body.platform) || "guilty_tracker";
        const codeHash = await sha256Hex(normalizedCode);

        const userRow = await env.DB.prepare(
          `SELECT u.id, u.display_name, u.avatar_color, u.created_at, u.updated_at
           FROM auth_identities a
           INNER JOIN users u ON u.id = a.user_id
           WHERE a.provider = 'sync_code' AND a.provider_subject_hash = ?1
           LIMIT 1`
        )
          .bind(codeHash)
          .first();

        if (!userRow) {
          return errorResponse("No account found for that Sync Code.", "invalid_credentials", 401, corsHeaders);
        }

        const { sessionToken, expiresAt } = await createSession(env, userRow.id, platform);

        // Lazy cleanup of expired sessions for this user
        await env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1 AND expires_at <= ?2`)
          .bind(userRow.id, Date.now())
          .run();

        return jsonResponse(
          {
            ok: true,
            user: {
              id: userRow.id,
              displayName: userRow.display_name,
              avatarColor: userRow.avatar_color,
              createdAt: userRow.created_at,
              updatedAt: userRow.updated_at,
            },
            sessionToken,
            expiresAt,
          },
          200,
          corsHeaders
        );
      }

      // POST /api/auth/logout
      if (path === "/api/auth/logout" && request.method === "POST") {
        const auth = await getAuthenticatedUser(request, env);
        if (auth) {
          await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?1`).bind(auth.tokenHash).run();
        }
        return jsonResponse({ ok: true }, 200, corsHeaders);
      }

      // GET /api/me
      if (path === "/api/me" && request.method === "GET") {
        const auth = await getAuthenticatedUser(request, env);
        if (!auth) return errorResponse("Sign in required.", "unauthorized", 401, corsHeaders);

        const { results } = await env.DB.prepare(
          `SELECT platform, game_mode, games_played, wins, podiums, total_points, best_score, last_played_at
           FROM user_stats
           WHERE user_id = ?1`
        )
          .bind(auth.user.id)
          .all();

        const stats = buildStatsPayload(results);
        return jsonResponse({ ok: true, user: auth.user, ...stats }, 200, corsHeaders);
      }

      // PATCH /api/me
      if (path === "/api/me" && request.method === "PATCH") {
        const auth = await getAuthenticatedUser(request, env);
        if (!auth) return errorResponse("Sign in required.", "unauthorized", 401, corsHeaders);

        const body = await readJsonBody(request);
        if (!body) return errorResponse("Invalid JSON body.", "bad_request", 400, corsHeaders);

        const displayName =
          body.displayName !== undefined ? sanitizeDisplayName(body.displayName) : auth.user.displayName;
        if (displayName.length < 2) {
          return errorResponse("Display name must be at least 2 characters.", "invalid_name", 400, corsHeaders);
        }
        const avatarColor =
          body.avatarColor !== undefined ? sanitizeColor(body.avatarColor) : auth.user.avatarColor;
        const now = Date.now();

        await env.DB.prepare(
          `UPDATE users SET display_name = ?1, avatar_color = ?2, updated_at = ?3 WHERE id = ?4`
        )
          .bind(displayName, avatarColor, now, auth.user.id)
          .run();

        return jsonResponse(
          {
            ok: true,
            user: { ...auth.user, displayName, avatarColor, updatedAt: now },
          },
          200,
          corsHeaders
        );
      }

      // POST /api/matches/record
      if (path === "/api/matches/record" && request.method === "POST") {
        const auth = await getAuthenticatedUser(request, env);
        if (!auth) return errorResponse("Sign in required.", "unauthorized", 401, corsHeaders);

        const body = await readJsonBody(request);
        if (!body) return errorResponse("Invalid JSON body.", "bad_request", 400, corsHeaders);

        const matchKey = String(body.matchKey || "").trim().slice(0, 96);
        const platform = sanitizePlatform(body.platform);
        const gameMode = sanitizeMode(body.gameMode);
        const playerCount = Math.floor(Number(body.playerCount));
        const score = Math.floor(Number(body.score));
        const placement = Math.floor(Number(body.placement));

        if (!matchKey || matchKey.length < 6) {
          return errorResponse("Invalid matchKey.", "invalid_match_key", 400, corsHeaders);
        }
        if (!platform) {
          return errorResponse("Invalid platform.", "invalid_platform", 400, corsHeaders);
        }
        if (!gameMode) {
          return errorResponse("Invalid gameMode.", "invalid_mode", 400, corsHeaders);
        }
        if (!Number.isFinite(playerCount) || playerCount < 1 || playerCount > 32) {
          return errorResponse("Invalid playerCount.", "invalid_player_count", 400, corsHeaders);
        }
        if (!Number.isFinite(score) || score < 0 || score > 10000) {
          return errorResponse("Invalid score.", "invalid_score", 400, corsHeaders);
        }
        if (!Number.isFinite(placement) || placement < 1 || placement > playerCount) {
          return errorResponse("Invalid placement.", "invalid_placement", 400, corsHeaders);
        }

        const now = Date.now();
        const won = placement === 1 ? 1 : 0;
        const podium = placement <= 3 ? 1 : 0;

        // Ensure match_history row exists (idempotent across players sharing the same matchKey)
        let matchRow = await env.DB.prepare(`SELECT id FROM match_history WHERE match_key = ?1 LIMIT 1`)
          .bind(matchKey)
          .first();

        let matchId = matchRow?.id;
        if (!matchId) {
          matchId = generateId("m");
          await env.DB.prepare(
            `INSERT OR IGNORE INTO match_history (id, match_key, platform, game_mode, player_count, played_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
          )
            .bind(matchId, matchKey, platform, gameMode, playerCount, now)
            .run();

          matchRow = await env.DB.prepare(`SELECT id FROM match_history WHERE match_key = ?1 LIMIT 1`)
            .bind(matchKey)
            .first();
          matchId = matchRow?.id || matchId;
        }

        // Check if this user already recorded this match
        const existingParticipant = await env.DB.prepare(
          `SELECT match_id FROM match_participants WHERE match_id = ?1 AND user_id = ?2 LIMIT 1`
        )
          .bind(matchId, auth.user.id)
          .first();

        if (existingParticipant) {
          return jsonResponse({ ok: true, alreadyRecorded: true, matchId }, 200, corsHeaders);
        }

        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO match_participants (match_id, user_id, score, placement, won)
             VALUES (?1, ?2, ?3, ?4, ?5)`
          ).bind(matchId, auth.user.id, score, placement, won),
          env.DB.prepare(
            `INSERT INTO user_stats (user_id, platform, game_mode, games_played, wins, podiums, total_points, best_score, last_played_at)
             VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?6, ?7)
             ON CONFLICT(user_id, platform, game_mode) DO UPDATE SET
               games_played = games_played + 1,
               wins = wins + excluded.wins,
               podiums = podiums + excluded.podiums,
               total_points = total_points + excluded.total_points,
               best_score = MAX(best_score, excluded.best_score),
               last_played_at = excluded.last_played_at`
          ).bind(auth.user.id, platform, gameMode, won, podium, score, now),
        ]);

        return jsonResponse({ ok: true, alreadyRecorded: false, matchId }, 200, corsHeaders);
      }

      // GET /api/me/history?limit=20
      if (path === "/api/me/history" && request.method === "GET") {
        const auth = await getAuthenticatedUser(request, env);
        if (!auth) return errorResponse("Sign in required.", "unauthorized", 401, corsHeaders);

        const rawLimit = Number(url.searchParams.get("limit") || 20);
        const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 20));

        const { results } = await env.DB.prepare(
          `SELECT mh.id, mh.platform, mh.game_mode, mh.player_count, mh.played_at,
                  mp.score, mp.placement, mp.won
           FROM match_participants mp
           INNER JOIN match_history mh ON mh.id = mp.match_id
           WHERE mp.user_id = ?1
           ORDER BY mh.played_at DESC
           LIMIT ?2`
        )
          .bind(auth.user.id, limit)
          .all();

        return jsonResponse(
          {
            ok: true,
            history: (results || []).map((r) => ({
              matchId: r.id,
              platform: r.platform,
              gameMode: r.game_mode,
              playerCount: r.player_count,
              playedAt: r.played_at,
              score: r.score,
              placement: r.placement,
              won: Boolean(r.won),
            })),
          },
          200,
          corsHeaders
        );
      }

      // GET /api/leaderboard?platform=all&mode=all&limit=25
      if (path === "/api/leaderboard" && request.method === "GET") {
        const platformParam = String(url.searchParams.get("platform") || "all").toLowerCase();
        const modeParam = String(url.searchParams.get("mode") || "all").toLowerCase();
        const rawLimit = Number(url.searchParams.get("limit") || 25);
        const limit = Math.max(1, Math.min(50, Number.isFinite(rawLimit) ? Math.floor(rawLimit) : 25));

        const conditions = [];
        const binds = [];

        if (platformParam !== "all") {
          const p = sanitizePlatform(platformParam);
          if (!p) return errorResponse("Invalid platform filter.", "invalid_platform", 400, corsHeaders);
          conditions.push(`s.platform = ?${binds.length + 1}`);
          binds.push(p);
        }
        if (modeParam !== "all") {
          const m = sanitizeMode(modeParam);
          if (!m) return errorResponse("Invalid mode filter.", "invalid_mode", 400, corsHeaders);
          conditions.push(`s.game_mode = ?${binds.length + 1}`);
          binds.push(m);
        }

        const whereClause = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
        binds.push(limit);

        const { results } = await env.DB.prepare(
          `SELECT u.id, u.display_name, u.avatar_color,
                  SUM(s.games_played) AS games_played,
                  SUM(s.wins) AS wins,
                  SUM(s.total_points) AS total_points
           FROM user_stats s
           INNER JOIN users u ON u.id = s.user_id
           ${whereClause}
           GROUP BY u.id
           ORDER BY wins DESC, total_points DESC
           LIMIT ?${binds.length}`
        )
          .bind(...binds)
          .all();

        return jsonResponse(
          {
            ok: true,
            leaderboard: (results || []).map((r, i) => ({
              rank: i + 1,
              userId: r.id,
              displayName: r.display_name,
              avatarColor: r.avatar_color,
              gamesPlayed: Number(r.games_played) || 0,
              wins: Number(r.wins) || 0,
              totalPoints: Number(r.total_points) || 0,
            })),
          },
          200,
          corsHeaders
        );
      }

      return errorResponse("Not found.", "not_found", 404, corsHeaders);
    } catch (err) {
      console.error(JSON.stringify({ event: "unhandled_error", path, message: err?.message || String(err) }));
      return errorResponse("Internal server error.", "internal_error", 500, corsHeaders);
    }
  },
};
