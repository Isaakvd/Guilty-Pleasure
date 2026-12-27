/**
 * Kahoot-style 6-digit Game PIN room engine for Guilty Tracker.
 * Primary transport: Dedicated WebSocket Room Server (Cloudflare Workers + Durable Objects)
 *   when WS_SERVER_URL is configured (fast, zero cold starts, reliable on 4G/5G & mobile sleep).
 * Fallback 1: PeerJS WebRTC DataChannels (used automatically if WS_SERVER_URL is empty).
 * Fallback 2: local server.py (/api/rooms/*) when running offline on a LAN.
 */

// Dedicated Cloudflare Workers + Durable Objects WebSocket room server
export const WS_SERVER_URL = "wss://guilty-tracker-ws.isaakvanduijn.workers.dev";

const PEER_PREFIX = "songpot-kahoot-";
const STORAGE_CLIENT_ID_KEY = "guilty_tracker_client_id_v1";
const STORAGE_HOST_SECRET_KEY = "guilty_tracker_host_secret_v1";

export function getWsServerUrl() {
  let raw = "";
  try {
    raw = String(window.GUILTY_TRACKER_WS_URL || localStorage.getItem("guilty_tracker_ws_url") || WS_SERVER_URL || "").trim();
  } catch {
    raw = String(WS_SERVER_URL || "").trim();
  }
  if (!raw) return "";
  if (raw.startsWith("https://")) raw = "wss://" + raw.slice("https://".length);
  else if (raw.startsWith("http://")) raw = "ws://" + raw.slice("http://".length);
  return raw.replace(/\/+$/, "");
}

function getOrCreateHostSecret() {
  try {
    const existing = sessionStorage.getItem(STORAGE_HOST_SECRET_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const generated = `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(STORAGE_HOST_SECRET_KEY, generated);
    return generated;
  } catch {
    return `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function getOrCreateClientId() {
  try {
    const existing = localStorage.getItem(STORAGE_CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const generated = `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(STORAGE_CLIENT_ID_KEY, generated);
    return generated;
  } catch {
    return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun2.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:global.stun.twilio.com:3478" },
  // Public TURN relay over ports 80/443 (UDP & TCP) so 4G/5G CGNAT & isolated Wi-Fi phones can connect!
  {
    urls: [
      "turn:openrelay.metered.ca:80",
      "turn:openrelay.metered.ca:80?transport=tcp",
      "turn:openrelay.metered.ca:443",
      "turn:openrelay.metered.ca:443?transport=tcp",
    ],
    username: "openrelayproject",
    credential: "openrelayproject",
  },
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
    this.ws = null;
    this.wsUrl = "";
    this.hostSecret = getOrCreateHostSecret();
    this._closedIntentionally = false;
    this.transport = "idle"; // idle | websocket | peerjs | local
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
    this._closedIntentionally = false;
    const cleanPreferred = normalizePin(preferredPin);

    // 1) Try Dedicated WebSocket Server (Cloudflare Workers + Durable Objects) when configured
    const wsBase = getWsServerUrl();
    if (wsBase && typeof WebSocket === "function") {
      try {
        this.wsUrl = wsBase;
        const pin = await this._openWsWithRetry(0, cleanPreferred);
        this.pin = pin;
        this.transport = "websocket";
        this.onStatusChange?.({ transport: "websocket", connected: true, pin });
        // Also mirror to local server.py silently if available (optional)
        this._tryCreateLocalRoom(pin, initialState).catch(() => {});
        return { pin, transport: "websocket" };
      } catch {
        // Fall through to PeerJS / local fallback
      }
    }

    // 2) Try PeerJS (works across internet, 4G/5G, GitHub Pages, and localhost)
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

    // 3) Fallback: local server.py (/api/rooms)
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

  _makeWsPlayerConn(connId) {
    const self = this;
    return {
      peer: connId,
      get open() {
        return Boolean(self.ws && self.ws.readyState === WebSocket.OPEN && self.connections.has(connId));
      },
      send(payload) {
        if (self.ws && self.ws.readyState === WebSocket.OPEN) {
          self.ws.send(JSON.stringify({ type: "to_player", connId, payload }));
        }
      },
      once() {},
      close() {
        if (self.ws && self.ws.readyState === WebSocket.OPEN) {
          self.ws.send(JSON.stringify({ type: "kick_conn", connId }));
        }
      },
    };
  }

  _openWsWithRetry(attempt = 0, preferredPin = "") {
    return new Promise((resolve, reject) => {
      if (attempt >= 4) {
        reject(new Error("Could not reserve a room PIN."));
        return;
      }
      const pin = attempt === 0 && preferredPin ? preferredPin : generateSixDigitPin();
      const wsEndpoint = `${this.wsUrl}/room/${encodeURIComponent(pin)}?role=host&secret=${encodeURIComponent(this.hostSecret)}`;
      let settled = false;
      let ws;
      try {
        ws = new WebSocket(wsEndpoint);
      } catch (err) {
        reject(err);
        return;
      }

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch {}
          reject(new Error("Timed out opening WebSocket room."));
        }
      }, 9000);

      ws.addEventListener("message", (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!settled && msg?.type === "host_ready") {
          settled = true;
          window.clearTimeout(timer);
          this.ws = ws;
          this.pin = pin;
          this.signalingConnected = true;
          this._reconnectAttempt = 0;
          this._attachHostWsEvents(ws);
          resolve(pin);
        }
      });

      ws.addEventListener("close", (event) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (event.code === 4009) {
          this._openWsWithRetry(attempt + 1, "").then(resolve, reject);
        } else {
          reject(new Error("WebSocket room server unavailable."));
        }
      });

      ws.addEventListener("error", () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try { ws.close(); } catch {}
        reject(new Error("WebSocket room server error."));
      });
    });
  }

  _attachHostWsEvents(ws) {
    ws.addEventListener("message", (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "pong" || msg.type === "host_ready") return;

      if (msg.type === "player_disconnected" && msg.connId) {
        this.connections.delete(String(msg.connId));
        return;
      }

      if (msg.type === "from_player" && msg.connId && msg.payload) {
        const connId = String(msg.connId);
        let entry = this.connections.get(connId);
        if (!entry) {
          entry = { conn: this._makeWsPlayerConn(connId), playerId: null, clientId: "" };
          this.connections.set(connId, entry);
        }
        this._handleIncomingMessage(entry.conn, msg.payload);
      }
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.signalingConnected = false;
      if (this._closedIntentionally) return;
      this.onStatusChange?.({ transport: "websocket", connected: false, pin: this.pin });
      this._scheduleWsReconnect(false);
    });

    ws.addEventListener("error", () => {
      if (this.ws !== ws || this._closedIntentionally) return;
      this.signalingConnected = false;
      this.onStatusChange?.({ transport: "websocket", connected: false, pin: this.pin });
    });

    if (this._keepaliveTimer) window.clearInterval(this._keepaliveTimer);
    this._keepaliveTimer = window.setInterval(() => {
      if (this._closedIntentionally || this.transport !== "websocket") return;
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        try {
          this.ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          this._scheduleWsReconnect(true);
        }
      } else {
        this._scheduleWsReconnect(false);
      }
    }, 15000);

    if (this._onOnline) window.removeEventListener("online", this._onOnline);
    if (this._onVisibility) document.removeEventListener("visibilitychange", this._onVisibility);
    this._onOnline = () => this._scheduleWsReconnect(true);
    this._onVisibility = () => {
      if (document.visibilityState === "visible") {
        this._scheduleWsReconnect(true);
      }
    };
    window.addEventListener("online", this._onOnline);
    document.addEventListener("visibilitychange", this._onVisibility);
  }

  _scheduleWsReconnect(immediate = false) {
    if (this._closedIntentionally || this.transport !== "websocket" || !this.pin || !this.wsUrl) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this._reconnectTimer) return;
    const delay = immediate ? 150 : Math.min(10000, 1000 * Math.pow(2, Math.min(4, this._reconnectAttempt)));
    this._reconnectAttempt += 1;
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = null;
      if (this._closedIntentionally || this.transport !== "websocket") return;
      const wsEndpoint = `${this.wsUrl}/room/${encodeURIComponent(this.pin)}?role=host&secret=${encodeURIComponent(this.hostSecret)}`;
      let ws;
      try {
        ws = new WebSocket(wsEndpoint);
      } catch {
        this._scheduleWsReconnect(false);
        return;
      }
      this.ws = ws;
      ws.addEventListener("open", () => {
        if (this.ws !== ws) return;
        this._reconnectAttempt = 0;
        this.signalingConnected = true;
        this.onStatusChange?.({ transport: "websocket", connected: true, pin: this.pin });
      });
      this._attachHostWsEvents(ws);
    }, delay);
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
    if (this.transport === "websocket") {
      this._reconnectAttempt = 0;
      this._scheduleWsReconnect(true);
      return;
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
      this.connections.set(conn.peer, { conn, playerId: null, clientId: "" });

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
      entry = { conn, playerId: null, clientId: "" };
      this.connections.set(conn.peer, entry);
    }

    if (msg.type === "join") {
      const clientId = String(msg.clientId || "").trim().slice(0, 64);
      const joinResult = this.onPlayerJoin?.({
        name: msg.name,
        color: msg.color,
        playerId: msg.playerId || "",
        clientId,
      });
      if (!joinResult) {
        this._safeSend(conn, { type: "error", message: "Enter a valid player name." });
        return;
      }
      if (joinResult.banned) {
        this._safeSend(conn, {
          type: "kicked",
          banned: true,
          message: joinResult.message || "You are banned from this game by the host.",
        });
        this.connections.delete(conn.peer);
        window.setTimeout(() => {
          try { conn.close(); } catch {}
        }, 160);
        return;
      }
      const player = joinResult.player || joinResult;
      // Clean up any stale previous socket for the same playerId
      for (const [peerKey, other] of this.connections.entries()) {
        if (peerKey !== conn.peer && other.playerId === player.id) {
          this.connections.delete(peerKey);
          try { other.conn.close(); } catch {}
        }
      }
      entry.playerId = player.id;
      entry.clientId = clientId || entry.clientId || "";
      const roomView = this.buildPlayerView(player.id);
      this._safeSend(conn, { type: "joined", player, room: roomView });
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "submit" && msg.playerId) {
      entry.playerId = msg.playerId;
      const storedCount = this.onPlayerSubmit?.(
        msg.playerId,
        Array.isArray(msg.slips) ? msg.slips : [],
        String(msg.playerName || "")
      );
      const roomView = this.buildPlayerView(entry.playerId);
      if (msg.requestId) {
        this._safeSend(conn, {
          type: "submit_ack",
          requestId: String(msg.requestId),
          count: typeof storedCount === "number" ? storedCount : (roomView?.mySlips?.length || 0),
          room: roomView,
        });
      }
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
      if (msg.requestId) {
        this._safeSend(conn, {
          type: "vote_ack",
          requestId: String(msg.requestId),
          room: this.buildPlayerView(entry.playerId),
        });
      }
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "action" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onPlayerAction?.(msg.playerId, String(msg.action || ""), msg.payload || {});
      if (msg.requestId) {
        this._safeSend(conn, {
          type: "action_ack",
          requestId: String(msg.requestId),
          room: this.buildPlayerView(entry.playerId),
        });
      }
      this._scheduleBroadcast();
      return;
    }

    if (msg.type === "mrwhite_guess" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onMrWhiteGuess?.(msg.playerId, String(msg.guess || "").slice(0, 120));
      if (msg.requestId) {
        this._safeSend(conn, {
          type: "mrwhite_guess_ack",
          requestId: String(msg.requestId),
          room: this.buildPlayerView(entry.playerId),
        });
      }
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
          coHostPlayerId: initialState.coHostPlayerId || null,
          bannedPlayers: initialState.bannedPlayers || [],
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

  async kickPlayer(playerId, message = "You were removed from this game by the host. You can rejoin with the Game PIN.") {
    if (!playerId) return;
    for (const [peerKey, entry] of this.connections.entries()) {
      if (entry.playerId === playerId) {
        this._safeSend(entry.conn, { type: "kicked", banned: false, message });
        this.connections.delete(peerKey);
        window.setTimeout(() => {
          try { entry.conn.close(); } catch {}
        }, 160);
      }
    }
    if (this.pin) {
      try {
        await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/kick`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ playerId }),
        });
      } catch {
        // Optional local mirror
      }
    }
  }

  async banPlayer(banEntry, message = "You were banned from this game by the host.") {
    const playerId = banEntry?.playerId || "";
    const clientId = banEntry?.clientId || "";
    if (!playerId && !clientId && !banEntry?.name) return;

    for (const [peerKey, entry] of this.connections.entries()) {
      if ((playerId && entry.playerId === playerId) || (clientId && entry.clientId === clientId)) {
        this._safeSend(entry.conn, { type: "kicked", banned: true, message });
        this.connections.delete(peerKey);
        window.setTimeout(() => {
          try { entry.conn.close(); } catch {}
        }, 160);
      }
    }
    if (this.pin) {
      try {
        await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/ban`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: banEntry?.id || "",
            playerId,
            clientId,
            name: banEntry?.name || "",
            color: banEntry?.color || "",
          }),
        });
      } catch {
        // Optional local mirror
      }
    }
  }

  async unbanPlayer(banEntry) {
    if (!banEntry || !this.pin) return;
    try {
      await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/unban`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: banEntry.id || "",
          playerId: banEntry.playerId || "",
          clientId: banEntry.clientId || "",
          name: banEntry.name || "",
        }),
      });
    } catch {
      // Optional local mirror
    }
  }

  close() {
    this._closedIntentionally = true;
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
    if (this.ws) {
      try { this.ws.close(1000, "Host closed room"); } catch {}
      this.ws = null;
    }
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
  constructor({ onStateUpdate, onDisconnect, onReconnected, onKicked, onError, onProgress }) {
    this.pin = "";
    this.peer = null;
    this.ws = null;
    this.wsUrl = "";
    this.conn = null;
    this.transport = "idle"; // websocket | peerjs | local
    this.playerId = "";
    this.clientId = getOrCreateClientId();
    this.playerName = "";
    this.playerColor = "";
    this.localPollTimer = null;
    this.pendingSearches = new Map();
    this.pendingAcks = new Map();
    this._heartbeatTimer = null;
    this._pongTimer = null;
    this._reconnectingPromise = null;
    this._kicked = false;
    this._closedIntentionally = false;
    this._onVisibility = null;
    this._onOnline = null;
    this.onStateUpdate = onStateUpdate;
    this.onDisconnect = onDisconnect;
    this.onReconnected = onReconnected;
    this.onKicked = onKicked;
    this.onError = onError;
    this.onProgress = onProgress;
  }

  async join(rawPin, { name, color, existingPlayerId = "" }) {
    this.close();
    this._kicked = false;
    this._closedIntentionally = false;
    const pin = normalizePin(rawPin);
    if (!pin) throw new Error("Enter the Game PIN shown on the host screen.");
    if (!String(name || "").trim()) throw new Error("Enter your name first.");
    this.pin = pin;
    this.playerName = String(name || "").trim();
    this.playerColor = color || "";

    // 1) Fast LAN path: if served directly from local server.py, join immediately (<50ms, immune to NAT/WebRTC issues)
    if (isLikelyLocalHost()) {
      try {
        this.onProgress?.("Connecting to local lobby...");
        const localRes = await this._joinViaLocal(pin, { name, color, existingPlayerId, timeoutMs: 2000 });
        this.transport = "local";
        this.playerId = localRes.player.id;
        this._startLocalPolling();
        return localRes;
      } catch (localErr) {
        if (localErr?.noRetry) throw localErr;
        // Fall through to PeerJS if room isn't on local server
      }
    }

    // 2) Try Dedicated WebSocket Server (Cloudflare Workers + Durable Objects) when configured
    const wsBase = getWsServerUrl();
    if (wsBase && typeof WebSocket === "function") {
      this.wsUrl = wsBase;
      try {
        this.onProgress?.("Connecting to lobby...");
        const result = await this._joinViaWebSocket(pin, { name, color, existingPlayerId });
        this.transport = "websocket";
        this.playerId = result.player.id;
        this._startHeartbeat();
        return result;
      } catch (wsErr) {
        if (wsErr?.noRetry) throw wsErr;
        // Fall through to PeerJS / local fallback if WS server is unreachable
      }
    }

    // 3) Try PeerJS direct connection to Host with automatic jittered retry
    if (typeof window.Peer === "function") {
      let lastPeerErr = null;
      const maxAttempts = 2;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          if (attempt > 1) {
            this.onProgress?.("Retrying connection...");
            const jitterMs = 600 + Math.floor(Math.random() * 600);
            await new Promise((r) => window.setTimeout(r, jitterMs));
          } else {
            this.onProgress?.("Connecting to lobby...");
          }
          const result = await this._joinViaPeer(pin, { name, color, existingPlayerId, attempt });
          this.transport = "peerjs";
          this.playerId = result.player.id;
          this._startHeartbeat();
          return result;
        } catch (peerErr) {
          lastPeerErr = peerErr;
          // Don't retry explicit validation or ban rejections from the host
          if (peerErr?.noRetry) throw peerErr;
        }
      }

      // Fall through to local server.py check before failing
      try {
        const localRes = await this._joinViaLocal(pin, { name, color, existingPlayerId, timeoutMs: 2500 });
        this.transport = "local";
        this.playerId = localRes.player.id;
        this._startLocalPolling();
        return localRes;
      } catch (localErr) {
        if (localErr?.noRetry) throw localErr;
        throw lastPeerErr;
      }
    }

    // 3) Fallback: local server.py
    const localRes = await this._joinViaLocal(pin, { name, color, existingPlayerId, timeoutMs: 4000 });
    this.transport = "local";
    this.playerId = localRes.player.id;
    this._startLocalPolling();
    return localRes;
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    if (this.transport !== "peerjs" && this.transport !== "websocket") return;

    const sendPing = () => {
      if (this._closedIntentionally || this._kicked) return;
      if (!this.conn || !this.conn.open) {
        this._triggerAutoReconnect();
        return;
      }
      if (this._pongTimer) return; // Ping already in flight
      try {
        this.conn.send({ type: "ping" });
      } catch {
        this._triggerAutoReconnect();
        return;
      }
      this._pongTimer = window.setTimeout(() => {
        this._pongTimer = null;
        // Socket silently died (e.g., mobile screen lock / switched to Spotify)
        this._triggerAutoReconnect();
      }, 3800);
    };

    this._heartbeatTimer = window.setInterval(sendPing, 8500);
    this._onVisibility = () => {
      if (document.visibilityState === "visible") sendPing();
    };
    this._onOnline = () => sendPing();
    document.addEventListener("visibilitychange", this._onVisibility);
    window.addEventListener("online", this._onOnline);
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) {
      window.clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
    if (this._pongTimer) {
      window.clearTimeout(this._pongTimer);
      this._pongTimer = null;
    }
    if (this._onVisibility) {
      document.removeEventListener("visibilitychange", this._onVisibility);
      this._onVisibility = null;
    }
    if (this._onOnline) {
      window.removeEventListener("online", this._onOnline);
      this._onOnline = null;
    }
  }

  async _triggerAutoReconnect() {
    if (this._closedIntentionally || this._kicked || !this.pin || !this.playerName) return false;
    if (this._reconnectingPromise) return this._reconnectingPromise;

    this._stopHeartbeat();
    this.onDisconnect?.();

    this._reconnectingPromise = (async () => {
      try {
        const useWs = this.transport === "websocket" && Boolean(this.wsUrl);
        if (this.conn) {
          try { this.conn.close(); } catch {}
          this.conn = null;
        }
        if (this.ws) {
          try { this.ws.close(); } catch {}
          this.ws = null;
        }
        if (this.peer) {
          try { this.peer.destroy(); } catch {}
          this.peer = null;
        }

        const result = useWs
          ? await this._joinViaWebSocket(this.pin, {
              name: this.playerName,
              color: this.playerColor,
              existingPlayerId: this.playerId,
            })
          : await this._joinViaPeer(this.pin, {
              name: this.playerName,
              color: this.playerColor,
              existingPlayerId: this.playerId,
              attempt: 1,
            });
        if (this._closedIntentionally || this._kicked) return false;
        this.transport = useWs ? "websocket" : "peerjs";
        this.playerId = result.player.id;
        this._startHeartbeat();
        this.onReconnected?.(result);
        return true;
      } catch {
        return false;
      } finally {
        this._reconnectingPromise = null;
      }
    })();

    return this._reconnectingPromise;
  }

  _joinViaWebSocket(pin, { name, color, existingPlayerId }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let joinResendTimer = null;
      const wsEndpoint = `${this.wsUrl}/room/${encodeURIComponent(pin)}?role=player`;
      let ws;
      try {
        ws = new WebSocket(wsEndpoint);
      } catch (err) {
        reject(err);
        return;
      }

      const connAdapter = {
        get open() {
          return ws.readyState === WebSocket.OPEN;
        },
        send(payload) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(payload));
          }
        },
        close() {
          try { ws.close(); } catch {}
        },
      };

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
        try { ws.close(); } catch {}
        const err = new Error(message);
        err.noRetry = noRetry;
        reject(err);
      };

      const timer = window.setTimeout(() => {
        failAttempt(`Room ${formatPinDisplay(pin)} took too long to respond. Tap Enter to try again.`);
      }, 9000);

      const sendJoinPayload = () => {
        if (settled || ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(JSON.stringify({ type: "join", name, color, playerId: existingPlayerId, clientId: this.clientId }));
        } catch {}
      };

      ws.addEventListener("open", () => {
        if (settled) return;
        this.ws = ws;
        this.conn = connAdapter;
        this.onProgress?.("Entering lobby...");
        sendJoinPayload();
        joinResendTimer = window.setInterval(() => {
          if (settled || ws.readyState !== WebSocket.OPEN) {
            if (joinResendTimer) {
              window.clearInterval(joinResendTimer);
              joinResendTimer = null;
            }
            return;
          }
          sendJoinPayload();
        }, 1400);
      });

      ws.addEventListener("message", (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!msg || typeof msg !== "object") return;
        if (msg.type === "pong") {
          if (this._pongTimer) {
            window.clearTimeout(this._pongTimer);
            this._pongTimer = null;
          }
          return;
        }
        if (msg.type === "kicked") {
          this._kicked = true;
          this._stopHeartbeat();
          const isBanned = Boolean(msg.banned);
          const kickMsg =
            msg.message ||
            (isBanned
              ? "You were banned from this game by the host."
              : "You were removed from this game by the host. You can rejoin with the Game PIN.");
          if (!settled) {
            failAttempt(kickMsg, { noRetry: true });
          } else {
            this.close();
            this.onKicked?.(kickMsg, { banned: isBanned });
          }
          return;
        }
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
        if (msg.requestId && (msg.type === "submit_ack" || msg.type === "vote_ack" || msg.type === "action_ack" || msg.type === "mrwhite_guess_ack")) {
          const resolver = this.pendingAcks.get(msg.requestId);
          if (resolver) {
            this.pendingAcks.delete(msg.requestId);
            resolver(msg);
          }
          if (msg.room) this.onStateUpdate?.(msg.room);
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

      ws.addEventListener("close", (event) => {
        if (!settled) {
          if (event.code === 4004) {
            failAttempt(
              `Room PIN ${formatPinDisplay(pin)} was not found. Double-check the PIN on the host screen.`,
              { noRetry: true }
            );
          } else {
            failAttempt(`Could not connect to room ${formatPinDisplay(pin)}.`);
          }
        } else if (!this._closedIntentionally && !this._kicked && this.ws === ws) {
          this._triggerAutoReconnect();
        }
      });

      ws.addEventListener("error", () => {
        if (!settled) {
          failAttempt("Could not reach the lobby server. Check your internet connection and try again.");
        } else if (!this._closedIntentionally && !this._kicked && this.ws === ws) {
          this._triggerAutoReconnect();
        }
      });
    });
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
            `Found room ${formatPinDisplay(pin)}, but couldn't establish a direct peer connection on this Wi-Fi/network. Try switching between Wi-Fi and mobile data, or tap Enter again.`
          );
        } else {
          failAttempt(`Room ${formatPinDisplay(pin)} took too long to respond. Tap Enter to try again.`);
        }
      }, timeoutMs);

      peer.on("open", () => {
        if (settled) return;
        stage = "connecting";
        this.onProgress?.(attempt > 1 ? "Retrying direct link..." : "Joining room...");
        const conn = peer.connect(`${PEER_PREFIX}${pin}`, { reliable: true, serialization: "json" });
        this.peer = peer;
        this.conn = conn;

        // Detect ICE failures quickly instead of waiting the full 10-12s timeout!
        try {
          const pc = conn.peerConnection;
          if (pc) {
            pc.addEventListener("iceconnectionstatechange", () => {
              if (!settled && pc.iceConnectionState === "failed") {
                failAttempt(
                  `Found room ${formatPinDisplay(pin)}, but direct connection failed on this network. Retrying...`
                );
              }
            });
          }
        } catch {
          // Ignore if peerConnection isn't exposed yet
        }

        const sendJoinPayload = () => {
          if (!conn.open || settled) return;
          try {
            conn.send({ type: "join", name, color, playerId: existingPlayerId, clientId: this.clientId });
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
          if (msg.type === "pong") {
            if (this._pongTimer) {
              window.clearTimeout(this._pongTimer);
              this._pongTimer = null;
            }
            return;
          }
          if (msg.type === "kicked") {
            this._kicked = true;
            this._stopHeartbeat();
            const isBanned = Boolean(msg.banned);
            const kickMsg =
              msg.message ||
              (isBanned
                ? "You were banned from this game by the host."
                : "You were removed from this game by the host. You can rejoin with the Game PIN.");
            if (!settled) {
              failAttempt(kickMsg, { noRetry: true });
            } else {
              this.close();
              this.onKicked?.(kickMsg, { banned: isBanned });
            }
            return;
          }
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
          if (msg.requestId && (msg.type === "submit_ack" || msg.type === "vote_ack" || msg.type === "action_ack" || msg.type === "mrwhite_guess_ack")) {
            const resolver = this.pendingAcks.get(msg.requestId);
            if (resolver) {
              this.pendingAcks.delete(msg.requestId);
              resolver(msg);
            }
            if (msg.room) this.onStateUpdate?.(msg.room);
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
          } else if (!this._closedIntentionally && !this._kicked && this.conn === conn) {
            this._triggerAutoReconnect();
          }
        });

        conn.on("error", () => {
          if (!settled) {
            failAttempt(`Could not connect to room ${formatPinDisplay(pin)}.`);
          } else if (!this._closedIntentionally && !this._kicked && this.conn === conn) {
            this._triggerAutoReconnect();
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

  _sendPeerWithAck(payload, timeoutMs = 3500) {
    if (!this.conn?.open) return Promise.resolve(null);
    const reqId = `ack_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        this.pendingAcks.delete(reqId);
        resolve(null);
      }, timeoutMs);
      this.pendingAcks.set(reqId, (ackMsg) => {
        window.clearTimeout(timer);
        resolve(ackMsg);
      });
      try {
        this.conn.send({ ...payload, requestId: reqId });
      } catch {
        window.clearTimeout(timer);
        this.pendingAcks.delete(reqId);
        resolve(null);
      }
    });
  }

  async _sendPeerReliably(payload) {
    // 1) Try sending on current socket & wait for host ACK
    if (this.conn?.open) {
      const ack = await this._sendPeerWithAck(payload, 3500);
      if (ack) return ack;
    }
    // 2) No ACK -> mobile socket probably died silently! Auto-reconnect once and resend!
    const reconnected = await this._triggerAutoReconnect();
    if (reconnected && this.conn?.open) {
      const retryAck = await this._sendPeerWithAck(payload, 4000);
      if (retryAck) return retryAck;
    }
    throw new Error("Connection paused — tap Reconnect to sync with the host.");
  }

  async _joinViaLocal(pin, { name, color, existingPlayerId = "", timeoutMs = 4000 }) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? window.setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(pin)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, color, playerId: existingPlayerId, clientId: this.clientId }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const contentType = resp.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) {
        throw new Error("Local room server not available.");
      }
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const err = new Error(data.error || `Room ${formatPinDisplay(pin)} not found.`);
        if (resp.status === 403 || data.banned || resp.status === 400) {
          err.noRetry = true;
        }
        throw err;
      }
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
          `./api/rooms/${encodeURIComponent(this.pin)}?role=player&playerId=${encodeURIComponent(this.playerId)}&clientId=${encodeURIComponent(this.clientId)}`
        );
        if (resp.status === 403) {
          const errData = await resp.json().catch(() => ({}));
          if (errData.kicked || errData.banned) {
            this._kicked = true;
            this.close();
            this.onKicked?.(
              errData.error ||
                (errData.banned
                  ? "You were banned from this game by the host."
                  : "You were removed from this game by the host. You can rejoin with the Game PIN."),
              { banned: Boolean(errData.banned) }
            );
            return;
          }
        }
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
    if ((this.transport !== "peerjs" && this.transport !== "websocket") || !this.conn?.open) return null;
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
    if (this.transport === "peerjs" || this.transport === "websocket") {
      return this._sendPeerReliably({
        type: "submit",
        playerId: this.playerId,
        playerName: this.playerName,
        slips,
      });
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, slips }),
      });
      if (!resp.ok) throw new Error("Could not sync songs with host.");
      const data = await resp.json();
      if (data.room) this.onStateUpdate?.(data.room);
      return { count: data.room?.mySlips?.length ?? slips.length, room: data.room };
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

    if (this.transport === "peerjs" || this.transport === "websocket") {
      return this._sendPeerReliably({ type: "vote", voterId: this.playerId, ...data });
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/vote`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ voterId: this.playerId, ...data }),
      });
      if (!resp.ok) throw new Error("Could not send vote to host.");
      const resJson = await resp.json();
      if (resJson.room) this.onStateUpdate?.(resJson.room);
      return resJson;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  async sendAction(action, payload = {}) {
    if (this.transport === "peerjs" || this.transport === "websocket") {
      return this._sendPeerReliably({ type: "action", playerId: this.playerId, action, payload });
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/action`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, action, payload }),
      });
      if (!resp.ok) throw new Error("Could not send action to host.");
      const resJson = await resp.json();
      if (resJson.room) this.onStateUpdate?.(resJson.room);
      return resJson;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  async submitMrWhiteGuess(guessText) {
    const clean = String(guessText || "").trim().slice(0, 120);
    if (!clean) return;
    if (this.transport === "peerjs" || this.transport === "websocket") {
      return this._sendPeerReliably({ type: "mrwhite_guess", playerId: this.playerId, guess: clean });
    }
    if (this.transport === "local") {
      const resp = await fetch(`./api/rooms/${encodeURIComponent(this.pin)}/mrwhite_guess`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playerId: this.playerId, guess: clean }),
      });
      if (!resp.ok) throw new Error("Could not send guess to host.");
      const resJson = await resp.json();
      if (resJson.room) this.onStateUpdate?.(resJson.room);
      return resJson;
    }
    throw new Error("Disconnected from host. Tap Reconnect.");
  }

  close() {
    this._closedIntentionally = true;
    this._stopHeartbeat();
    if (this.localPollTimer) {
      window.clearInterval(this.localPollTimer);
      this.localPollTimer = null;
    }
    for (const resolver of this.pendingAcks.values()) {
      try { resolver(null); } catch {}
    }
    this.pendingAcks.clear();
    if (this.conn) {
      try { this.conn.close(); } catch {}
      this.conn = null;
    }
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.transport = "idle";
  }
}
