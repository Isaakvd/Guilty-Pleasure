"""
SongPot local server (Python 3.13, zero external dependencies).
Serves the SongPot web app on http://127.0.0.1:8080 (Spotify PKCE compliant)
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
        print(f"[SongPot] {self.address_string()} - {format_str % args}")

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

        # Club Room state polling: GET /api/rooms/<CODE>?role=player&playerId=...
        if path.startswith("/api/rooms/"):
            parts = [p for p in path.split("/") if p]
            if len(parts) == 3:
                code = parts[2].upper()
                role = (qs.get("role") or ["host"])[0]
                player_id = (qs.get("playerId") or [""])[0]
                with ROOMS_LOCK:
                    cleanup_old_rooms()
                    room = ROOMS.get(code)
                    if not room:
                        self.send_json(404, {"error": "Room not found"})
                        return
                    if role == "player":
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
                    if not name:
                        self.send_json(400, {"error": "Player name is required"})
                        return
                    existing = next(
                        (p for p in room["players"] if p["name"].lower() == name.lower()),
                        None,
                    )
                    if existing:
                        player = existing
                    else:
                        pid = "p_" + "".join(random.choices(string.ascii_lowercase + string.digits, k=8))
                        player = {
                            "id": pid,
                            "name": name,
                            "color": color,
                            "joinedViaPhone": True,
                        }
                        room["players"].append(player)
                        room["scores"].setdefault(pid, 0)
                    self.send_json(200, {"player": player, "room": build_player_view(room, player["id"])})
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
                        "doubleDown": bool(body.get("doubleDown")),
                    }
                    self.send_json(200, {"ok": True, "room": build_player_view(room, voter_id)})
                    return

                if action == "sync":
                    # Host pushes authoritative game phase/round/players/scores/mode
                    for key in (
                        "phase", "gameVariant", "hitsterSource", "hitsterStyle", "hitsterAlsoGuessOwner",
                        "hitsterDeckLabel", "hitsterBonusGuessEnabled", "hitsterYearGrace",
                        "hitsterAnchorYear", "hitsterYearMin", "hitsterYearMax",
                        "mrWhiteStyle", "timerSeconds", "doubleDownEnabled",
                        "songsPerPlayer", "hideTitleUntilReveal", "players", "currentRound",
                        "scores", "doubleDownChips", "timelines", "roundStartedAt", "mrWhite"
                    ):
                        if key in body:
                            room[key] = body[key]
                    if body.get("clearVotes"):
                        room["votes"] = {}
                    if body.get("clearSubmissions"):
                        room["submissions"] = []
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
    mr_white_style = room.get("mrWhiteStyle", "song_pair")
    mr_white_data = room.get("mrWhite") or {}
    is_mr_white = game_variant == "mr_white" and mr_white_data.get("mrWhiteId") == player_id

    # Secret song card for Mr. White song_pair / blank_song modes
    secret_song = None
    show_impostor_badge = False
    if game_variant == "mr_white":
        if mr_white_style == "song_pair":
            secret_song = mr_white_data.get("impostorSong") if is_mr_white else mr_white_data.get("civilianSong")
            show_impostor_badge = False  # Don't spoil who has the twin song!
        elif mr_white_style == "blank_song":
            secret_song = None if is_mr_white else mr_white_data.get("civilianSong")
            show_impostor_badge = is_mr_white
        elif mr_white_style == "theme_bring":
            show_impostor_badge = is_mr_white

    current_round = room.get("currentRound")
    safe_round = None
    if current_round:
        revealed = bool(current_round.get("revealed"))
        blind = bool(room.get("hideTitleUntilReveal")) or (game_variant == "hitster" and room.get("hitsterSource") != "players")
        safe_round = {
            "roundNumber": current_round.get("roundNumber"),
            "totalRounds": current_round.get("totalRounds"),
            "subPhase": current_round.get("subPhase", "playing"),
            "listenIndex": current_round.get("listenIndex", 0),
            "slipDrawn": bool(current_round.get("slipDrawn", True)),
            "revealed": revealed,
            "isMySong": current_round.get("ownerId") == player_id,
            "ownerId": current_round.get("ownerId") if (revealed or current_round.get("showOwner")) else None,
            "ownerName": current_round.get("ownerName") if (revealed or current_round.get("showOwner")) else None,
            "releaseYear": current_round.get("releaseYear") if revealed else None,
            "title": current_round.get("title") if (revealed or not blind) else "Mystery track",
            "artist": current_round.get("artist") if (revealed or not blind) else "Listen closely",
            "artwork": current_round.get("artwork") if (revealed or not blind) else "",
            "accusedName": current_round.get("accusedName") if revealed else None,
            "mrWhiteName": current_round.get("mrWhiteName") if revealed else None,
            "caughtMrWhite": current_round.get("caughtMrWhite") if revealed else False,
            "mrWhiteTheme": mr_white_data.get("theme") if revealed else None,
            "civilianSong": mr_white_data.get("civilianSong") if revealed else None,
            "impostorSong": mr_white_data.get("impostorSong") if revealed else None,
            "speakingOrder": mr_white_data.get("speakingOrder", []),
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
        "timerSeconds": room.get("timerSeconds", 0),
        "doubleDownEnabled": bool(room.get("doubleDownEnabled", False)),
        "roundStartedAt": room.get("roundStartedAt"),
        "songsPerPlayer": room.get("songsPerPlayer", 2),
        "hideTitleUntilReveal": room.get("hideTitleUntilReveal", False),
        "players": room.get("players", []),
        "submissionCounts": counts,
        "mySlips": my_slips,
        "myTimeline": timelines.get(player_id) or [{"id": f"anchor_{int(room.get('hitsterAnchorYear', 2000) or 2000)}", "title": f"{int(room.get('hitsterAnchorYear', 2000) or 2000)} Anchor", "artist": "Starter card", "year": int(room.get("hitsterAnchorYear", 2000) or 2000), "isAnchor": True}],
        "myChips": chips.get(player_id, 2),
        "isMrWhite": show_impostor_badge,
        "secretSong": secret_song,
        "secretTheme": None if is_mr_white else mr_white_data.get("theme"),
        "currentRound": safe_round,
        "myVote": my_vote,
        "myVoteMeta": my_vote_meta,
        "voteCount": len(room.get("votes", {})),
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
        print("\nShutting down SongPot server.")
        server.server_close()


if __name__ == "__main__":
    main()
