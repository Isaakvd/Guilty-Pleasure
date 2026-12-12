/**
 * Kahoot-style 6-digit Game PIN room engine for SongPot.
 * Primary transport: PeerJS WebRTC DataChannels (works on GitHub Pages, Netlify, localhost,
 * 4G/5G, and any Wi-Fi with zero backend server required).
 * Secondary fallback: local server.py (/api/rooms/*) when running offline on a LAN.
 */

const PEER_PREFIX = "songpot-kahoot-";

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun3.l.google.com:19302" },
  { urls: "stun:stun4.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:global.stun.twilio.com:3478" },
];

const PEER_CONFIG = {
  iceServers: ICE_SERVERS,
  iceCandidatePoolSize: 4,
};

function isLikelyLocalHost() {
  const host = String(window.location.hostname || "").toLowerCase();
  if (!host || host === "localhost" || host === "127.0.0.1" || host.endsWith(".local")) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+$/.test(host)) return true;
  return false;
}

export function normalizePin(raw) {
  return String(raw || "").replace(/[^0-9A-Za-z]/g, "").toUpperCase().slice(0, 8);
}

export function formatPinDisplay(pin) {
  const clean = normalizePin(pin);
  if (/^\d{6}$/.test(clean)) {
    return `${clean.slice(0, 3)} ${clean.slice(3)}`;
  }
  return clean;
}

export function generateSixDigitPin() {
  const n = Math.floor(100000 + Math.random() * 900000);
  return String(n);
}

export async function fetchServerInfo() {
  try {
    const resp = await fetch("./api/info");
    if (!resp.ok) return null;
    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

/**
 * Builds the public join URL that goes inside the QR code.
 * - On HTTPS / hosted sites (GitHub Pages, etc.), uses the exact public page URL so ANY phone on 4G/5G/Wi-Fi works.
 * - On local loopback (127.0.0.1 / localhost), swaps to LAN IP if server.py provided one.
 */
export function buildJoinUrl(pin, serverInfo) {
  const cleanPin = normalizePin(pin);
  const url = new URL("./", window.location.href);
  if ((url.hostname === "127.0.0.1" || url.hostname === "localhost") && serverInfo?.lanIp && serverInfo.lanIp !== "127.0.0.1") {
    url.hostname = serverInfo.lanIp;
  }
  url.search = `?pin=${encodeURIComponent(cleanPin)}`;
  url.hash = "";
  return url.href;
}

/**
 * Host side of a Kahoot-style PIN room.
 */
export class KahootRoomHost {
  constructor({ onPlayerJoin, onPlayerSubmit, onPlayerVote, onMrWhiteGuess, onPlayerAction, onPlayerSearch, onStatusChange, buildPlayerView }) {
    this.pin = "";
    this.peer = null;
    this.transport = "idle"; // idle | peerjs | local
    this.signalingConnected = false;
    this.connections = new Map(); // conn.peer -> { conn, playerId }
    this.localPollTimer = null;
    this._broadcastTimer = null;
    this._reconnectTimer = null;
    this._keepaliveTimer = null;
    this._reconnectAttempt = 0;
    this._onOnline = null;
    this._onVisibility = null;
    this.onPlayerJoin = onPlayerJoin;
    this.onPlayerSubmit = onPlayerSubmit;
    this.onPlayerVote = onPlayerVote;
    this.onMrWhiteGuess = onMrWhiteGuess;
    this.onPlayerAction = onPlayerAction;
    this.onPlayerSearch = onPlayerSearch;
    this.onStatusChange = onStatusChange;
    this.buildPlayerView = buildPlayerView;
  }

  async open(initialState, { preferredPin = "" } = {}) {
    this.close();
    const cleanPreferred = normalizePin(preferredPin);

    // 1) Try PeerJS (works across internet, 4G/5G, GitHub Pages, and localhost)
    if (typeof window.Peer === "function") {
      try {
        const pin = await this._openPeerWithRetry(0, cleanPreferred);
        this.pin = pin;
        this.transport = "peerjs";
        this.onStatusChange?.({ transport: "peerjs", connected: true, pin });
        // Also mirror to local server.py silently if available (optional)
        this._tryCreateLocalRoom(pin, initialState).catch(() => {});
        return { pin, transport: "peerjs" };
      } catch {
        // Fall through to local server.py fallback
      }
    }

    // 2) Fallback: local server.py (/api/rooms)
    const fallbackPin = cleanPreferred || generateSixDigitPin();
    const local = await this._tryCreateLocalRoom(fallbackPin, initialState);
    if (!local) {
      throw new Error("Could not connect to the room service. Check your internet connection and try again.");
    }
    this.pin = local.code;
    this.transport = "local";
    this.onStatusChange?.({ transport: "local", connected: true, pin: this.pin });
    return { pin: this.pin, transport: "local" };
  }

  _openPeerWithRetry(attempt = 0, preferredPin = "") {
    return new Promise((resolve, reject) => {
      if (attempt >= 4) {
        reject(new Error("Could not reserve a room PIN."));
        return;
      }
      const pin = attempt === 0 && preferredPin ? preferredPin : generateSixDigitPin();
      const peerId = `${PEER_PREFIX}${pin}`;
      let settled = false;

      const peer = new window.Peer(peerId, {
        debug: 0,
        config: PEER_CONFIG,
      });

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try { peer.destroy(); } catch {}
          reject(new Error("Timed out opening Kahoot room."));
        }
      }, 9000);

      peer.on("open", () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        this.peer = peer;
        this.signalingConnected = true;
        this._reconnectAttempt = 0;
        this._attachHostPeerEvents(peer);
        resolve(pin);
      });

      peer.on("error", (err) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try { peer.destroy(); } catch {}
        if (err && err.type === "unavailable-id") {
          this._openPeerWithRetry(attempt + 1, "").then(resolve, reject);
        } else {
          reject(err || new Error("PeerJS error"));
        }
      });
    });
  }

  _safeSend(conn, payload) {
    if (!conn) return;
    if (conn.open) {
      try {
        conn.send(payload);
      } catch {
        // Ignore closed socket
      }
      return;
    }
    try {
      conn.once("open", () => {
        try {
          conn.send(payload);
        } catch {
          // Ignore closed socket
        }
      });
    } catch {
      // Ignore
    }
  }

  _scheduleSignalingReconnect(immediate = false) {
    if (!this.peer || this.peer.destroyed) return;
    if (!this.peer.disconnected) {
      this.signalingConnected = true;
      this._reconnectAttempt = 0;
      return;
    }
    if (this._reconnectTimer) return;
    const delay = immediate ? 150 : Math.min(10000, 1000 * Math.pow(2, Math.min(4, this._reconnectAttempt)));
    this._reconnectAttempt += 1;
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = null;
      if (!this.peer || this.peer.destroyed || !this.peer.disconnected) return;
      try {
        this.peer.reconnect();
      } catch {
        this._scheduleSignalingReconnect(false);
      }
    }, delay);
  }

  reconnectSignaling() {
    if (this._reconnectTimer) {
      window.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (!this.peer || this.peer.destroyed) return;
    if (this.peer.disconnected) {
      this._reconnectAttempt = 0;
      try {
        this.peer.reconnect();
      } catch {
        this._scheduleSignalingReconnect(false);
      }
    }
  }

  _attachHostPeerEvents(peer) {
    peer.on("connection", (conn) => {
      this.connections.set(conn.peer, { conn, playerId: null });

      conn.on("data", (msg) => {
        if (!msg || typeof msg !== "object") return;
        this._handleIncomingMessage(conn, msg);
      });

      conn.on("close", () => {
        this.connections.delete(conn.peer);
      });

      conn.on("error", () => {
        this.connections.delete(conn.peer);
      });
    });

    peer.on("open", () => {
      if (this._reconnectTimer) {
        window.clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
      this._reconnectAttempt = 0;
      this.signalingConnected = true;
      this.onStatusChange?.({ transport: "peerjs", connected: true, pin: this.pin });
    });

    peer.on("disconnected", () => {
      this.signalingConnected = false;
      this.onStatusChange?.({ transport: "peerjs", connected: false, pin: this.pin });
      this._scheduleSignalingReconnect(false);
    });

    peer.on("error", (err) => {
      const type = err?.type || "";
      if (type === "network" || type === "server-error" || type === "socket-error" || type === "socket-closed") {
        this.signalingConnected = false;
        this.onStatusChange?.({ transport: "peerjs", connected: false, pin: this.pin });
        this._scheduleSignalingReconnect(false);
      }
    });

    // Periodic signaling keepalive check (PeerJS cloud drops idle websockets silently)
    if (this._keepaliveTimer) window.clearInterval(this._keepaliveTimer);
    this._keepaliveTimer = window.setInterval(() => {
      if (!this.peer || this.peer.destroyed) return;
      if (this.peer.disconnected) {
        this.signalingConnected = false;
        this.onStatusChange?.({ transport: "peerjs", connected: false, pin: this.pin });
        this._scheduleSignalingReconnect(false);
      }
    }, 10000);

    this._onOnline = () => this._scheduleSignalingReconnect(true);
    this._onVisibility = () => {
      if (document.visibilityState === "visible") {
        this._scheduleSignalingReconnect(true);
      }
    };
    window.addEventListener("online", this._onOnline);
    document.addEventListener("visibilitychange", this._onVisibility);
  }

  _handleIncomingMessage(conn, msg) {
    let entry = this.connections.get(conn.peer);
    if (!entry) {
      entry = { conn, playerId: null };
      this.connections.set(conn.peer, entry);
    }

    if (msg.type === "join") {
      const player = this.onPlayerJoin?.({
        name: msg.name,
        color: msg.color,
        playerId: msg.playerId || "",
      });
      if (!player) {
        this._safeSend(conn, { type: "error", message: "Enter a valid player name." });
        return;
      }
      // Clean up any stale previous socket for the same playerId
      for (const [peerKey, other] of this.connections.entries()) {
        if (peerKey !== conn.peer && other.playerId === player.id) {
          this.connections.delete(peerKey);
          try { other.conn.close(); } catch {}
        }
      }
      entry.playerId = player.id;
      const roomView = this.buildPlayerView(player.id);
      this._safeSend(conn, { type: "joined", player, room: roomView });
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "submit" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onPlayerSubmit?.(msg.playerId, Array.isArray(msg.slips) ? msg.slips : []);
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "vote" && msg.voterId) {
      entry.playerId = msg.voterId;
      this.onPlayerVote?.(msg.voterId, {
        guessedPlayerId: msg.guessedPlayerId || "",
        yearGuess: msg.yearGuess ?? null,
        timelineSlot: msg.timelineSlot ?? null,
        artistGuess: String(msg.artistGuess || "").slice(0, 80),
        titleGuess: String(msg.titleGuess || "").slice(0, 80),
        guessA: String(msg.guessA || "").slice(0, 90),
        guessB: String(msg.guessB || "").slice(0, 90),
        entryId: String(msg.entryId || "").slice(0, 64),
        doubleDown: Boolean(msg.doubleDown),
      });
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "action" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onPlayerAction?.(msg.playerId, String(msg.action || ""), msg.payload || {});
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "mrwhite_guess" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onMrWhiteGuess?.(msg.playerId, String(msg.guess || "").slice(0, 120));
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "search" && msg.requestId) {
      const reqId = String(msg.requestId);
      const q = String(msg.query || "").trim().slice(0, 140);
      Promise.resolve(this.onPlayerSearch ? this.onPlayerSearch(q) : null)
        .then((tracks) => {
          this._safeSend(conn, { type: "search_results", requestId: reqId, tracks: Array.isArray(tracks) ? tracks : null });
        })
        .catch(() => {
          this._safeSend(conn, { type: "search_results", requestId: reqId, tracks: null });
        });
      return;
    }

    if (msg.type === "ping") {
      this._safeSend(conn, { type: "pong" });
    }
  }

  _scheduleBroadcast() {
    if (this._broadcastTimer) return;
    this._broadcastTimer = window.setTimeout(() => {
      this._broadcastTimer = null;
      this.broadcastState();
    }, 60);
  }

  broadcastState() {
    if (this._broadcastTimer) {
      window.clearTimeout(this._broadcastTimer);
      this._broadcastTimer = null;
    }
    for (const { conn, playerId } of this.connections.values()) {
      if (!conn.open || !playerId) continue;
      try {
        conn.send({
          type: "state",
          room: this.buildPlayerView(playerId),
        });
      } catch {
        // Ignore closed socket
      }
    }
  }

  async _tryCreateLocalRoom(pin, initialState) {
    try {
      const resp = await fetch("./api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: pin,
          phase: initialState.phase || "collect",
          songsPerPlayer: initialState.songsPerPlayer || 2,
          hideTitleUntilReveal: Boolean(initialState.hideTitleUntilReveal),
          players: initialState.players || [],
        }),
      });
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  async syncLocalMirror(payload) {
    if (!this.pin) return;
    try {
      await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    } catch {
      // Optional local mirror
    }
  }

  async pollLocalRoom() {
    if (!this.pin) return null;
    try {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}?role=host`);
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  close() {
    if (this.localPollTimer) {
      window.clearInterval(this.localPollTimer);
      this.localPollTimer = null;
    }
    if (this._broadcastTimer) {
      window.clearTimeout(this._broadcastTimer);
      this._broadcastTimer = null;
    }
    if (this._reconnectTimer) {
      window.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._keepaliveTimer) {
      window.clearInterval(this._keepaliveTimer);
      this._keepaliveTimer = null;
    }
    if (this._onOnline) {
      window.removeEventListener("online", this._onOnline);
      this._onOnline = null;
    }
    if (this._onVisibility) {
      document.removeEventListener("visibilitychange", this._onVisibility);
      this._onVisibility = null;
    }
    for (const { conn } of this.connections.values()) {
      try { conn.close(); } catch {}
    }
    this.connections.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.signalingConnected = false;
    this.transport = "idle";
  }
}

/**
 * Phone / Player side of a Kahoot-style PIN room.
 */
export class KahootRoomPlayer {
  constructor({ onStateUpdate, onDisconnect, onError, onProgress }) {
    this.pin = "";
    this.peer = null;
    this.conn = null;
    this.transport = "idle"; // peerjs | local
    this.playerId = "";
    this.localPollTimer = null;
    this.pendingSearches = new Map();
    this.onStateUpdate = onStateUpdate;
    this.onDisconnect = onDisconnect;
    this.onError = onError;
    this.onProgress = onProgress;
  }

  async join(rawPin, { name, color, existingPlayerId = "" }) {
    this.close();
    const pin = normalizePin(rawPin);
    if (!pin) throw new Error("Enter the Game PIN shown on the host screen.");
    if (!String(name || "").trim()) throw new Error("Enter your name first.");
    this.pin = pin;

    // 1) Fast LAN path: if served directly from local server.py, join immediately (<50ms, immune to NAT/WebRTC issues)
    if (isLikelyLocalHost()) {
      try {
        this.onProgress?.("Connecting to local lobby...");
        const localRes = await this._joinViaLocal(pin, { name, color, timeoutMs: 2000 });
        this.transport = "local";
        this.playerId = localRes.player.id;
        this._startLocalPolling();
        return localRes;
      } catch {
        // Fall through to PeerJS if room isn't on local server
      }
    }

    // 2) Try PeerJS direct connection to Host with automatic jittered retry
    if (typeof window.Peer === "function") {
      let lastPeerErr = null;
      const maxAttempts = 2;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          if (attempt > 1) {
            this.onProgress?.("Retrying connection...");
            const jitterMs = 650 + Math.floor(Math.random() * 650);
            await new Promise((r) => window.setTimeout(r, jitterMs));
          } else {
            this.onProgress?.("Connecting to lobby...");
          }
          const result = await this._joinViaPeer(pin, { name, color, existingPlayerId, attempt });
          this.transport = "peerjs";
          this.playerId = result.player.id;
          return result;
        } catch (peerErr) {
          lastPeerErr = peerErr;
          // Don't retry explicit validation errors from the host
          if (peerErr?.noRetry) break;
        }
      }

      // Fall through to local server.py check before failing
      try {
        const localRes = await this._joinViaLocal(pin, { name, color, timeoutMs: 2500 });
        this.transport = "local";
        this.playerId = localRes.player.id;
        this._startLocalPolling();
        return localRes;
      } catch {
        throw lastPeerErr;
      }
    }

    // 3) Fallback: local server.py
    const localRes = await this._joinViaLocal(pin, { name, color, timeoutMs: 4000 });
    this.transport = "local";
    this.playerId = localRes.player.id;
    this._startLocalPolling();
    return localRes;
  }

  _joinViaPeer(pin, { name, color, existingPlayerId, attempt = 1 }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stage = "signaling"; // signaling | connecting | handshaking
      let joinResendTimer = null;

      const peer = new window.Peer({
        debug: 0,
        config: PEER_CONFIG,
      });

      const cleanupTimers = () => {
        window.clearTimeout(timer);
        if (joinResendTimer) {
          window.clearInterval(joinResendTimer);
          joinResendTimer = null;
        }
      };

      const failAttempt = (message, { noRetry = false } = {}) => {
        if (settled) return;
        settled = true;
        cleanupTimers();
        try { peer.destroy(); } catch {}
        const err = new Error(message);
        err.noRetry = noRetry;
        reject(err);
      };

      const timeoutMs = attempt === 1 ? 10000 : 12000;
      const timer = window.setTimeout(() => {
        if (stage === "signaling") {
          failAttempt("Could not reach the lobby server. Check your internet connection and try again.");
        } else if (stage === "connecting") {
          failAttempt(
            `Found room ${formatPinDisplay(pin)}, but this network blocked direct connection. Try switching between Wi-Fi and mobile data, or tap Enter again.`
          );
        } else {
          failAttempt(`Room ${formatPinDisplay(pin)} took too long to respond. Tap Enter to try again.`);
        }
      }, timeoutMs);

      peer.on("open", () => {
        if (settled) return;
        stage = "connecting";
        this.onProgress?.(attempt > 1 ? "Retrying direct link..." : "Joining room...");
        const conn = peer.connect(`${PEER_PREFIX}${pin}`, { reliable: true });
        this.peer = peer;
        this.conn = conn;

        const sendJoinPayload = () => {
          if (!conn.open || settled) return;
          try {
            conn.send({ type: "join", name, color, playerId: existingPlayerId });
          } catch {
            // Ignore transient send failure
          }
        };

        conn.on("open", () => {
          if (settled) return;
          stage = "handshaking";
          this.onProgress?.("Entering lobby...");
          sendJoinPayload();
          joinResendTimer = window.setInterval(() => {
            if (settled || !conn.open) {
              if (joinResendTimer) {
                window.clearInterval(joinResendTimer);
                joinResendTimer = null;
              }
              return;
            }
            sendJoinPayload();
          }, 1400);
        });

        conn.on("data", (msg) => {
          if (!msg || typeof msg !== "object") return;
          if (msg.type === "joined" && !settled) {
            settled = true;
            cleanupTimers();
            resolve({ player: msg.player, room: msg.room });
            return;
          }
          if (msg.type === "error" && !settled) {
            failAttempt(msg.message || "Could not join room.", { noRetry: true });
            return;
          }
          if (msg.type === "search_results" && msg.requestId) {
            const resolver = this.pendingSearches.get(msg.requestId);
            if (resolver) {
              this.pendingSearches.delete(msg.requestId);
              resolver(Array.isArray(msg.tracks) ? msg.tracks : null);
            }
            return;
          }
          if (msg.type === "state" && msg.room) {
            this.onStateUpdate?.(msg.room);
          }
        });

        conn.on("close", () => {
          if (!settled) {
            failAttempt(`Room ${formatPinDisplay(pin)} closed or rejected the connection.`);
          } else {
            this.onDisconnect?.();
          }
        });

        conn.on("error", () => {
          if (!settled) {
            failAttempt(`Could not connect to room ${formatPinDisplay(pin)}.`);
          } else {
            this.onError?.("Connection interrupted.");
          }
        });
      });

      peer.on("error", (err) => {
        if (!settled) {
          const msg =
            err?.type === "peer-unavailable"
              ? `Room PIN ${formatPinDisplay(pin)} was not found. Double-check the PIN on the host screen.`
              : "Could not reach the host room. Check your internet connection and try again.";
          failAttempt(msg);
        }
      });
    });
  }

  async _joinViaLocal(pin, { name, color, timeoutMs = 4000 }) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(pin)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, color }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const contentType = resp.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        throw new Error("Local room server not available.");
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `Room ${formatPinDisplay(pin)} not found.`);
      return data;
    } finally {
      if (timer) window.clearTimeout(timer);
    }
  }

  _startLocalPolling() {
    if (this.localPollTimer) window.clearInterval(this.localPollTimer);
    this.localPollTimer = window.setInterval(async () => {
      if (!this.pin || !this.playerId) return;
      try {
        const resp = await fetch(
          `./api/rooms/${encodeURIComponent(this.pin)}?role=player&playerId=${encodeURIComponent(this.playerId)}`
        );
        if (resp.ok) {
          const room = await resp.json();
          this.onStateUpdate?.(room);
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 1500);
  }

  async searchViaHost(query, timeoutMs = 2600) {
    if (this.transport !== "peerjs" || !this.conn?.open) return null;
    const reqId = `srch_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingSearches.delete(reqId);
        resolve(null);
      }, timeoutMs);
      this.pendingSearches.set(reqId, (tracks) => {
        window.clearTimeout(timer);
        resolve(tracks);
      });
      try {
        this.conn.send({ type: "search", requestId: reqId, query: String(query || "").trim() });
      } catch {
        window.clearTimeout(timer);
        this.pendingSearches.delete(reqId);
        resolve(null);
      }
    });
  }

  async submitSlips(slips) {
    if (this.transport === "peerjs" && this.conn?.open) {
      this.conn.send({ type: "submit", playerId: this.playerId, slips });
      return;
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, slips }),
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data.room) this.onStateUpdate?.(data.room);
      }
      return;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  async submitVote(payload) {
    const data =
      typeof payload === "string"
        ? { guessedPlayerId: payload }
        : {
            guessedPlayerId: payload?.guessedPlayerId || "",
            yearGuess: payload?.yearGuess ?? null,
            timelineSlot: payload?.timelineSlot ?? null,
            artistGuess: String(payload?.artistGuess || "").slice(0, 80),
            titleGuess: String(payload?.titleGuess || "").slice(0, 80),
            guessA: String(payload?.guessA || "").slice(0, 90),
            guessB: String(payload?.guessB || "").slice(0, 90),
            entryId: String(payload?.entryId || "").slice(0, 64),
            doubleDown: Boolean(payload?.doubleDown),
          };

    if (this.transport === "peerjs" && this.conn?.open) {
      this.conn.send({ type: "vote", voterId: this.playerId, ...data });
      return;
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voterId: this.playerId, ...data }),
      });
      if (resp.ok) {
        const resJson = await resp.json();
        if (resJson.room) this.onStateUpdate?.(resJson.room);
      }
      return;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  async sendAction(action, payload = {}) {
    if (this.transport === "peerjs" && this.conn?.open) {
      this.conn.send({ type: "action", playerId: this.playerId, action, payload });
      return;
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, action, payload }),
      });
      if (resp.ok) {
        const resJson = await resp.json();
        if (resJson.room) this.onStateUpdate?.(resJson.room);
      }
      return;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  async submitMrWhiteGuess(guessText) {
    const clean = String(guessText || "").trim().slice(0, 120);
    if (!clean) return;
    if (this.transport === "peerjs" && this.conn?.open) {
      this.conn.send({ type: "mrwhite_guess", playerId: this.playerId, guess: clean });
      return;
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/mrwhite_guess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, guess: clean }),
      });
      if (resp.ok) {
        const resJson = await resp.json();
        if (resJson.room) this.onStateUpdate?.(resJson.room);
      }
      return;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  close() {
    if (this.localPollTimer) {
      window.clearInterval(this.localPollTimer);
      this.localPollTimer = null;
    }
    if (this.conn) {
      try { this.conn.close(); } catch {}
      this.conn = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.transport = "idle";
  }
}
