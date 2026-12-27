"""
Guilty Tracker local server (Python 3.13, zero external dependencies).
Serves the Guilty Tracker web app on http://127.0.0.1:8080 (Spotify PKCE compliant)
and across the local Wi-Fi network so club members can join from their phones.

Features:
- Static file serving with no-cache headers for clean development
- Spotify OAuth callback redirect support (/callback -> /?code=...)
- /api/info -> local LAN URL for QR code room invites
- /api/search?q=... -> live song search proxy (iTunes Search API, no key needed)
- /api/oembed?url=... -> Spotify oEmbed metadata proxy for pasted Spotify links
- /api/rooms/* -> lightweight in-memory Multi-Phone Club Room sync
"""

from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import random
import re
import socket
import string
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

PORT = int(os.environ.get("SONGPOT_PORT", "8080"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))

ROOMS_LOCK = threading.Lock()
ROOMS = {}
ROOM_TTL_SECONDS = 60 * 60 * 6  # 6 hours


def get_lan_ip():
    """Find the machine's active LAN IPv4 address for phone QR invites."""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.settimeout(0.5)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        return ip
    except Exception:
        return "127.0.0.1"


def cleanup_old_rooms():
    now = time.time()
    stale = [
        code for code, room in ROOMS.items()
        if now - room.get("updatedAt", now) > ROOM_TTL_SECONDS
    ]
    for code in stale:
        del ROOMS[code]


def generate_room_code():
    chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    for _ in range(50):
        code = "".join(random.choice(chars) for _ in range(4))
        if code not in ROOMS:
            return code
    return "".join(random.choice(chars) for _ in range(6))


def find_matching_ban(room, player_id="", client_id="", name=""):
    clean_pid = str(player_id or "").strip()
    clean_cid = str(client_id or "").strip()
    clean_name = str(name or "").strip().lower()
    for entry in room.get("bannedPlayers") or []:
        if not isinstance(entry, dict):
            continue
        if clean_cid and entry.get("clientId") and entry.get("clientId") == clean_cid:
            return entry
        if clean_pid and entry.get("playerId") and entry.get("playerId") == clean_pid:
            return entry
        if clean_name and entry.get("name") and str(entry.get("name")).strip().lower() == clean_name:
            return entry
    return None


def fetch_json_url(url, timeout=6):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "SongPotClubApp/1.0 (+http://127.0.0.1:8080)",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


class SongPotHandler(SimpleHTTPRequestHandler):
    def log_message(self, format_str, *args):
        # Compact server logging
        print(f"[Guilty Tracker] {self.address_string()} - {format_str % args}")

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        super().end_headers()

    def send_json(self, status_code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json_body(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = 0
        if length <= 0 or length > 2_000_000:
            return {}
        raw = self.rfile.read(length).decode("utf-8", errors="replace")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            return {}

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        # Spotify OAuth callback: serve static callback.html cleanly while keeping query params
        if path in ("/callback", "/callback/"):
            target = "/callback.html"
            if parsed.query:
                target = f"/callback.html?{parsed.query}"
            self.send_response(302)
            self.send_header("Location", target)
            self.end_headers()
            return

        # Quiet stub for Vercel Web Analytics when running locally
        if path == "/_vercel/insights/script.js":
            body = b"// Vercel Web Analytics runs automatically when deployed on Vercel.\n"
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if path == "/api/info":
            lan_ip = get_lan_ip()
            self.send_json(200, {
                "ok": True,
                "port": PORT,
                "lanIp": lan_ip,
                "lanUrl": f"http://{lan_ip}:{PORT}",
                "loopbackUrl": f"http://127.0.0.1:{PORT}",
                "spotifyCallbackUri": f"http://127.0.0.1:{PORT}/callback.html",
            })
            return

        if path == "/api/search":
            query = (qs.get("q") or [""])[0].strip()
            if not query:
                self.send_json(200, {"tracks": []})
                return
            try:
                encoded = urllib.parse.urlencode({
                    "term": query,
                    "media": "music",
                    "entity": "song",
                    "limit": "7",
                })
                data = fetch_json_url(f"https://itunes.apple.com/search?{encoded}", timeout=6)
                tracks = []
                for item in data.get("results", []):
                    title = item.get("trackName") or ""
                    artist = item.get("artistName") or ""
                    if not title or not artist:
                        continue
                    art = item.get("artworkUrl100") or ""
                    if art:
                        art = art.replace("100x100bb", "300x300bb")
                    rel_date = str(item.get("releaseDate") or "")
                    rel_year = int(rel_date[:4]) if len(rel_date) >= 4 and rel_date[:4].isdigit() else None
                    tracks.append({
                        "title": title,
                        "artist": artist,
                        "album": item.get("collectionName") or "",
                        "artwork": art,
                        "releaseYear": rel_year,
                        "previewUrl": item.get("previewUrl") or "",
                        "durationMs": item.get("trackTimeMillis") or 0,
                        "source": "catalog",
                    })
                self.send_json(200, {"tracks": tracks})
            except Exception as exc:
                self.send_json(502, {"tracks": [], "error": str(exc)})
            return

        if path == "/api/youtube-oembed":
            target_url = (qs.get("url") or [""])[0].strip()
            if not (target_url.startswith("https://www.youtube.com/") or target_url.startswith("https://youtu.be/") or target_url.startswith("https://music.youtube.com/")):
                self.send_json(400, {"error": "Expected a YouTube URL"})
                return
            try:
                encoded = urllib.parse.urlencode({"url": target_url, "format": "json"})
                data = fetch_json_url(f"https://www.youtube.com/oembed?{encoded}", timeout=6)
                self.send_json(200, {
                    "ok": True,
                    "title": data.get("title") or "",
                    "author": data.get("author_name") or "",
                    "thumbnail": data.get("thumbnail_url") or "",
                })
            except Exception as exc:
                self.send_json(502, {"ok": False, "error": str(exc)})
            return

        if path == "/api/oembed":
            target_url = (qs.get("url") or [""])[0].strip()
            if not target_url.startswith("https://open.spotify.com/"):
                self.send_json(400, {"error": "Expected a https://open.spotify.com/ track URL"})
                return
            try:
                encoded = urllib.parse.urlencode({"url": target_url})
                data = fetch_json_url(f"https://open.spotify.com/oembed?{encoded}", timeout=6)
                self.send_json(200, {
                    "ok": True,
                    "title": data.get("title") or "",
                    "author": data.get("author_name") or "",
                    "thumbnail": data.get("thumbnail_url") or "",
                    "html": data.get("html") or "",
                })
            except Exception as exc:
                self.send_json(502, {"ok": False, "error": str(exc)})
            return

        if path == "/api/audio-proxy":
            target_url = (qs.get("url") or [""])[0].strip()
            allowed_prefixes = (
                "https://audio-ssl.itunes.apple.com/",
                "https://p.scdn.co/",
                "https://cdnt-preview.dzcdn.net/",
            )
            if not target_url.startswith(allowed_prefixes):
                self.send_json(400, {"error": "Unsupported audio preview host"})
                return
            try:
                req = urllib.request.Request(
                    target_url,
                    headers={"User-Agent": "SongPotClubApp/1.0"},
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    audio_bytes = resp.read()
                    content_type = resp.headers.get("Content-Type") or "audio/mp4"
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(audio_bytes)))
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write(audio_bytes)
            except Exception as exc:
                self.send_json(502, {"error": str(exc)})
            return

        if path == "/api/spotify-playlist":
            playlist_id = (qs.get("id") or [""])[0].strip()
            if not re.fullmatch(r"[A-Za-z0-9]{16,32}", playlist_id):
                self.send_json(400, {"ok": False, "error": "Invalid Spotify playlist ID"})
                return
            try:
                embed_url = f"https://open.spotify.com/embed/playlist/{playlist_id}"
                req = urllib.request.Request(
                    embed_url,
                    headers={
                        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                        "Accept": "text/html,application/xhtml+xml",
                    },
                )
                with urllib.request.urlopen(req, timeout=10) as resp:
                    html = resp.read().decode("utf-8", errors="replace")
                m = re.search(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
                if not m:
                    self.send_json(502, {"ok": False, "error": "Could not read public playlist tracks. Connect Spotify to import private or restricted playlists."})
                    return
                next_data = json.loads(m.group(1))
                entity = (
                    next_data.get("props", {})
                    .get("pageProps", {})
                    .get("state", {})
                    .get("data", {})
                    .get("entity", {})
                )
                name = entity.get("name") or entity.get("title") or "Spotify Playlist"
                owner_name = entity.get("subtitle") or ""
                track_list = entity.get("trackList") or []
                tracks = []
                seen = set()
                for item in track_list:
                    title = str(item.get("title") or "").strip()
                    artist = str(item.get("subtitle") or "").replace("\u00a0", " ").strip()
                    if not title or not artist:
                        continue
                    uri = str(item.get("uri") or "")
                    tid = uri.split(":")[-1] if uri.startswith("spotify:track:") else ""
                    dedupe_key = tid or f"{title.lower()}::{artist.lower()}"
                    if dedupe_key in seen:
                        continue
                    seen.add(dedupe_key)
                    preview_url = (item.get("audioPreview") or {}).get("url") or ""
                    tracks.append({
                        "title": title,
                        "artist": artist,
                        "album": "",
                        "artwork": "",
                        "releaseYear": None,
                        "spotifyId": tid,
                        "spotifyUri": uri or (f"spotify:track:{tid}" if tid else ""),
                        "spotifyUrl": f"https://open.spotify.com/track/{tid}" if tid else "",
                        "previewUrl": preview_url,
                        "durationMs": int(item.get("duration") or 0),
                        "source": "spotify-public-playlist",
                    })
                self.send_json(200, {
                    "ok": True,
                    "playlist": {
                        "id": playlist_id,
                        "name": name,
                        "ownerName": owner_name,
                        "url": f"https://open.spotify.com/playlist/{playlist_id}",
                        "trackCount": len(tracks),
                    },
                    "tracks": tracks,
                })
            except Exception as exc:
                self.send_json(502, {"ok": False, "error": str(exc)})
            return

        # Club Room state polling: GET /api/rooms/<CODE>?role=player&playerId=...
        if path.startswith("/api/rooms/"):
            parts = [p for p in path.split("/") if p]
            if len(parts) == 3:
                code = parts[2].upper()
                role = (qs.get("role") or ["host"])[0]
                player_id = (qs.get("playerId") or [""])[0]
                client_id = (qs.get("clientId") or [""])[0]
                with ROOMS_LOCK:
                    cleanup_old_rooms()
                    room = ROOMS.get(code)
                    if not room:
                        self.send_json(404, {"error": "Room not found"})
                        return
                    if role == "player":
                        if find_matching_ban(room, player_id=player_id, client_id=client_id):
                            self.send_json(403, {"kicked": True, "banned": True, "error": "You were banned from this game by the host."})
                            return
                        if player_id and player_id in (room.get("kickedIds") or []):
                            self.send_json(403, {"kicked": True, "banned": False, "error": "You were removed from this game by the host. You can rejoin with the Game PIN."})
                            return
                        # Redact secret song owners from other players before reveal
                        safe_room = build_player_view(room, player_id)
                        self.send_json(200, safe_room)
                    else:
                        self.send_json(200, room)
                return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        body = self.read_json_body()

        # Create or resume a Club Room
        if path == "/api/rooms":
            with ROOMS_LOCK:
                cleanup_old_rooms()
                requested = str(body.get("code", "")).strip().upper()
                if requested and requested in ROOMS:
                    ROOMS[requested]["updatedAt"] = time.time()
                    self.send_json(200, ROOMS[requested])
                    return
                code = requested if (requested and len(requested) <= 8) else generate_room_code()
                now = time.time()
                room = {
                    "code": code,
                    "createdAt": now,
                    "updatedAt": now,
                    "phase": body.get("phase", "lobby"),
                    "songsPerPlayer": int(body.get("songsPerPlayer", 2)),
                    "hideTitleUntilReveal": bool(body.get("hideTitleUntilReveal", False)),
                    "players": body.get("players", []),
                    "kickedIds": [],
                    "bannedPlayers": body.get("bannedPlayers", []),
                    "submissions": [],   # [{id, playerId, title, artist, ...}]
                    "currentRound": None,
                    "votes": {},         # {voterId: guessedPlayerId}
                    "scores": {},        # {playerId: int}
                    "version": 1,
                }
                ROOMS[code] = room
                self.send_json(201, room)
            return

        if path.startswith("/api/rooms/"):
            parts = [p for p in path.split("/") if p]
            if len(parts) < 4:
                self.send_json(404, {"error": "Unknown room endpoint"})
                return
            code = parts[2].upper()
            action = parts[3]

            with ROOMS_LOCK:
                cleanup_old_rooms()
                room = ROOMS.get(code)
                if not room:
                    self.send_json(404, {"error": "Room not found"})
                    return

                room["updatedAt"] = time.time()
                room["version"] = room.get("version", 1) + 1

                if action == "join":
                    name = str(body.get("name", "")).strip()[:28]
                    color = str(body.get("color", "#1ED760"))
                    client_id = str(body.get("clientId", "")).strip()[:64]
                    req_player_id = str(body.get("playerId", "")).strip()[:64]
                    if not name:
                        self.send_json(400, {"error": "Player name is required"})
                        return
                    if find_matching_ban(room, player_id=req_player_id, client_id=client_id, name=name):
                        self.send_json(403, {"banned": True, "error": "You are banned from this game by the host."})
                        return
                    existing = next(
                        (p for p in room["players"] if p["name"].lower() == name.lower()),
                        None,
                    )
                    if existing:
                        if client_id:
                            existing["clientId"] = client_id
                        player = existing
                    else:
                        pid = "p_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
                        player = {
                            "id": pid,
                            "name": name,
                            "color": color,
                            "clientId": client_id,
                            "joinedViaPhone": True,
                        }
                        room["players"].append(player)
                        room["scores"].setdefault(pid, 0)
                    safe_player = {k: v for k, v in player.items() if k != "clientId"}
                    self.send_json(200, {"player": safe_player, "room": build_player_view(room, player["id"])})
                    return

                if action == "submit":
                    player_id = str(body.get("playerId", ""))
                    slips = body.get("slips", [])
                    if not player_id or not isinstance(slips, list):
                        self.send_json(400, {"error": "Invalid submission"})
                        return
                    # Replace previous submissions for this player
                    room["submissions"] = [s for s in room["submissions"] if s.get("playerId") != player_id]
                    for slip in slips[:6]:
                        title = str(slip.get("title", "")).strip()[:120]
                        artist = str(slip.get("artist", "")).strip()[:120]
                        if not title or not artist:
                            continue
                        room["submissions"].append({
                            "id": slip.get("id") or ("s_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))),
                            "playerId": player_id,
                            "title": title,
                            "artist": artist,
                            "album": str(slip.get("album", ""))[:120],
                            "artwork": str(slip.get("artwork", ""))[:500],
                            "releaseYear": int(slip["releaseYear"]) if str(slip.get("releaseYear", "")).isdigit() else None,
                            "spotifyId": str(slip.get("spotifyId", ""))[:64],
                            "spotifyUri": str(slip.get("spotifyUri", ""))[:96],
                            "spotifyUrl": str(slip.get("spotifyUrl", ""))[:200],
                            "youtubeId": str(slip.get("youtubeId", ""))[:32],
                            "youtubeUrl": str(slip.get("youtubeUrl", ""))[:200],
                            "previewUrl": str(slip.get("previewUrl", ""))[:500],
                        })
                    self.send_json(200, {"ok": True, "room": build_player_view(room, player_id)})
                    return

                if action == "vote":
                    voter_id = str(body.get("voterId", ""))
                    guessed_id = str(body.get("guessedPlayerId", ""))
                    if not voter_id:
                        self.send_json(400, {"error": "Voter ID is required"})
                        return
                    room["votes"][voter_id] = {
                        "guessedPlayerId": guessed_id,
                        "yearGuess": body.get("yearGuess"),
                        "timelineSlot": body.get("timelineSlot"),
                        "artistGuess": str(body.get("artistGuess") or "")[:80],
                        "titleGuess": str(body.get("titleGuess") or "")[:80],
                        "guessA": str(body.get("guessA") or "")[:90],
                        "guessB": str(body.get("guessB") or "")[:90],
                        "entryId": str(body.get("entryId") or "")[:64],
                        "doubleDown": bool(body.get("doubleDown")),
                    }
                    self.send_json(200, {"ok": True, "room": build_player_view(room, voter_id)})
                    return

                if action == "action":
                    player_id = str(body.get("playerId", ""))
                    if not player_id:
                        self.send_json(400, {"error": "Player ID is required"})
                        return
                    queue = room.setdefault("actions", [])
                    queue.append({
                        "id": "act_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8)),
                        "playerId": player_id,
                        "action": str(body.get("action") or "")[:40],
                        "payload": body.get("payload") or {},
                    })
                    room["actions"] = queue[-100:]
                    self.send_json(200, {"ok": True, "room": build_player_view(room, player_id)})
                    return

                if action == "mrwhite_guess":
                    player_id = str(body.get("playerId", ""))
                    guess = str(body.get("guess", "")).strip()[:120]
                    if not player_id or not guess:
                        self.send_json(400, {"error": "Player ID and guess are required"})
                        return
                    room["mrWhiteGuessSubmission"] = {
                        "playerId": player_id,
                        "guess": guess,
                        "submittedAt": time.time(),
                    }
                    self.send_json(200, {"ok": True, "room": build_player_view(room, player_id)})
                    return

                if action == "kick":
                    player_id = str(body.get("playerId", ""))
                    if not player_id:
                        self.send_json(400, {"error": "Player ID is required"})
                        return
                    kicked = room.setdefault("kickedIds", [])
                    if player_id not in kicked:
                        kicked.append(player_id)
                    room["players"] = [p for p in room.get("players", []) if p.get("id") != player_id]
                    if room.get("coHostPlayerId") == player_id:
                        room["coHostPlayerId"] = None
                    room["submissions"] = [s for s in room.get("submissions", []) if s.get("playerId") != player_id]
                    room.get("votes", {}).pop(player_id, None)
                    room.get("scores", {}).pop(player_id, None)
                    self.send_json(200, {"ok": True, "room": room})
                    return

                if action == "ban":
                    player_id = str(body.get("playerId", "")).strip()[:64]
                    existing_p = next((p for p in room.get("players", []) if p.get("id") == player_id), None)
                    client_id = str(body.get("clientId") or (existing_p or {}).get("clientId") or "").strip()[:64]
                    name = str(body.get("name") or (existing_p or {}).get("name") or "").strip()[:28]
                    color = str(body.get("color") or (existing_p or {}).get("color") or "#1ED760")
                    ban_id = str(body.get("id") or ("ban_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))))[:64]
                    if not player_id and not client_id and not name:
                        self.send_json(400, {"error": "Player identifier is required"})
                        return
                    if player_id:
                        kicked = room.setdefault("kickedIds", [])
                        if player_id not in kicked:
                            kicked.append(player_id)
                        room["players"] = [p for p in room.get("players", []) if p.get("id") != player_id]
                        room["submissions"] = [s for s in room.get("submissions", []) if s.get("playerId") != player_id]
                        room.get("votes", {}).pop(player_id, None)
                        room.get("scores", {}).pop(player_id, None)
                    banned_list = room.setdefault("bannedPlayers", [])
                    match = find_matching_ban(room, player_id=player_id, client_id=client_id, name=name)
                    if match:
                        if player_id:
                            match["playerId"] = player_id
                        if client_id:
                            match["clientId"] = client_id
                        if name:
                            match["name"] = name
                        match["color"] = color
                        match["bannedAt"] = int(time.time() * 1000)
                    else:
                        banned_list.append({
                            "id": ban_id,
                            "playerId": player_id,
                            "clientId": client_id,
                            "name": name,
                            "color": color,
                            "bannedAt": int(time.time() * 1000),
                        })
                    self.send_json(200, {"ok": True, "room": room})
                    return

                if action == "unban":
                    ban_id = str(body.get("id", "")).strip()
                    player_id = str(body.get("playerId", "")).strip()
                    client_id = str(body.get("clientId", "")).strip()
                    name = str(body.get("name", "")).strip().lower()
                    kept = []
                    unbanned_pids = set()
                    for entry in room.get("bannedPlayers") or []:
                        if not isinstance(entry, dict):
                            continue
                        is_match = (
                            (ban_id and entry.get("id") == ban_id)
                            or (player_id and entry.get("playerId") == player_id)
                            or (client_id and entry.get("clientId") == client_id)
                            or (name and str(entry.get("name") or "").strip().lower() == name)
                        )
                        if is_match:
                            if entry.get("playerId"):
                                unbanned_pids.add(entry.get("playerId"))
                        else:
                            kept.append(entry)
                    room["bannedPlayers"] = kept
                    if player_id:
                        unbanned_pids.add(player_id)
                    if unbanned_pids:
                        room["kickedIds"] = [kid for kid in (room.get("kickedIds") or []) if kid not in unbanned_pids]
                    self.send_json(200, {"ok": True, "room": room})
                    return

                if action == "sync":
                    # Host pushes authoritative game phase/round/players/scores/mode
                    if "bannedPlayers" in body and isinstance(body["bannedPlayers"], list):
                        room["bannedPlayers"] = body["bannedPlayers"]
                    kicked_set = set(room.get("kickedIds") or [])
                    if "players" in body and isinstance(body["players"], list):
                        incoming_players = [
                            p for p in body["players"]
                            if p.get("id") not in kicked_set
                            and not find_matching_ban(room, player_id=p.get("id", ""), client_id=p.get("clientId", ""), name=p.get("name", ""))
                        ]
                        incoming_ids = {p.get("id") for p in incoming_players}
                        # Preserve any phone player who JUST joined via local HTTP before host polled them
                        for existing_p in room.get("players", []):
                            epid = existing_p.get("id")
                            if (
                                epid
                                and epid not in incoming_ids
                                and epid not in kicked_set
                                and existing_p.get("joinedViaPhone")
                                and not find_matching_ban(room, player_id=epid, client_id=existing_p.get("clientId", ""), name=existing_p.get("name", ""))
                            ):
                                incoming_players.append(existing_p)
                                incoming_ids.add(epid)
                        room["players"] = incoming_players
                    for key in (
                        "phase", "gameVariant", "hitsterSource", "hitsterStyle", "hitsterAlsoGuessOwner",
                        "hitsterDeckLabel", "hitsterBonusGuessEnabled", "hitsterYearGrace",
                        "hitsterAnchorYear", "hitsterYearMin", "hitsterYearMax",
                        "mrWhiteStyle", "mrWhiteAutoRoles", "mrWhiteUndercoverCount", "mrWhiteMrWhiteCount",
                        "mrWhiteLastChanceEnabled", "mrWhiteProtectFirstSpeaker", "mrWhiteTieRule",
                        "timerSeconds", "doubleDownEnabled",
                        "songsPerPlayer", "hideTitleUntilReveal", "currentRound",
                        "scores", "doubleDownChips", "timelines", "roundStartedAt", "mrWhite",
                        "showdown", "twist", "bingo", "coHostPlayerId"
                    ):
                        if key in body:
                            room[key] = body[key]
                    if body.get("clearVotes"):
                        room["votes"] = {}
                        room["mrWhiteGuessSubmission"] = None
                    if body.get("clearSubmissions"):
                        room["submissions"] = []
                    if body.get("clearActions"):
                        room["actions"] = []
                    self.send_json(200, room)
                    return

                self.send_json(404, {"error": f"Unknown action: {action}"})
                return

        self.send_json(404, {"error": "Endpoint not found"})


def build_player_view(room, player_id):
    """Return a sanitized room view for a phone player so secret owners & Mr. White stay hidden."""
    counts = {}
    my_slips = []
    for s in room.get("submissions", []):
        pid = s.get("playerId")
        counts[pid] = counts.get(pid, 0) + 1
        if pid == player_id:
            my_slips.append(s)

    game_variant = room.get("gameVariant", "guilty_pot")
    mr_white_style = room.get("mrWhiteStyle", "classic")
    mr_white_data = room.get("mrWhite") or {}
    roles_map = mr_white_data.get("roles") or {}
    my_role = roles_map.get(player_id)
    if not my_role and game_variant == "mr_white":
        my_role = "mr_white" if mr_white_data.get("mrWhiteId") == player_id else "civilian"

    is_mr_white_role = game_variant == "mr_white" and my_role == "mr_white"
    is_classic_mrw = game_variant == "mr_white" and mr_white_style != "theme_bring"
    eliminated_list = mr_white_data.get("eliminated") or []
    my_eliminated_entry = next((e for e in eliminated_list if e.get("playerId") == player_id), None)
    my_mrw_eliminated = my_eliminated_entry is not None
    match_over = bool(mr_white_data.get("matchOver"))

    # Secret song card for Mr. White classic 3-group mode (Civilians & Undercovers never see a role badge!)
    secret_song = None
    show_impostor_badge = False
    if game_variant == "mr_white":
        if is_classic_mrw:
            if my_role == "mr_white":
                secret_song = None
                show_impostor_badge = True
            elif my_role == "undercover":
                secret_song = mr_white_data.get("undercoverSong") or mr_white_data.get("impostorSong")
                show_impostor_badge = False
            else:
                secret_song = mr_white_data.get("civilianSong")
                show_impostor_badge = False
        elif mr_white_style == "theme_bring":
            show_impostor_badge = is_mr_white_role

    alive_ids = mr_white_data.get("aliveIds") or [p.get("id") for p in room.get("players", [])]
    alive_set = set(alive_ids)
    remaining_undercovers = sum(1 for pid in alive_ids if roles_map.get(pid) == "undercover")
    remaining_mr_whites = sum(1 for pid in alive_ids if roles_map.get(pid) == "mr_white")
    players_by_id = {p.get("id"): p for p in room.get("players", [])}

    current_round = room.get("currentRound")
    safe_round = None
    if current_round:
        revealed = bool(current_round.get("revealed"))
        reveal_stage = current_round.get("revealStage", "standings")
        reveal_visible = revealed and not (current_round.get("subPhase", "playing") == "reveal" and reveal_stage == "suspense")
        blind = bool(room.get("hideTitleUntilReveal")) or (game_variant == "hitster" and room.get("hitsterSource") != "players")
        last_elim_id = mr_white_data.get("lastEliminatedId")
        pending_guess_id = mr_white_data.get("pendingMrWhiteGuessId")
        show_songs = revealed and (match_over or not is_classic_mrw)
        safe_round = {
            "roundNumber": current_round.get("roundNumber"),
            "totalRounds": current_round.get("totalRounds"),
            "subPhase": current_round.get("subPhase", "playing"),
            "revealStage": reveal_stage,
            "listenIndex": current_round.get("listenIndex", 0),
            "slipDrawn": bool(current_round.get("slipDrawn", True)),
            "revealed": revealed,
            "isMySong": bool(reveal_visible and current_round.get("ownerId") == player_id),
            "ownerId": current_round.get("ownerId") if (revealed or current_round.get("showOwner")) else None,
            "ownerName": current_round.get("ownerName") if (revealed or current_round.get("showOwner")) else None,
            "releaseYear": current_round.get("releaseYear") if revealed else None,
            "title": current_round.get("title") if (revealed or not blind) else "Mystery track",
            "artist": current_round.get("artist") if (revealed or not blind) else "Listen closely",
            "artwork": current_round.get("artwork") if (revealed or not blind) else "",
            "accusedName": current_round.get("accusedName") if revealed else None,
            "mrWhiteName": current_round.get("mrWhiteName") if revealed else None,
            "caughtMrWhite": current_round.get("caughtMrWhite") if revealed else False,
            "mrWhiteTheme": mr_white_data.get("theme") if show_songs else None,
            "civilianSong": mr_white_data.get("civilianSong") if show_songs else None,
            "undercoverSong": (mr_white_data.get("undercoverSong") or mr_white_data.get("impostorSong")) if show_songs else None,
            "impostorSong": (mr_white_data.get("undercoverSong") or mr_white_data.get("impostorSong")) if show_songs else None,
            "speakingOrder": mr_white_data.get("speakingOrder", []),
            # Classic 3-group Mr. White public state
            "clueRound": mr_white_data.get("clueRound", 1),
            "aliveIds": list(alive_ids),
            "eliminated": eliminated_list,
            "tieCandidates": mr_white_data.get("tieCandidates", []),
            "revoteCount": mr_white_data.get("revoteCount", 0),
            "lastVoteTally": mr_white_data.get("lastVoteTally", {}),
            "lastEliminatedId": last_elim_id,
            "lastEliminatedName": players_by_id.get(last_elim_id, {}).get("name") if last_elim_id else None,
            "lastEliminatedRole": mr_white_data.get("lastEliminatedRole") if last_elim_id else None,
            "lastEliminatedSkipped": bool(mr_white_data.get("lastEliminatedSkipped")),
            "pendingMrWhiteGuessId": pending_guess_id,
            "pendingMrWhiteGuessName": players_by_id.get(pending_guess_id, {}).get("name") if pending_guess_id else None,
            "mrWhiteGuessText": mr_white_data.get("mrWhiteGuessText", ""),
            "mrWhiteGuessAutoMatch": mr_white_data.get("mrWhiteGuessAutoMatch"),
            "remainingUndercovers": remaining_undercovers,
            "remainingMrWhites": remaining_mr_whites,
            "matchOver": match_over,
            "winnerTeam": mr_white_data.get("winnerTeam") if match_over else None,
            "winnerReason": mr_white_data.get("winnerReason") if match_over else "",
            "winnerIds": mr_white_data.get("winnerIds", []) if match_over else [],
            "allRoles": roles_map if match_over else None,
        }

    raw_vote = room.get("votes", {}).get(player_id)
    if isinstance(raw_vote, dict):
        my_vote = raw_vote.get("guessedPlayerId") or ("hitster_locked" if (raw_vote.get("timelineSlot") is not None or raw_vote.get("yearGuess") is not None) else None)
        my_vote_meta = raw_vote
    else:
        my_vote = raw_vote
        my_vote_meta = {"guessedPlayerId": raw_vote} if raw_vote else {}

    timelines = room.get("timelines") or {}
    chips = room.get("doubleDownChips") or {}
    showdown_raw = room.get("showdown") or {}
    twist_raw = room.get("twist") or {}
    bingo_raw = room.get("bingo") or {}
    bingo_cards = bingo_raw.get("cards") or {}
    bingo_marks = bingo_raw.get("marks") or {}

    return {
        "code": room.get("code"),
        "phase": room.get("phase"),
        "gameVariant": game_variant,
        "hitsterSource": room.get("hitsterSource", "random"),
        "hitsterStyle": room.get("hitsterStyle", "timeline"),
        "hitsterAlsoGuessOwner": bool(room.get("hitsterAlsoGuessOwner", False)),
        "hitsterDeckLabel": room.get("hitsterDeckLabel", "All Hits"),
        "hitsterBonusGuessEnabled": bool(room.get("hitsterBonusGuessEnabled", True)),
        "hitsterYearGrace": int(room.get("hitsterYearGrace", 0) or 0),
        "hitsterAnchorYear": int(room.get("hitsterAnchorYear", 2000) or 2000),
        "hitsterYearMin": int(room.get("hitsterYearMin", 1960) or 1960),
        "hitsterYearMax": int(room.get("hitsterYearMax", 2026) or 2026),
        "mrWhiteStyle": mr_white_style,
        "mrWhiteLastChanceEnabled": bool(room.get("mrWhiteLastChanceEnabled", True)),
        "timerSeconds": room.get("timerSeconds", 0),
        "doubleDownEnabled": bool(room.get("doubleDownEnabled", False)),
        "roundStartedAt": room.get("roundStartedAt"),
        "songsPerPlayer": room.get("songsPerPlayer", 2),
        "hideTitleUntilReveal": room.get("hideTitleUntilReveal", False),
        "players": [{k: v for k, v in p.items() if k != "clientId"} for p in room.get("players", [])],
        "coHostPlayerId": room.get("coHostPlayerId"),
        "isCoHost": bool(player_id and room.get("coHostPlayerId") == player_id),
        "submissionCounts": counts,
        "mySlips": my_slips,
        "myTimeline": timelines.get(player_id) or [{"id": f"anchor_{int(room.get('hitsterAnchorYear', 2000) or 2000)}", "title": f"{int(room.get('hitsterAnchorYear', 2000) or 2000)} Anchor", "artist": "Starter card", "year": int(room.get("hitsterAnchorYear", 2000) or 2000), "isAnchor": True}],
        "myChips": chips.get(player_id, 2),
        "isMrWhite": show_impostor_badge,
        "myMrWhiteEliminated": my_mrw_eliminated,
        "myMrWhiteRole": my_role if (my_mrw_eliminated or match_over or is_mr_white_role) else None,
        "secretSong": secret_song,
        "secretTheme": None if is_mr_white_role else mr_white_data.get("theme"),
        "showdown": showdown_raw if game_variant == "prompt_showdown" else None,
        "twist": twist_raw if game_variant == "audio_twist" else None,
        "bingo": {
            "gridSize": bingo_raw.get("gridSize", 4),
            "cardType": bingo_raw.get("cardType", "songs"),
            "winPattern": bingo_raw.get("winPattern", "line"),
            "blindMode": bool(bingo_raw.get("blindMode", True)),
            "callIndex": bingo_raw.get("callIndex", 0),
            "totalCalls": bingo_raw.get("totalCalls", 0),
            "currentRevealed": bool(bingo_raw.get("currentRevealed", False)),
            "currentCall": bingo_raw.get("currentCall"),
            "winners": bingo_raw.get("winners", []),
            "myCard": bingo_cards.get(player_id) or [],
            "myMarks": bingo_marks.get(player_id) or [],
            "myLastFalseSquares": (bingo_raw.get("lastFalseSquares") or {}).get(player_id) or [],
            "myHasPattern": bool((bingo_raw.get("hasPattern") or {}).get(player_id, False)),
            "poolLabel": bingo_raw.get("poolLabel", ""),
        } if game_variant == "music_bingo" else None,
        "currentRound": safe_round,
        "myVote": my_vote,
        "myVoteMeta": my_vote_meta,
        "voteCount": len([vid for vid in room.get("votes", {}).keys() if (not is_classic_mrw or vid in alive_set)]),
        "scores": room.get("scores", {}),
        "version": room.get("version", 1),
    }


def main():
    handler = partial(SongPotHandler, directory=BASE_DIR)
    server = ThreadingHTTPServer(("0.0.0.0", PORT), handler)
    lan_ip = get_lan_ip()
    print("============================================================")
    print(f" Guilty Tracker Server running!")
    print(f" Host (Spotify OAuth): http://127.0.0.1:{PORT}")
    print(f" Club Wi-Fi (Phones):  http://{lan_ip}:{PORT}")
    print(f" Spotify Redirect URI: http://127.0.0.1:{PORT}/callback.html")
    print("============================================================")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Guilty Tracker server.")
        server.server_close()


if __name__ == "__main__":
    main()
