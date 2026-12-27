import { DurableObject } from "cloudflare:workers";

/**
 * Guilty Tracker — Dedicated WebSocket Room Server (Cloudflare Workers + Durable Objects)
 *
 * Each 6-digit Game PIN maps to its own isolated Durable Object instance.
 * Uses Cloudflare's WebSocket Hibernation API so idle rooms cost zero compute duration
 * on the Workers Free plan.
 */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function normalizePin(raw) {
  return String(raw || "")
    .replace(/[^0-9A-Za-z]/g, "")
    .toUpperCase()
    .slice(0, 8);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // Health check endpoint
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response(
        JSON.stringify({
          ok: true,
          service: "guilty-tracker-ws",
          transport: "websocket",
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...CORS_HEADERS,
          },
        }
      );
    }

    // Room WebSocket endpoint: /room/<PIN>?role=host|player
    const match = url.pathname.match(/^\/room\/([0-9A-Za-z]{4,8})\/?$/);
    if (match) {
      const pin = normalizePin(match[1]);
      if (!pin) {
        return new Response("Invalid room PIN", { status: 400, headers: CORS_HEADERS });
      }
      const id = env.GAME_ROOM.idFromName(pin);
      const stub = env.GAME_ROOM.get(id);
      return stub.fetch(request);
    }

    return new Response("Not found", { status: 404, headers: CORS_HEADERS });
  },
};

export class GameRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async fetch(request) {
    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket upgrade", { status: 426 });
    }

    const url = new URL(request.url);
    const role = url.searchParams.get("role") === "host" ? "host" : "player";
    const match = url.pathname.match(/^\/room\/([0-9A-Za-z]{4,8})\/?$/);
    const pin = normalizePin(match ? match[1] : "");

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (role === "host") {
      const secret = String(url.searchParams.get("secret") || "").slice(0, 64);
      const existingHosts = this.ctx.getWebSockets("host");

      for (const existing of existingHosts) {
        let meta = {};
        try {
          meta = existing.deserializeAttachment() || {};
        } catch {}

        // If another host with a different secret already owns this PIN, reject so caller picks a new PIN
        if (meta.secret && secret && meta.secret !== secret) {
          this.ctx.acceptWebSocket(server, ["rejected"]);
          server.serializeAttachment({ role: "rejected" });
          try {
            server.send(JSON.stringify({ type: "error", code: "pin_in_use", message: "Room PIN already in use." }));
          } catch {}
          server.close(4009, "PIN already in use");
          return new Response(null, { status: 101, webSocket: client });
        }

        // Same host reconnecting after refresh or network blip: replace old socket cleanly
        try {
          existing.close(1000, "Host reconnected");
        } catch {}
      }

      this.ctx.acceptWebSocket(server, ["host"]);
      server.serializeAttachment({ role: "host", pin, secret });

      try {
        server.send(JSON.stringify({ type: "host_ready", pin }));
      } catch {}

      return new Response(null, { status: 101, webSocket: client });
    }

    // Player connection
    const hosts = this.ctx.getWebSockets("host");
    if (!hosts.length) {
      this.ctx.acceptWebSocket(server, ["rejected"]);
      server.serializeAttachment({ role: "rejected" });
      try {
        server.send(
          JSON.stringify({
            type: "error",
            code: "room_not_found",
            message: `Room PIN ${pin} was not found. Double-check the PIN on the host screen.`,
          })
        );
      } catch {}
      server.close(4004, "Room not found");
      return new Response(null, { status: 101, webSocket: client });
    }

    const connId = `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
    this.ctx.acceptWebSocket(server, ["player", connId]);
    server.serializeAttachment({ role: "player", pin, connId });

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    let meta = {};
    try {
      meta = ws.deserializeAttachment() || {};
    } catch {}

    if (meta.role === "rejected") return;

    let msg;
    try {
      const text = typeof message === "string" ? message : new TextDecoder().decode(message);
      msg = JSON.parse(text);
    } catch {
      return;
    }

    if (!msg || typeof msg !== "object") return;

    // Handle keepalive pings directly at the edge
    if (msg.type === "ping") {
      try {
        ws.send(JSON.stringify({ type: "pong" }));
      } catch {}
      return;
    }

    if (meta.role === "host") {
      if (msg.type === "to_player" && msg.connId && msg.payload) {
        const targets = this.ctx.getWebSockets(String(msg.connId));
        const encoded = JSON.stringify(msg.payload);
        for (const target of targets) {
          try {
            target.send(encoded);
          } catch {}
        }
        return;
      }

      if (msg.type === "kick_conn" && msg.connId) {
        const targets = this.ctx.getWebSockets(String(msg.connId));
        const encoded = msg.payload ? JSON.stringify(msg.payload) : "";
        for (const target of targets) {
          if (encoded) {
            try {
              target.send(encoded);
            } catch {}
          }
          try {
            target.close(1000, "Removed by host");
          } catch {}
        }
        return;
      }

      return;
    }

    if (meta.role === "player" && meta.connId) {
      const hosts = this.ctx.getWebSockets("host");
      const hostWs = hosts[0];
      if (!hostWs) {
        try {
          ws.send(
            JSON.stringify({
              type: "error",
              code: "host_offline",
              message: "The host disconnected. Waiting for the host to reconnect...",
            })
          );
        } catch {}
        return;
      }

      try {
        hostWs.send(
          JSON.stringify({
            type: "from_player",
            connId: meta.connId,
            payload: msg,
          })
        );
      } catch {}
    }
  }

  async webSocketClose(ws) {
    this._notifyIfPlayerLeft(ws);
  }

  async webSocketError(ws) {
    this._notifyIfPlayerLeft(ws);
  }

  _notifyIfPlayerLeft(ws) {
    let meta = {};
    try {
      meta = ws.deserializeAttachment() || {};
    } catch {}
    if (meta.role !== "player" || !meta.connId) return;

    const hosts = this.ctx.getWebSockets("host");
    const hostWs = hosts[0];
    if (!hostWs) return;
    try {
      hostWs.send(
        JSON.stringify({
          type: "player_disconnected",
          connId: meta.connId,
        })
      );
    } catch {}
  }
}
