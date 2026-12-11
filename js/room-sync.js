/**
 * Kahoot-style 6-digit Game PIN room engine for SongPot.
 * Primary transport: PeerJS WebRTC DataChannels (works on GitHub Pages, Netlify, localhost,
 * 4G/5G, and any Wi-Fi with zero backend server required).
 * Secondary fallback: local server.py (/api/rooms/*) when running offline on a LAN.
 */

const PEER_PREFIX = "songpot-kahoot-";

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
    this.connections = new Map(); // conn.peer -> { conn, playerId }
    this.localPollTimer = null;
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
        config: {
          iceServers: [
            { urls: "stun:stun.l.google.com:19302" },
            { urls: "stun:stun1.l.google.com:19302" },
          ],
        },
      });

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try { peer.destroy(); } catch {}
          reject(new Error("Timed out opening Kahoot room."));
        }
      }, 7000);

      peer.on("open", () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        this.peer = peer;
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

    peer.on("disconnected", () => {
      this.onStatusChange?.({ transport: "peerjs", connected: false, pin: this.pin });
      try {
        peer.reconnect();
      } catch {
        // Ignore
      }
    });
  }

  _handleIncomingMessage(conn, msg) {
    const entry = this.connections.get(conn.peer);
    if (!entry) return;

    if (msg.type === "join") {
      const player = this.onPlayerJoin?.({
        name: msg.name,
        color: msg.color,
        playerId: msg.playerId || "",
      });
      if (!player) {
        conn.send({ type: "error", message: "Enter a valid player name." });
        return;
      }
      entry.playerId = player.id;
      const roomView = this.buildPlayerView(player.id);
      conn.send({ type: "joined", player, room: roomView });
      this.broadcastState();
      return;
    }

    if (msg.type === "submit" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onPlayerSubmit?.(msg.playerId, Array.isArray(msg.slips) ? msg.slips : []);
      this.broadcastState();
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
      this.broadcastState();
      return;
    }

    if (msg.type === "action" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onPlayerAction?.(msg.playerId, String(msg.action || ""), msg.payload || {});
      this.broadcastState();
      return;
    }

    if (msg.type === "mrwhite_guess" && msg.playerId) {
      entry.playerId = msg.playerId;
      this.onMrWhiteGuess?.(msg.playerId, String(msg.guess || "").slice(0, 120));
      this.broadcastState();
      return;
    }

    if (msg.type === "search" && msg.requestId) {
      const reqId = String(msg.requestId);
      const q = String(msg.query || "").trim().slice(0, 140);
      Promise.resolve(this.onPlayerSearch ? this.onPlayerSearch(q) : null)
        .then((tracks) => {
          if (conn.open) {
            conn.send({ type: "search_results", requestId: reqId, tracks: Array.isArray(tracks) ? tracks : null });
          }
        })
        .catch(() => {
          if (conn.open) {
            conn.send({ type: "search_results", requestId: reqId, tracks: null });
          }
        });
      return;
    }

    if (msg.type === "ping") {
      conn.send({ type: "pong" });
    }
  }

  broadcastState() {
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
    for (const { conn } of this.connections.values()) {
      try { conn.close(); } catch {}
    }
    this.connections.clear();
    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.transport = "idle";
  }
}

/**
 * Phone / Player side of a Kahoot-style PIN room.
 */
export class KahootRoomPlayer {
  constructor({ onStateUpdate, onDisconnect, onError }) {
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
  }

  async join(rawPin, { name, color, existingPlayerId = "" }) {
    this.close();
    const pin = normalizePin(rawPin);
    if (!pin) throw new Error("Enter the Game PIN shown on the host screen.");
    if (!String(name || "").trim()) throw new Error("Enter your name first.");
    this.pin = pin;

    // 1) Try PeerJS direct connection to Host
    if (typeof window.Peer === "function") {
      try {
        const result = await this._joinViaPeer(pin, { name, color, existingPlayerId });
        this.transport = "peerjs";
        this.playerId = result.player.id;
        return result;
      } catch (peerErr) {
        // Fall through to local server.py check before failing
        try {
          const localRes = await this._joinViaLocal(pin, { name, color });
          this.transport = "local";
          this.playerId = localRes.player.id;
          this._startLocalPolling();
          return localRes;
        } catch {
          throw peerErr;
        }
      }
    }

    // 2) Fallback: local server.py
    const localRes = await this._joinViaLocal(pin, { name, color });
    this.transport = "local";
    this.playerId = localRes.player.id;
    this._startLocalPolling();
    return localRes;
  }

  _joinViaPeer(pin, { name, color, existingPlayerId }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const peer = new window.Peer({
        debug: 0,
        config: {
          iceServers: [
            { urls: "stun:stun.l.google.com:19302" },
            { urls: "stun:stun1.l.google.com:19302" },
          ],
        },
      });

      const timer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try { peer.destroy(); } catch {}
          reject(new Error(`Could not find room PIN ${formatPinDisplay(pin)}. Check the PIN on the host screen.`));
        }
      }, 9000);

      peer.on("open", () => {
        const conn = peer.connect(`${PEER_PREFIX}${pin}`, { reliable: true });
        this.peer = peer;
        this.conn = conn;

        conn.on("open", () => {
          conn.send({ type: "join", name, color, playerId: existingPlayerId });
        });

        conn.on("data", (msg) => {
          if (!msg || typeof msg !== "object") return;
          if (msg.type === "joined" && !settled) {
            settled = true;
            window.clearTimeout(timer);
            resolve({ player: msg.player, room: msg.room });
            return;
          }
          if (msg.type === "error" && !settled) {
            settled = true;
            window.clearTimeout(timer);
            reject(new Error(msg.message || "Could not join room."));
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
            settled = true;
            window.clearTimeout(timer);
            reject(new Error(`Room ${formatPinDisplay(pin)} closed.`));
          } else {
            this.onDisconnect?.();
          }
        });

        conn.on("error", () => {
          if (!settled) {
            settled = true;
            window.clearTimeout(timer);
            reject(new Error(`Could not connect to room ${formatPinDisplay(pin)}.`));
          } else {
            this.onError?.("Connection interrupted.");
          }
        });
      });

      peer.on("error", (err) => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timer);
          try { peer.destroy(); } catch {}
          const msg =
            err?.type === "peer-unavailable"
              ? `Room PIN ${formatPinDisplay(pin)} was not found. Double-check the PIN on the host screen.`
              : "Could not reach the host room. Check your internet connection.";
          reject(new Error(msg));
        }
      });
    });
  }

  async _joinViaLocal(pin, { name, color }) {
    const resp = await fetch(`./api/rooms/${encodeURIComponent(pin)}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, color }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `Room ${formatPinDisplay(pin)} not found.`);
    return data;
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
