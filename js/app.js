import {
  PLAYER_COLORS,
  addPlayer,
  addSlipToPot,
  advanceToNextRound,
  beginRoundLoop,
  buildDemoClubState,
  castVote,
  clearSavedGameState,
  computeClubAwards,
  createInitialState,
  drawCurrentSlip,
  finalizeAndShufflePot,
  getCurrentDrawer,
  getCurrentSlip,
  getInitials,
  getPlayerById,
  getSlipsByPlayer,
  getSortedLeaderboard,
  loadSavedGameState,
  removePlayer,
  removeSlipFromPot,
  resetForRematch,
  revealCurrentRound,
  saveGameState,
  startCollectionPhase,
} from "./game-state.js";
import {
  beginSpotifyLogin,
  buildSpotifyAppDeepLink,
  buildSpotifyEmbedUrl,
  buildSpotifyOpenUrl,
  clearSpotifySession,
  createSpotifyPlaylistFromSlips,
  getLoopbackUrl,
  getRedirectUri,
  getSavedClientId,
  getSpotifyDevices,
  getSpotifyProfile,
  getValidAccessToken,
  handleSpotifyCallbackIfPresent,
  isUsingLocalhostInsteadOfLoopback,
  pauseOnSpotifyDevice,
  playOnSpotifyDevice,
  searchTracksUnified,
} from "./spotify.js";
import {
  createClubRoom,
  fetchHostRoom,
  fetchPlayerRoomView,
  fetchServerInfo,
  joinClubRoomAsPlayer,
  submitPlayerSlips,
  submitPlayerVote,
  syncHostRoom,
} from "./room-sync.js";
import { renderQRSvg } from "./qr.js";
import {
  isMuted,
  playPaperDraw,
  playRevealChord,
  playSlipDrop,
  playVoteLock,
  setMuted,
} from "./audio-fx.js";

/* ==========================================================================
   Runtime State
   ========================================================================== */

let state = loadSavedGameState() || createInitialState();

const runtime = {
  serverInfo: null,
  spotifyConnected: false,
  spotifyProfile: null,
  spotifyDevices: [],
  selectedDeviceId: "",
  spotifyPlaying: false,
  searchResults: [],
  searchLoading: false,
  searchQuery: "",
  manualEntryOpen: false,
  playlistBusy: false,
  // Host room polling
  hostPollTimer: null,
  // Phone player mode (?join=XXXX)
  isPhoneClient: false,
  phoneRoomCode: "",
  phonePlayerId: sessionStorage.getItem("songpot_phone_pid") || "",
  phonePlayerName: sessionStorage.getItem("songpot_phone_name") || "",
  phoneRoomView: null,
  phoneDraftSlips: [],
  phonePollTimer: null,
};

const dom = {
  main: document.getElementById("app-main"),
  phaseNav: document.getElementById("phase-nav"),
  btnBrandHome: document.getElementById("btn-brand-home"),
  btnOpenSpotify: document.getElementById("btn-open-spotify"),
  spotifyTriggerLabel: document.getElementById("spotify-trigger-label"),
  btnToggleMute: document.getElementById("btn-toggle-mute"),
  iconSoundOn: document.getElementById("icon-sound-on"),
  iconSoundOff: document.getElementById("icon-sound-off"),
  btnResetGame: document.getElementById("btn-reset-game"),
  spotifyModal: document.getElementById("spotify-modal"),
  spotifyModalBody: document.getElementById("spotify-modal-body"),
  btnCloseSpotify: document.getElementById("btn-close-spotify"),
  scoreboardModal: document.getElementById("scoreboard-modal"),
  scoreboardModalBody: document.getElementById("scoreboard-modal-body"),
  btnCloseScoreboard: document.getElementById("btn-close-scoreboard"),
  toastRegion: document.getElementById("toast-region"),
};

/* ==========================================================================
   Utilities
   ========================================================================== */

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function showToast(message, variant = "default") {
  const el = document.createElement("div");
  el.className = `toast${variant === "error" ? " is-error" : variant === "success" ? " is-success" : ""}`;
  el.textContent = message;
  dom.toastRegion.appendChild(el);
  window.setTimeout(() => {
    el.remove();
  }, 3600);
}

function persistAndRender() {
  saveGameState(state);
  render();
  if (state.mode === "room" && state.roomCode) {
    pushHostStateToRoom().catch(() => {});
  }
}

function updateMuteUi() {
  const m = isMuted();
  dom.iconSoundOn.classList.toggle("hidden", m);
  dom.iconSoundOff.classList.toggle("hidden", !m);
}

function updateSpotifyButtonUi() {
  dom.btnOpenSpotify.classList.toggle("is-connected", runtime.spotifyConnected);
  if (runtime.spotifyConnected && runtime.spotifyProfile) {
    dom.spotifyTriggerLabel.textContent = runtime.spotifyProfile.display_name || "Spotify";
  } else {
    dom.spotifyTriggerLabel.textContent = window.innerWidth <= 600 ? "Spotify" : "Connect Spotify";
  }
}

function updateTopbarNav() {
  const phaseOrder = ["lobby", "collect", "round", "finished"];
  const mappedPhase = state.phase === "pot_ready" ? "collect" : state.phase;
  const activeIdx = phaseOrder.indexOf(mappedPhase);

  dom.phaseNav.classList.toggle("hidden", runtime.isPhoneClient);
  dom.btnResetGame.classList.toggle("hidden", runtime.isPhoneClient || state.phase === "lobby");

  dom.phaseNav.querySelectorAll(".phase-item").forEach((item) => {
    const idx = phaseOrder.indexOf(item.dataset.phase);
    item.classList.toggle("is-active", idx === activeIdx);
    item.classList.toggle("is-done", idx < activeIdx);
  });
}

/* ==========================================================================
   Initialization
   ========================================================================== */

async function init() {
  updateMuteUi();

  // Check if opened as a club phone client (?join=CODE)
  const params = new URLSearchParams(window.location.search);
  const joinCode = (params.get("join") || "").trim().toUpperCase();
  if (joinCode) {
    runtime.isPhoneClient = true;
    runtime.phoneRoomCode = joinCode;
    dom.btnOpenSpotify.classList.add("hidden");
    render();
    if (runtime.phonePlayerId) {
      startPhonePolling();
    }
    return;
  }

  // Fetch local server info (LAN IP + callback URI)
  runtime.serverInfo = await fetchServerInfo();

  // Handle Spotify PKCE OAuth callback if returning from accounts.spotify.com
  const cb = await handleSpotifyCallbackIfPresent();
  if (cb.handled) {
    if (cb.ok) {
      showToast("Connected to Spotify.", "success");
    } else {
      showToast(cb.error || "Spotify sign-in failed.", "error");
    }
  }

  // Restore active Spotify session if present
  await refreshSpotifyConnection();

  // Resume host room polling if returning to an active room
  if (state.mode === "room" && state.roomCode) {
    startHostPolling();
  }

  render();
}

async function refreshSpotifyConnection() {
  const token = await getValidAccessToken();
  if (!token) {
    runtime.spotifyConnected = false;
    runtime.spotifyProfile = null;
    runtime.spotifyDevices = [];
    updateSpotifyButtonUi();
    return;
  }
  try {
    const profile = await getSpotifyProfile();
    runtime.spotifyConnected = true;
    runtime.spotifyProfile = profile;
    await refreshSpotifyDevices();
  } catch {
    runtime.spotifyConnected = false;
    runtime.spotifyProfile = null;
  }
  updateSpotifyButtonUi();
}

async function refreshSpotifyDevices() {
  if (!runtime.spotifyConnected) return;
  try {
    const devices = await getSpotifyDevices();
    runtime.spotifyDevices = devices;
    if (!runtime.selectedDeviceId || !devices.some((d) => d.id === runtime.selectedDeviceId)) {
      const active = devices.find((d) => d.is_active) || devices[0];
      runtime.selectedDeviceId = active ? active.id : "";
    }
  } catch {
    runtime.spotifyDevices = [];
  }
}

/* ==========================================================================
   Topbar & Modal Global Listeners
   ========================================================================== */

dom.btnBrandHome.addEventListener("click", () => {
  if (runtime.isPhoneClient) return;
  if (state.phase === "lobby") return;
  if (window.confirm("Return to club setup? Current round progress will be cleared.")) {
    stopHostPolling();
    resetForRematch(state);
    persistAndRender();
  }
});

dom.btnResetGame.addEventListener("click", () => {
  if (window.confirm("Start a brand new club night?")) {
    stopHostPolling();
    clearSavedGameState();
    state = createInitialState();
    render();
    showToast("Ready for a fresh club night.");
  }
});

dom.btnToggleMute.addEventListener("click", () => {
  setMuted(!isMuted());
  updateMuteUi();
});

dom.btnOpenSpotify.addEventListener("click", openSpotifyModal);
dom.btnCloseSpotify.addEventListener("click", closeSpotifyModal);
dom.spotifyModal.addEventListener("click", (e) => {
  if (e.target === dom.spotifyModal) closeSpotifyModal();
});

dom.btnCloseScoreboard.addEventListener("click", closeScoreboardModal);
dom.scoreboardModal.addEventListener("click", (e) => {
  if (e.target === dom.scoreboardModal) closeScoreboardModal();
});

window.addEventListener("resize", updateSpotifyButtonUi);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeSpotifyModal();
    closeScoreboardModal();
  }
});

/* ==========================================================================
   Spotify Modal
   ========================================================================== */

function openSpotifyModal() {
  renderSpotifyModalBody();
  dom.spotifyModal.classList.remove("hidden");
}

function closeSpotifyModal() {
  dom.spotifyModal.classList.add("hidden");
}

function renderSpotifyModalBody() {
  const savedId = getSavedClientId();
  const redirectUri = runtime.serverInfo?.spotifyCallbackUri || getRedirectUri();
  const onLocalhost = isUsingLocalhostInsteadOfLoopback();

  if (runtime.spotifyConnected && runtime.spotifyProfile) {
    const devicesHtml = runtime.spotifyDevices.length
      ? `<select class="select-input" id="modal-device-select">
          ${runtime.spotifyDevices
            .map(
              (d) =>
                `<option value="${esc(d.id)}" ${d.id === runtime.selectedDeviceId ? "selected" : ""}>${esc(d.name)} (${esc(d.type)})${d.is_active ? " [Active]" : ""}</option>`
            )
            .join("")}
        </select>`
      : `<p class="small-note">No active Spotify app detected yet. Open Spotify on your laptop, phone, or club speaker, then refresh devices.</p>`;

    dom.spotifyModalBody.innerHTML = `
      <div class="notice-banner is-success">
        Signed in as <strong>${esc(runtime.spotifyProfile.display_name || runtime.spotifyProfile.id)}</strong> (${esc(runtime.spotifyProfile.product || "Spotify")}).
      </div>
      <div class="section-block">
        <h3>Playback speaker (Spotify Connect)</h3>
        <p class="small-note">Plays full songs directly on your selected Spotify device when a slip is drawn.</p>
        <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 10px;">
          ${devicesHtml}
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn-secondary" id="btn-refresh-devices">Refresh devices</button>
            <button type="button" class="btn-danger-link" id="btn-disconnect-spotify">Disconnect Spotify</button>
          </div>
        </div>
      </div>
      ${
        state.slips.length > 0
          ? `<div class="section-block">
              <h3>Export current pot as Spotify playlist</h3>
              <p class="small-note">Creates a shuffled playlist in your Spotify library from all ${state.slips.length} song slips.</p>
              <div style="margin-top: 12px;">
                <button type="button" class="btn-primary" id="btn-modal-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                  ${runtime.playlistBusy ? "Creating playlist..." : "Create shuffled Spotify playlist"}
                </button>
              </div>
            </div>`
          : ""
      }
    `;

    dom.spotifyModalBody.querySelector("#modal-device-select")?.addEventListener("change", (e) => {
      runtime.selectedDeviceId = e.target.value;
      render();
    });

    dom.spotifyModalBody.querySelector("#btn-refresh-devices")?.addEventListener("click", async () => {
      await refreshSpotifyDevices();
      renderSpotifyModalBody();
      render();
      showToast(
        runtime.spotifyDevices.length
          ? `Found ${runtime.spotifyDevices.length} Spotify device(s).`
          : "No active Spotify devices found. Open the Spotify app first."
      );
    });

    dom.spotifyModalBody.querySelector("#btn-disconnect-spotify")?.addEventListener("click", () => {
      clearSpotifySession();
      runtime.spotifyConnected = false;
      runtime.spotifyProfile = null;
      runtime.spotifyDevices = [];
      updateSpotifyButtonUi();
      renderSpotifyModalBody();
      render();
      showToast("Disconnected from Spotify.");
    });

    dom.spotifyModalBody.querySelector("#btn-modal-export-playlist")?.addEventListener("click", handleCreatePlaylist);
    return;
  }

  dom.spotifyModalBody.innerHTML = `
    ${
      onLocalhost
        ? `<div class="notice-banner">
            Spotify requires <strong>127.0.0.1</strong> instead of <strong>localhost</strong> for local sign-in.
            <div style="margin-top: 8px;">
              <a href="${esc(getLoopbackUrl())}" class="btn-secondary">Switch to 127.0.0.1 now</a>
            </div>
          </div>`
        : ""
    }
    <p>Connect your Spotify account for live Spotify track search, one-tap playback on your club speaker, and automatic shuffled Spotify playlist export.</p>
    <p class="small-note">No Spotify app yet? SongPot still works right away with Hitster-style QR codes, pasted Spotify links, embedded players, and song search.</p>

    <div class="section-block">
      <h3>Quick one-time setup</h3>
      <ol class="small-note" style="padding-left: 20px; margin: 8px 0 14px; display: flex; flex-direction: column; gap: 6px;">
        <li>Open the <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">Spotify Developer Dashboard</a> and click <strong>Create app</strong>.</li>
        <li>Paste this exact Redirect URI into your app settings (select Web API):</li>
      </ol>
      <div class="code-copy-box">
        <span id="redirect-uri-text">${esc(redirectUri)}</span>
        <button type="button" class="btn-secondary" id="btn-copy-redirect" style="min-height: 34px; padding: 0 12px;">Copy</button>
      </div>

      <form id="spotify-login-form" style="margin-top: 16px; display: flex; flex-direction: column; gap: 12px;">
        <div class="field">
          <label for="spotify-client-id">Spotify Client ID</label>
          <input type="text" id="spotify-client-id" class="text-input" placeholder="Paste your 32-character Client ID" value="${esc(savedId)}" autocomplete="off" required />
        </div>
        <button type="submit" class="btn-primary btn-block">Sign in with Spotify</button>
      </form>
    </div>
  `;

  dom.spotifyModalBody.querySelector("#btn-copy-redirect")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      showToast("Redirect URI copied.", "success");
    } catch {
      showToast("Select and copy the URI manually.", "error");
    }
  });

  dom.spotifyModalBody.querySelector("#spotify-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = dom.spotifyModalBody.querySelector("#spotify-client-id").value.trim();
    try {
      await beginSpotifyLogin(id);
    } catch (err) {
      showToast(err.message || "Could not start Spotify login.", "error");
    }
  });
}

async function handleCreatePlaylist() {
  if (!runtime.spotifyConnected) {
    openSpotifyModal();
    return;
  }
  if (runtime.playlistBusy) return;

  const slipsInOrder = state.potOrder.length
    ? state.potOrder.map((id) => state.slips.find((s) => s.id === id)).filter(Boolean)
    : state.slips;

  if (slipsInOrder.length === 0) {
    showToast("Add songs to the pot first.", "error");
    return;
  }

  runtime.playlistBusy = true;
  render();
  if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();

  try {
    const dateLabel = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const res = await createSpotifyPlaylistFromSlips(slipsInOrder, {
      name: `SongPot Club Night (${dateLabel})`,
      description: `Shuffled tracks from SongPot with ${state.players.map((p) => p.name).join(", ")}.`,
      isPublic: false,
    });
    state.lastPlaylistUrl = res.url;
    saveGameState(state);
    showToast(
      `Playlist created with ${res.addedCount} track${res.addedCount === 1 ? "" : "s"}.`,
      "success"
    );
    window.open(res.url, "_blank", "noopener");
  } catch (err) {
    showToast(err.message || "Could not create Spotify playlist.", "error");
  } finally {
    runtime.playlistBusy = false;
    render();
    if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();
  }
}

/* ==========================================================================
   Scoreboard Modal
   ========================================================================== */

function openScoreboardModal() {
  const board = getSortedLeaderboard(state);
  dom.scoreboardModalBody.innerHTML = `
    <p class="small-note">Round ${Math.min(state.roundIndex + 1, Math.max(1, state.potOrder.length))} of ${state.potOrder.length}</p>
    <ul class="leaderboard-list">
      ${board
        .map(
          (p, i) => `
          <li class="leaderboard-row">
            <div class="player-identity">
              <span class="leaderboard-rank">${i + 1}</span>
              <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
              <div>
                <div class="player-name">${esc(p.name)}</div>
                <div class="small-note">${p.correctCount} right ${p.correctCount === 1 ? "guess" : "guesses"}</div>
              </div>
            </div>
            <span class="leaderboard-score">${p.score}</span>
          </li>`
        )
        .join("")}
    </ul>
  `;
  dom.scoreboardModal.classList.remove("hidden");
}

function closeScoreboardModal() {
  dom.scoreboardModal.classList.add("hidden");
}

/* ==========================================================================
   Host <-> Multi-Phone LAN Room Sync
   ========================================================================== */

async function ensureHostRoomCreated() {
  if (state.roomCode) return state.roomCode;
  const created = await createClubRoom({
    songsPerPlayer: state.songsPerPlayer,
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players,
  });
  state.roomCode = created.code;
  saveGameState(state);
  startHostPolling();
  return created.code;
}

async function pushHostStateToRoom({ clearVotes = false, clearSubmissions = false } = {}) {
  if (!state.roomCode) return;
  const slip = state.phase === "round" ? getCurrentSlip(state) : null;
  const drawer = state.phase === "round" ? getCurrentDrawer(state) : null;
  const owner = slip ? getPlayerById(state, slip.playerId) : null;

  const currentRound =
    state.phase === "round" && slip
      ? {
          roundNumber: state.roundIndex + 1,
          totalRounds: state.potOrder.length,
          drawerId: drawer?.id || null,
          drawerName: drawer?.name || "",
          slipDrawn: state.roundSubPhase !== "draw",
          revealed: state.roundSubPhase === "reveal",
          ownerId: slip.playerId,
          ownerName: owner?.name || "",
          title: slip.title,
          artist: slip.artist,
          artwork: slip.artwork || "",
        }
      : null;

  await syncHostRoom(state.roomCode, {
    phase: state.phase,
    songsPerPlayer: state.songsPerPlayer,
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players,
    currentRound,
    scores: state.scores,
    clearVotes,
    clearSubmissions,
  });
}

function startHostPolling() {
  stopHostPolling();
  if (!state.roomCode) return;
  runtime.hostPollTimer = window.setInterval(async () => {
    if (!state.roomCode || state.mode !== "room") return;
    try {
      const room = await fetchHostRoom(state.roomCode);
      let changed = false;

      // Merge newly joined phone players
      for (const rp of room.players || []) {
        if (!state.players.some((p) => p.id === rp.id)) {
          state.players.push({
            id: rp.id,
            name: rp.name,
            color: rp.color || PLAYER_COLORS[state.players.length % PLAYER_COLORS.length],
          });
          state.scores[rp.id] = state.scores[rp.id] || 0;
          changed = true;
        }
      }

      // Merge phone song submissions during lobby/collect
      if ((state.phase === "lobby" || state.phase === "collect") && Array.isArray(room.submissions)) {
        const phonePlayerIds = new Set(room.submissions.map((s) => s.playerId));
        if (phonePlayerIds.size > 0) {
          const kept = state.slips.filter((s) => !phonePlayerIds.has(s.playerId));
          const merged = [...kept, ...room.submissions];
          if (JSON.stringify(merged) !== JSON.stringify(state.slips)) {
            state.slips = merged;
            changed = true;
          }
        }
      }

      // Merge phone votes during playing phase
      if (state.phase === "round" && state.roundSubPhase === "playing" && room.votes) {
        for (const [vid, gid] of Object.entries(room.votes)) {
          if (state.currentVotes[vid] !== gid) {
            state.currentVotes[vid] = gid;
            changed = true;
          }
        }
      }

      if (changed) {
        saveGameState(state);
        render();
      }
    } catch {
      // Quietly retry on next tick
    }
  }, 1500);
}

function stopHostPolling() {
  if (runtime.hostPollTimer) {
    window.clearInterval(runtime.hostPollTimer);
    runtime.hostPollTimer = null;
  }
}

/* ==========================================================================
   Main Render Router
   ========================================================================== */

function render() {
  updateTopbarNav();
  if (runtime.isPhoneClient) {
    renderPhoneClient();
    return;
  }

  switch (state.phase) {
    case "lobby":
      renderLobby();
      break;
    case "collect":
      renderCollect();
      break;
    case "pot_ready":
      renderPotReady();
      break;
    case "round":
      renderRound();
      break;
    case "finished":
      renderFinished();
      break;
    default:
      renderLobby();
  }
}

/* ==========================================================================
   SVG Song Pot Visual Helper
   ========================================================================== */

function renderPotVisualHtml(slipCount, maxVisual = 12) {
  const shown = Math.min(slipCount, maxVisual);
  let slipsHtml = "";
  for (let i = 0; i < shown; i++) {
    const spread = shown <= 1 ? 0 : (i / (shown - 1)) * 2 - 1; // -1..1
    const rot = (spread * 28 + ((i % 2 === 0 ? 1 : -1) * 4)).toFixed(1);
    const tx = (spread * 44).toFixed(1);
    const ty = (-Math.abs(spread) * 6 - (i % 3) * 5).toFixed(1);
    slipsHtml += `<div class="mini-slip" style="transform: translateX(calc(-50% + ${tx}px)) translateY(${ty}px) rotate(${rot}deg);"></div>`;
  }

  return `
    <div class="pot-vessel-wrap" aria-hidden="true">
      <div class="pot-slips-fan">${slipsHtml}</div>
      <svg class="pot-svg" viewBox="0 0 220 130" fill="none">
        <ellipse cx="110" cy="24" rx="84" ry="16" fill="#0B0F0D" stroke="rgba(245,241,230,0.22)" stroke-width="2" />
        <path d="M26 24C26 88 58 122 110 122C162 122 194 88 194 24C194 34 156 42 110 42C64 42 26 34 26 24Z" fill="#1E2722" stroke="rgba(245,241,230,0.2)" stroke-width="2" />
        <path d="M40 52C62 60 86 64 110 64C134 64 158 60 180 52" stroke="#1ED760" stroke-width="3" stroke-linecap="round" opacity="0.85" />
        <ellipse cx="110" cy="24" rx="84" ry="16" stroke="rgba(245,241,230,0.28)" stroke-width="2" />
      </svg>
    </div>
  `;
}

/* ==========================================================================
   View 1: Lobby & Club Setup
   ========================================================================== */

function renderLobby() {
  const plannedSlips = state.players.length * state.songsPerPlayer;
  const canStart = state.players.length >= 2 || state.mode === "room";

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <div class="lobby-head">
          <h1>Pass the pot, play the track, guess who picked it</h1>
          <p>Everyone secretly drops songs into the club pot. Take turns pulling a slip, spin it on Spotify, and score points for spotting whose song it is.</p>
        </div>

        <div class="section-block">
          <h2>Club players</h2>
          <form class="input-row" id="add-player-form" style="margin-top: 12px;">
            <label for="player-name-input" class="sr-only">Player name</label>
            <input type="text" id="player-name-input" class="text-input" placeholder="Add a player name (e.g. Sanne)" maxlength="28" autocomplete="off" />
            <button type="submit" class="btn-secondary">Add player</button>
          </form>

          ${
            state.players.length > 0
              ? `<ul class="roster-list">
                  ${state.players
                    .map(
                      (p) => `
                    <li class="roster-item">
                      <div class="player-identity">
                        <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                        <span class="player-name">${esc(p.name)}</span>
                      </div>
                      <button type="button" class="btn-danger-link" data-remove-player="${esc(p.id)}" aria-label="Remove ${esc(p.name)}">Remove</button>
                    </li>`
                    )
                    .join("")}
                </ul>`
              : `<p class="small-note" style="margin-top: 14px;">Add at least 2 players here, or switch to Club Wi-Fi phones so everyone joins from their own phone.</p>`
          }
        </div>

        <div class="section-block">
          <h2>Game setup</h2>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 12px;">
            <div class="field">
              <label>How you play</label>
              <div class="segmented" role="radiogroup" aria-label="Play mode">
                <input type="radio" name="playMode" id="mode-pass" value="pass" ${state.mode === "pass" ? "checked" : ""} />
                <label for="mode-pass">Pass the pot</label>
                <input type="radio" name="playMode" id="mode-room" value="room" ${state.mode === "room" ? "checked" : ""} />
                <label for="mode-room">Phone room</label>
              </div>
            </div>

            <div class="field">
              <label>Songs per player</label>
              <div class="segmented" role="radiogroup" aria-label="Songs per player">
                ${[1, 2, 3, 4]
                  .map(
                    (n) => `
                  <input type="radio" name="songsPerPlayer" id="spp-${n}" value="${n}" ${state.songsPerPlayer === n ? "checked" : ""} />
                  <label for="spp-${n}">${n}</label>`
                  )
                  .join("")}
              </div>
            </div>
          </div>

          ${
            state.mode === "pass"
              ? `<div class="field" style="margin-top: 16px;">
                  <label>Voting around the table</label>
                  <div class="segmented" role="radiogroup" aria-label="Voting style">
                    <input type="radio" name="votingStyle" id="vote-table" value="table" ${state.votingStyle === "table" ? "checked" : ""} />
                    <label for="vote-table">Quick table tally</label>
                    <input type="radio" name="votingStyle" id="vote-secret" value="secret" ${state.votingStyle === "secret" ? "checked" : ""} />
                    <label for="vote-secret">Secret pass-around</label>
                  </div>
                </div>`
              : ""
          }

          <div style="margin-top: 16px;">
            <label class="switch-row">
              <span class="switch-copy">
                <span class="switch-title">Sneaky pick bonus</span>
                <span class="switch-desc">Award +1 point to the song owner if nobody guesses them.</span>
              </span>
              <input type="checkbox" class="switch-input" id="toggle-sneaky" ${state.sneakyBonus ? "checked" : ""} />
            </label>

            <label class="switch-row">
              <span class="switch-copy">
                <span class="switch-title">Blind listening mode</span>
                <span class="switch-desc">Hide song title and artwork while playing, Hitster style.</span>
              </span>
              <input type="checkbox" class="switch-input" id="toggle-blind" ${state.hideTitleUntilReveal ? "checked" : ""} />
            </label>
          </div>
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        ${renderPotVisualHtml(plannedSlips)}
        <div>
          <div class="pot-count-readout">
            ${
              state.players.length > 0
                ? `${state.players.length} ${state.players.length === 1 ? "player" : "players"}, ${plannedSlips} slips planned`
                : "Your song pot is empty"
            }
          </div>
          <p class="small-note" style="margin-top: 6px;">
            ${
              runtime.spotifyConnected
                ? "Spotify is connected for live search, speaker playback, and playlist export."
                : "Play right away with Hitster-style QR codes and links, or connect Spotify above for full playback and playlist export."
            }
          </p>
        </div>

        <button type="button" class="btn-primary btn-block" id="btn-start-collect" ${canStart ? "" : "disabled"}>
          ${state.mode === "room" ? "Open club room & QR code" : "Start filling the pot"}
        </button>

        <button type="button" class="text-btn" id="btn-load-demo">
          Try a 4-player demo night
        </button>
      </aside>
    </section>
  `;

  // Wire lobby listeners
  const form = document.getElementById("add-player-form");
  const nameInput = document.getElementById("player-name-input");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const res = addPlayer(state, nameInput.value);
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    playSlipDrop();
    persistAndRender();
    document.getElementById("player-name-input")?.focus();
  });

  dom.main.querySelectorAll("[data-remove-player]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removePlayer(state, btn.dataset.removePlayer);
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="playMode"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.mode = e.target.value;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="songsPerPlayer"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.songsPerPlayer = Number(e.target.value);
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="votingStyle"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.votingStyle = e.target.value;
      persistAndRender();
    });
  });

  document.getElementById("toggle-sneaky")?.addEventListener("change", (e) => {
    state.sneakyBonus = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-blind")?.addEventListener("change", (e) => {
    state.hideTitleUntilReveal = e.target.checked;
    persistAndRender();
  });

  document.getElementById("btn-start-collect")?.addEventListener("click", async () => {
    if (state.mode === "room") {
      try {
        await ensureHostRoomCreated();
        state.phase = "collect";
        await pushHostStateToRoom();
        saveGameState(state);
        render();
      } catch (err) {
        showToast(err.message || "Could not open local Wi-Fi room.", "error");
      }
      return;
    }
    const res = startCollectionPhase(state);
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    runtime.searchResults = [];
    runtime.searchQuery = "";
    persistAndRender();
  });

  document.getElementById("btn-load-demo")?.addEventListener("click", () => {
    stopHostPolling();
    state = buildDemoClubState();
    playSlipDrop();
    saveGameState(state);
    render();
    showToast("Loaded a 4-player demo night with 8 shuffled songs.", "success");
  });
}

/* ==========================================================================
   View 2: Fill the Pot (Pass-the-Pot Privacy Screen OR Multi-Phone QR Room)
   ========================================================================== */

function renderCollect() {
  if (state.mode === "room") {
    renderCollectRoomHost();
    return;
  }

  const currentPlayer = state.players[state.collectPlayerIndex];
  if (!currentPlayer) {
    const res = finalizeAndShufflePot(state);
    if (!res.ok) {
      state.phase = "lobby";
      showToast(res.error, "error");
    }
    persistAndRender();
    return;
  }

  // Privacy handoff curtain
  if (!state.collectPrivacyOpen) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <div class="handoff-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</div>
        <h1>Pass to ${esc(currentPlayer.name)}</h1>
        <p>Player ${state.collectPlayerIndex + 1} of ${state.players.length}. Keep the screen angled away while you drop ${state.songsPerPlayer} secret ${state.songsPerPlayer === 1 ? "song" : "songs"} into the pot.</p>
        <button type="button" class="btn-primary" id="btn-open-turn">I'm ${esc(currentPlayer.name)}, open my slips</button>
      </section>
    `;

    document.getElementById("btn-open-turn").addEventListener("click", () => {
      state.collectPrivacyOpen = true;
      runtime.searchResults = [];
      runtime.searchQuery = "";
      runtime.manualEntryOpen = false;
      persistAndRender();
      document.getElementById("song-search-input")?.focus();
    });
    return;
  }

  const mySlips = getSlipsByPlayer(state, currentPlayer.id);
  const remaining = Math.max(0, state.songsPerPlayer - mySlips.length);
  const isLastPlayer = state.collectPlayerIndex >= state.players.length - 1;

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 12px;">
          <span class="player-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</span>
          <div>
            <h2>${esc(currentPlayer.name)}'s secret slips</h2>
            <p class="small-note">
              ${
                remaining > 0
                  ? `Drop ${remaining} more ${remaining === 1 ? "song" : "songs"} into the pot.`
                  : "All slips dropped. Hide your screen and pass it on."
              }
            </p>
          </div>
        </div>

        ${
          remaining > 0
            ? `
          <form class="input-row" id="song-search-form" style="margin-top: 16px;">
            <label for="song-search-input" class="sr-only">Search song or paste Spotify link</label>
            <input
              type="text"
              id="song-search-input"
              class="text-input"
              placeholder="${runtime.spotifyConnected ? "Search Spotify or paste a Spotify song link" : "Search song & artist, or paste a Spotify link"}"
              value="${esc(runtime.searchQuery)}"
              autocomplete="off"
            />
            <button type="submit" class="btn-secondary">${runtime.searchLoading ? "Searching..." : "Search"}</button>
          </form>

          ${renderSearchResultsHtml()}

          <div style="margin-top: 14px;">
            <button type="button" class="text-btn" id="btn-toggle-manual" style="padding-left: 0;">
              ${runtime.manualEntryOpen ? "Hide manual paper slip" : "Or write song & artist manually like paper"}
            </button>
          </div>

          ${
            runtime.manualEntryOpen
              ? `
            <form id="manual-slip-form" style="margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr auto; gap: 10px;">
              <input type="text" id="manual-title" class="text-input" placeholder="Song title" required />
              <input type="text" id="manual-artist" class="text-input" placeholder="Artist" required />
              <button type="submit" class="btn-secondary">Drop in pot</button>
            </form>`
              : ""
          }`
            : ""
        }

        <div class="section-block">
          <h3>Your folded slips (${mySlips.length} of ${state.songsPerPlayer})</h3>
          ${
            mySlips.length > 0
              ? `<ul class="my-slips-list">
                  ${mySlips
                    .map(
                      (s) => `
                    <li class="my-slip-row">
                      <div>
                        <strong>${esc(s.title)}</strong>
                        <span>${esc(s.artist)}</span>
                      </div>
                      <button type="button" class="btn-danger-link" data-remove-slip="${esc(s.id)}">Remove</button>
                    </li>`
                    )
                    .join("")}
                </ul>`
              : `<p class="small-note" style="margin-top: 8px;">Nothing dropped yet. Pick a song above to fold it into the pot.</p>`
          }
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        ${renderPotVisualHtml(state.slips.length)}
        <div>
          <div class="pot-count-readout">${state.slips.length} ${state.slips.length === 1 ? "slip" : "slips"} in the pot</div>
          <p class="small-note" style="margin-top: 6px;">Other players cannot see what you pick.</p>
        </div>

        <button type="button" class="btn-primary btn-block" id="btn-finish-player-slips" ${mySlips.length === 0 ? "disabled" : ""}>
          ${
            isLastPlayer
              ? "Seal & shuffle the pot"
              : `Done, pass to ${esc(state.players[state.collectPlayerIndex + 1].name)}`
          }
        </button>
      </aside>
    </section>
  `;

  wireSongEntryListeners(currentPlayer.id, () => {
    persistAndRender();
  });

  dom.main.querySelectorAll("[data-remove-slip]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removeSlipFromPot(state, btn.dataset.removeSlip);
      persistAndRender();
    });
  });

  document.getElementById("btn-finish-player-slips").addEventListener("click", () => {
    runtime.searchResults = [];
    runtime.searchQuery = "";
    runtime.manualEntryOpen = false;
    if (isLastPlayer) {
      finalizeAndShufflePot(state);
      playPaperDraw();
    } else {
      state.collectPlayerIndex += 1;
      state.collectPrivacyOpen = false;
    }
    persistAndRender();
  });
}

function renderSearchResultsHtml() {
  if (runtime.searchLoading) {
    return `<p class="small-note" style="margin-top: 10px;">Looking up tracks...</p>`;
  }
  if (runtime.searchResults.length === 0) return "";

  return `
    <div class="search-results">
      ${runtime.searchResults
        .map(
          (t, idx) => `
        <button type="button" class="search-result-btn" data-pick-track="${idx}">
          ${
            t.artwork
              ? `<img class="search-thumb" src="${esc(t.artwork)}" alt="" />`
              : `<span class="search-thumb" aria-hidden="true"></span>`
          }
          <span class="search-info">
            <span class="search-title">${esc(t.title)}</span>
            <span class="search-artist">${esc(t.artist)}${t.album ? ` · ${esc(t.album)}` : ""}</span>
          </span>
          <span class="search-action-text">Drop in pot</span>
        </button>`
        )
        .join("")}
    </div>
  `;
}

function wireSongEntryListeners(playerId, onAdded) {
  const searchForm = document.getElementById("song-search-form");
  const searchInput = document.getElementById("song-search-input");

  searchForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const q = searchInput.value.trim();
    runtime.searchQuery = q;
    if (!q) return;
    runtime.searchLoading = true;
    render();
    try {
      const results = await searchTracksUnified(q, runtime.spotifyConnected);
      runtime.searchResults = results;
      if (results.length === 0) {
        runtime.manualEntryOpen = true;
        showToast("No catalog match found. You can write the song manually below.");
      }
    } catch {
      runtime.searchResults = [];
      runtime.manualEntryOpen = true;
      showToast("Search unavailable right now. Write the song manually below.");
    } finally {
      runtime.searchLoading = false;
      render();
    }
  });

  dom.main.querySelectorAll("[data-pick-track]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.pickTrack);
      const track = runtime.searchResults[idx];
      if (!track) return;
      const res = addSlipToPot(state, playerId, track);
      if (!res.ok) {
        showToast(res.error, "error");
        return;
      }
      playSlipDrop();
      runtime.searchResults = [];
      runtime.searchQuery = "";
      onAdded();
    });
  });

  document.getElementById("btn-toggle-manual")?.addEventListener("click", () => {
    runtime.manualEntryOpen = !runtime.manualEntryOpen;
    render();
    if (runtime.manualEntryOpen) {
      document.getElementById("manual-title")?.focus();
    }
  });

  document.getElementById("manual-slip-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = document.getElementById("manual-title").value.trim();
    const artist = document.getElementById("manual-artist").value.trim();
    const res = addSlipToPot(state, playerId, { title, artist });
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    playSlipDrop();
    onAdded();
  });
}

function renderCollectRoomHost() {
  const baseUrl = runtime.serverInfo?.lanUrl || window.location.origin;
  const joinUrl = `${baseUrl}/?join=${state.roomCode}`;
  const qrSvg = renderQRSvg(joinUrl, { ariaLabel: `Join club room ${state.roomCode}` });

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <h1>Players join &amp; drop songs</h1>
        <p>Have everyone scan this QR code on the club Wi-Fi. Each person joins with their name and secretly drops ${state.songsPerPlayer} ${state.songsPerPlayer === 1 ? "song" : "songs"} into the pot.</p>

        <div class="section-block">
          <h2>Connected players (${state.players.length})</h2>
          ${
            state.players.length > 0
              ? `<ul class="leaderboard-list">
                  ${state.players
                    .map((p) => {
                      const count = getSlipsByPlayer(state, p.id).length;
                      const done = count >= state.songsPerPlayer;
                      return `
                      <li class="leaderboard-row">
                        <div class="player-identity">
                          <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                          <span class="player-name">${esc(p.name)}</span>
                        </div>
                        <span class="${done ? "reveal-points" : "small-note"}">${count} / ${state.songsPerPlayer} slips</span>
                      </li>`;
                    })
                    .join("")}
                </ul>`
              : `<p class="small-note" style="margin-top: 8px;">Waiting for the first phone to scan in...</p>`
          }
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        <div class="qr-large">${qrSvg}</div>
        <div>
          <div class="pot-count-readout">Room ${esc(state.roomCode)}</div>
          <p class="small-note" style="margin-top: 6px; word-break: break-all;">${esc(joinUrl)}</p>
        </div>

        <p class="small-note">${state.slips.length} secret ${state.slips.length === 1 ? "slip" : "slips"} in the pot so far.</p>

        <button type="button" class="btn-primary btn-block" id="btn-seal-room-pot" ${state.players.length < 2 || state.slips.length === 0 ? "disabled" : ""}>
          Seal &amp; shuffle the pot
        </button>
      </aside>
    </section>
  `;

  document.getElementById("btn-seal-room-pot")?.addEventListener("click", () => {
    const res = finalizeAndShufflePot(state);
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    playPaperDraw();
    persistAndRender();
  });
}

/* ==========================================================================
   View 3: Pot Ready (Shuffled & Optional Spotify Playlist Creation)
   ========================================================================== */

function renderPotReady() {
  const firstDrawer = state.players[0];

  dom.main.innerHTML = `
    <section class="handoff-stage" style="max-width: 640px;">
      ${renderPotVisualHtml(state.potOrder.length)}
      <h1 style="margin-top: 12px;">The pot is shuffled</h1>
      <p>${state.potOrder.length} secret song ${state.potOrder.length === 1 ? "slip is" : "slips are"} mixed and ready for ${state.players.length} players. Every time the pot reaches someone, they draw one slip, play it on Spotify, and everyone guesses who put it in.</p>

      <div style="display: flex; flex-direction: column; gap: 12px; max-width: 360px; margin: 0 auto;">
        <button type="button" class="btn-primary btn-block" id="btn-begin-round-1">
          Hand the pot to ${esc(firstDrawer ? firstDrawer.name : "Player 1")}
        </button>

        ${
          runtime.spotifyConnected
            ? `<button type="button" class="btn-secondary btn-block" id="btn-pre-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                ${runtime.playlistBusy ? "Building Spotify playlist..." : "Create shuffled Spotify playlist now"}
              </button>`
            : `<button type="button" class="text-btn" id="btn-connect-for-playlist">Connect Spotify to export a shuffled playlist</button>`
        }
      </div>
    </section>
  `;

  document.getElementById("btn-begin-round-1").addEventListener("click", () => {
    beginRoundLoop(state);
    persistAndRender();
  });

  document.getElementById("btn-pre-playlist")?.addEventListener("click", handleCreatePlaylist);
  document.getElementById("btn-connect-for-playlist")?.addEventListener("click", openSpotifyModal);
}

/* ==========================================================================
   View 4: Round Loop (Draw -> Play & Guess -> Reveal)
   ========================================================================== */

function renderRound() {
  const slip = getCurrentSlip(state);
  const drawer = getCurrentDrawer(state);
  if (!slip || !drawer) {
    state.phase = "finished";
    persistAndRender();
    return;
  }

  const remainingInPot = state.potOrder.length - state.roundIndex;

  if (state.roundSubPhase === "draw") {
    dom.main.innerHTML = `
      <section class="handoff-stage" style="max-width: 620px;">
        <p class="small-note" style="margin: 0 auto 14px;">Round ${state.roundIndex + 1} of ${state.potOrder.length} · ${remainingInPot} ${remainingInPot === 1 ? "slip" : "slips"} left in pot</p>
        ${renderPotVisualHtml(remainingInPot)}
        <h1 style="margin-top: 10px;">The pot is with ${esc(drawer.name)}</h1>
        <p>Reach in and pull out one folded paper slip to spin on Spotify.</p>
        <div style="display: flex; flex-direction: column; align-items: center; gap: 12px;">
          <button type="button" class="btn-primary" id="btn-draw-slip">Pull a slip from the pot</button>
          ${state.roundIndex > 0 ? `<button type="button" class="text-btn" id="btn-open-standings">View club standings</button>` : ""}
        </div>
      </section>
    `;

    document.getElementById("btn-draw-slip").addEventListener("click", async () => {
      playPaperDraw();
      drawCurrentSlip(state);
      runtime.spotifyPlaying = false;
      saveGameState(state);
      if (state.mode === "room" && state.roomCode) {
        await pushHostStateToRoom({ clearVotes: true }).catch(() => {});
      }
      render();
    });

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    return;
  }

  if (state.roundSubPhase === "playing") {
    renderRoundPlaying(slip, drawer);
    return;
  }

  renderRoundReveal(slip, drawer);
}

function renderRoundPlaying(slip, drawer) {
  const blind = state.hideTitleUntilReveal;
  const spotifyOpenUrl = buildSpotifyOpenUrl(slip);
  const spotifyAppLink = buildSpotifyAppDeepLink(slip);
  const spotifyEmbedUrl = buildSpotifyEmbedUrl(slip);
  const qrSvg = renderQRSvg(spotifyOpenUrl, { ariaLabel: `Open ${slip.title} on Spotify` });
  const votedCount = Object.keys(state.currentVotes).length;

  dom.main.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; flex-wrap: wrap;">
      <p class="small-note" style="margin: 0;">Round ${state.roundIndex + 1} of ${state.potOrder.length} · Drawn by <strong>${esc(drawer.name)}</strong></p>
      <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
    </div>

    <section class="workspace-grid">
      <div class="surface-panel playback-deck">
        <article class="paper-slip">
          <div class="paper-slip-top">
            ${
              !blind && slip.artwork
                ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />`
                : `<div class="slip-vinyl-placeholder ${runtime.spotifyPlaying ? "is-spinning" : ""}" aria-hidden="true"></div>`
            }
            <div class="slip-meta">
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(blind ? "Mystery slip" : slip.title)}</h1>
              <div class="slip-artist">${esc(blind ? "Listen closely, title reveals after votes" : slip.artist)}</div>
            </div>
          </div>
        </article>

        ${
          runtime.spotifyConnected
            ? `
          <div class="playback-toolbar">
            <button type="button" class="btn-primary" id="btn-spotify-play">
              ${runtime.spotifyPlaying ? "Restart on Spotify" : "Play on Spotify"}
            </button>
            <button type="button" class="btn-secondary" id="btn-spotify-pause">Pause</button>
            ${
              runtime.spotifyDevices.length > 0
                ? `<select class="select-input" id="stage-device-select" style="width: auto; flex: 1; min-width: 180px;">
                    ${runtime.spotifyDevices
                      .map(
                        (d) =>
                          `<option value="${esc(d.id)}" ${d.id === runtime.selectedDeviceId ? "selected" : ""}>${esc(d.name)}</option>`
                      )
                      .join("")}
                  </select>`
                : `<button type="button" class="text-btn" id="btn-stage-refresh-devices">Find Spotify speaker</button>`
            }
          </div>`
            : ""
        }

        ${
          spotifyEmbedUrl && !blind
            ? `<iframe class="spotify-embed-frame" src="${esc(spotifyEmbedUrl)}" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="Spotify player"></iframe>`
            : ""
        }

        ${
          slip.previewUrl
            ? `<div>
                <p class="small-note" style="margin-bottom: 6px;">Instant 30-second audio preview</p>
                <audio class="preview-audio" controls src="${esc(slip.previewUrl)}"></audio>
              </div>`
            : ""
        }

        <div class="hitster-qr-box">
          <div class="qr-frame">${qrSvg}</div>
          <div style="flex: 1; min-width: 0;">
            <h3>Scan or open in Spotify</h3>
            <p class="small-note" style="margin-bottom: 12px;">Point any phone camera at the QR code just like Hitster, or launch Spotify directly on this device.</p>
            <div class="qr-actions">
              <a class="btn-secondary" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Open in Spotify</a>
              <a class="text-btn" href="${esc(spotifyAppLink)}">Desktop app link</a>
            </div>
          </div>
        </div>
      </div>

      <div class="surface-panel">
        <div class="voting-header">
          <div>
            <h2>Who put this song in the pot?</h2>
            <p class="small-note">${votedCount} of ${state.players.length} votes locked in</p>
          </div>
        </div>

        ${renderVotingAreaHtml(slip)}

        <div style="margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--border);">
          <button type="button" class="btn-primary btn-block" id="btn-reveal-owner" ${votedCount === 0 ? "disabled" : ""}>
            Reveal who chose this song
          </button>
          <p class="small-note" style="margin-top: 8px; text-align: center;">
            ${
              votedCount < state.players.length
                ? "Tip: The song's owner can also pick a decoy name as a bluff."
                : "Every player is locked in. Ready for the reveal!"
            }
          </p>
        </div>
      </div>
    </section>
  `;

  // Wire playback controls
  document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);

  document.getElementById("stage-device-select")?.addEventListener("change", (e) => {
    runtime.selectedDeviceId = e.target.value;
  });

  document.getElementById("btn-stage-refresh-devices")?.addEventListener("click", async () => {
    await refreshSpotifyDevices();
    render();
    showToast(
      runtime.spotifyDevices.length
        ? `Connected to ${runtime.spotifyDevices[0].name}.`
        : "Open Spotify on your phone or laptop so it appears here."
    );
  });

  document.getElementById("btn-spotify-play")?.addEventListener("click", async () => {
    try {
      let uri = slip.spotifyUri;
      if (!uri) {
        const matches = await searchTracksUnified(`${slip.title} ${slip.artist}`, true);
        if (matches.length > 0 && matches[0].spotifyUri) {
          uri = matches[0].spotifyUri;
          slip.spotifyUri = uri;
          slip.spotifyId = matches[0].spotifyId;
          slip.spotifyUrl = matches[0].spotifyUrl;
          if (!slip.artwork && matches[0].artwork) slip.artwork = matches[0].artwork;
          saveGameState(state);
        }
      }
      if (!uri) {
        showToast("Could not find a Spotify track URI. Use the Open in Spotify button below.", "error");
        return;
      }
      await refreshSpotifyDevices();
      await playOnSpotifyDevice(uri, runtime.selectedDeviceId);
      runtime.spotifyPlaying = true;
      render();
      showToast("Playing on Spotify.", "success");
    } catch (err) {
      showToast(err.message || "Open Spotify on a device first (Premium required for remote play).", "error");
    }
  });

  document.getElementById("btn-spotify-pause")?.addEventListener("click", async () => {
    try {
      await pauseOnSpotifyDevice(runtime.selectedDeviceId);
      runtime.spotifyPlaying = false;
      render();
    } catch (err) {
      showToast(err.message || "Could not pause Spotify.", "error");
    }
  });

  wireVotingListeners(slip);

  document.getElementById("btn-reveal-owner")?.addEventListener("click", () => {
    revealCurrentRound(state);
    playRevealChord();
    persistAndRender();
  });
}

function renderVotingAreaHtml(slip) {
  // Multi-Phone Room mode shows live phone status + optional host override select
  if (state.mode === "room") {
    return `
      <p class="small-note" style="margin-bottom: 12px;">Players are voting from their phones right now. You can also record a vote here if someone's screen locked.</p>
      <div class="voter-rows">
        ${state.players
          .map((voter) => {
            const picked = state.currentVotes[voter.id] || "";
            return `
            <div class="voter-row ${picked ? "is-voted" : ""}">
              <div class="player-identity">
                <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                <span class="player-name">${esc(voter.name)}</span>
              </div>
              <select class="select-input" data-table-voter="${esc(voter.id)}" aria-label="${esc(voter.name)}'s guess">
                <option value="">${picked ? "Voted on phone" : "Waiting for phone..."}</option>
                ${state.players
                  .map(
                    (suspect) =>
                      `<option value="${esc(suspect.id)}" ${picked === suspect.id ? "selected" : ""}>${esc(suspect.name)}</option>`
                  )
                  .join("")}
              </select>
            </div>`;
          })
          .join("")}
      </div>
    `;
  }

  // Pass-the-Pot: Secret Pass-Around voting
  if (state.votingStyle === "secret") {
    const voter = state.players[state.secretVoterIndex];
    if (!voter) {
      return `
        <div class="notice-banner is-success">
          All ${state.players.length} secret votes are sealed. Hit reveal whenever the table is ready!
        </div>
      `;
    }

    if (!state.secretVoterOpen) {
      return `
        <div style="text-align: center; padding: 20px 8px;">
          <div class="handoff-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</div>
          <h3>Pass to ${esc(voter.name)} to vote</h3>
          <p class="small-note" style="margin: 6px auto 16px;">Voter ${state.secretVoterIndex + 1} of ${state.players.length}</p>
          <button type="button" class="btn-secondary" id="btn-open-secret-vote">I'm ${esc(voter.name)}, show choices</button>
        </div>
      `;
    }

    const isOwner = voter.id === slip.playerId;
    return `
      <div>
        <h3>${esc(voter.name)}, who chose this song?</h3>
        ${
          isOwner
            ? `<p class="small-note" style="margin-top: 4px; color: var(--accent);">This is your song. Tap anyone as a decoy bluff so nobody suspects you.</p>`
            : `<p class="small-note" style="margin-top: 4px;">Tap one name to lock your secret guess.</p>`
        }
        <div class="suspect-grid">
          ${state.players
            .map(
              (suspect) => `
            <button type="button" class="suspect-btn" data-secret-guess="${esc(suspect.id)}">
              <span class="player-avatar" style="background-color: ${esc(suspect.color)}">${esc(getInitials(suspect.name))}</span>
              <span class="player-name">${esc(suspect.name)}</span>
            </button>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  // Pass-the-Pot: Quick Table Tally (fast dropdown per player)
  return `
    <div class="voter-rows">
      ${state.players
        .map((voter) => {
          const picked = state.currentVotes[voter.id] || "";
          return `
          <div class="voter-row ${picked ? "is-voted" : ""}">
            <div class="player-identity">
              <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
              <span class="player-name">${esc(voter.name)}</span>
            </div>
            <select class="select-input" data-table-voter="${esc(voter.id)}" aria-label="${esc(voter.name)}'s guess">
              <option value="">Choose suspect...</option>
              ${state.players
                .map(
                  (suspect) =>
                    `<option value="${esc(suspect.id)}" ${picked === suspect.id ? "selected" : ""}>${esc(suspect.name)}</option>`
                )
                .join("")}
            </select>
          </div>`;
        })
        .join("")}
    </div>
  `;
}

function wireVotingListeners() {
  dom.main.querySelectorAll("[data-table-voter]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const voterId = sel.dataset.tableVoter;
      const guessedId = e.target.value;
      if (guessedId) {
        castVote(state, voterId, guessedId);
        playVoteLock();
      } else {
        delete state.currentVotes[voterId];
      }
      persistAndRender();
    });
  });

  document.getElementById("btn-open-secret-vote")?.addEventListener("click", () => {
    state.secretVoterOpen = true;
    persistAndRender();
  });

  dom.main.querySelectorAll("[data-secret-guess]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const voter = state.players[state.secretVoterIndex];
      if (!voter) return;
      castVote(state, voter.id, btn.dataset.secretGuess);
      playVoteLock();
      state.secretVoterIndex += 1;
      state.secretVoterOpen = false;
      persistAndRender();
    });
  });
}

function renderRoundReveal(slip) {
  const latest = state.roundHistory[state.roundHistory.length - 1];
  const owner = getPlayerById(state, slip.playerId);
  const board = getSortedLeaderboard(state);
  const hasMoreRounds = state.roundIndex + 1 < state.potOrder.length;
  const nextDrawer = state.players[(state.drawerIndex + 1) % Math.max(1, state.players.length)];

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <article class="paper-slip">
          <div class="paper-slip-top">
            ${
              slip.artwork
                ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />`
                : `<div class="slip-vinyl-placeholder" aria-hidden="true"></div>`
            }
            <div class="slip-meta">
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(slip.title)}</h1>
              <div class="slip-artist">${esc(slip.artist)}</div>
            </div>
          </div>

          <div class="slip-owner-reveal">
            <span class="slip-owner-label">Put in the pot by</span>
            <span class="slip-owner-name">
              <span class="player-avatar" style="background-color: ${esc(owner?.color || "#1ED760")}">${esc(getInitials(owner?.name || "?"))}</span>
              ${esc(owner?.name || "Unknown")}
            </span>
          </div>
        </article>

        ${
          latest?.sneakyAwarded
            ? `<div class="notice-banner is-success" style="margin-top: 16px; margin-bottom: 0;">
                Sneaky pick! Nobody guessed ${esc(owner?.name)}, so they earn +1 bonus point.
              </div>`
            : ""
        }

        <div class="section-block">
          <h2>How everyone guessed</h2>
          <ul class="reveal-list">
            ${(latest?.voteBreakdown || [])
              .map((entry) => {
                const voter = getPlayerById(state, entry.voterId);
                const guessed = entry.guessedId ? getPlayerById(state, entry.guessedId) : null;
                let rightLabel = "";
                if (entry.isOwner) {
                  rightLabel = latest.sneakyAwarded
                    ? `<span class="reveal-points">Song owner (+1 sneaky)</span>`
                    : `<span class="reveal-miss">Song owner${guessed ? ` (bluffed ${esc(guessed.name)})` : ""}</span>`;
                } else if (entry.isCorrect) {
                  rightLabel = `<span class="reveal-points">+1 pt</span>`;
                } else {
                  rightLabel = `<span class="reveal-miss">${guessed ? `Guessed ${esc(guessed.name)}` : "No vote"}</span>`;
                }

                return `
                <li class="reveal-row ${entry.isCorrect ? "is-correct" : ""}">
                  <div class="player-identity">
                    <span class="player-avatar" style="background-color: ${esc(voter?.color || "#888")}">${esc(getInitials(voter?.name || "?"))}</span>
                    <span class="player-name">${esc(voter?.name || "Player")}</span>
                  </div>
                  ${rightLabel}
                </li>`;
              })
              .join("")}
          </ul>
        </div>
      </div>

      <aside class="surface-panel">
        <h2>Club standings</h2>
        <p class="small-note">After round ${state.roundIndex + 1} of ${state.potOrder.length}</p>

        <ul class="leaderboard-list">
          ${board
            .map((p, i) => {
              const delta = latest?.pointDeltas?.[p.id] || 0;
              return `
              <li class="leaderboard-row">
                <div class="player-identity">
                  <span class="leaderboard-rank">${i + 1}</span>
                  <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                  <span class="player-name">${esc(p.name)}</span>
                </div>
                <div style="display: flex; align-items: baseline; gap: 10px;">
                  ${delta > 0 ? `<span class="reveal-points">+${delta}</span>` : ""}
                  <span class="leaderboard-score">${p.score}</span>
                </div>
              </li>`;
            })
            .join("")}
        </ul>

        <div style="margin-top: 22px;">
          <button type="button" class="btn-primary btn-block" id="btn-next-round">
            ${
              hasMoreRounds
                ? `Pass the pot to ${esc(nextDrawer?.name || "next player")}`
                : "See final podium"
            }
          </button>
        </div>
      </aside>
    </section>
  `;

  document.getElementById("btn-next-round").addEventListener("click", () => {
    advanceToNextRound(state);
    persistAndRender();
  });
}

/* ==========================================================================
   View 5: Final Podium & Spotify Playlist Export
   ========================================================================== */

function renderFinished() {
  const board = getSortedLeaderboard(state);
  const winner = board[0];
  const awards = computeClubAwards(state);

  // Order podium visually: 2nd, 1st, 3rd on desktop
  const podiumSlots = [
    board[1] ? { rank: "2nd place", player: board[1], first: false } : null,
    board[0] ? { rank: "Club champion", player: board[0], first: true } : null,
    board[2] ? { rank: "3rd place", player: board[2], first: false } : null,
  ].filter(Boolean);

  dom.main.innerHTML = `
    <section>
      <div style="text-align: center; max-width: 680px; margin: 0 auto 28px;">
        <h1>${esc(winner ? `${winner.name} wins tonight's pot` : "Pot empty!")}</h1>
        <p style="margin: 0 auto;">All ${state.roundHistory.length} song slips played and unmasked. Save tonight's club pot as a Spotify playlist or jump straight into a rematch.</p>
      </div>

      <div class="podium-grid">
        ${podiumSlots
          .map(
            (slot) => `
          <div class="podium-place ${slot.first ? "is-first" : ""}">
            <div class="podium-place-num">${esc(slot.rank)}</div>
            <div class="handoff-avatar" style="background-color: ${esc(slot.player.color)}; width: 56px; height: 56px; margin-bottom: 12px;">
              ${esc(getInitials(slot.player.name))}
            </div>
            <h2>${esc(slot.player.name)}</h2>
            <p class="small-note" style="margin: 4px auto 0;">${slot.player.score} ${slot.player.score === 1 ? "point" : "points"} · ${slot.player.correctCount} right</p>
          </div>`
          )
          .join("")}
      </div>

      ${
        awards.length > 0
          ? `<div class="awards-row">
              ${awards
                .map(
                  (a) => `
                <div class="award-item">
                  <h3>${esc(a.title)}</h3>
                  <div class="player-identity" style="margin-top: 8px;">
                    <span class="player-avatar" style="background-color: ${esc(a.player.color)}">${esc(getInitials(a.player.name))}</span>
                    <div>
                      <div class="player-name">${esc(a.player.name)}</div>
                      <div class="small-note">${esc(a.detail)}</div>
                    </div>
                  </div>
                </div>`
                )
                .join("")}
            </div>`
          : ""
      }

      <div class="workspace-grid" style="margin-top: 28px;">
        <div class="surface-panel">
          <h2>Tonight's full song pot</h2>
          <table class="tracklist-table">
            <thead>
              <tr>
                <th>Song</th>
                <th>Picked by</th>
                <th>Spotify</th>
              </tr>
            </thead>
            <tbody>
              ${state.roundHistory
                .map((r) => {
                  const owner = getPlayerById(state, r.ownerId);
                  const url = buildSpotifyOpenUrl(r);
                  return `
                  <tr>
                    <td>
                      <strong>${esc(r.title)}</strong><br />
                      <span class="small-note">${esc(r.artist)}</span>
                    </td>
                    <td>${esc(owner?.name || "Unknown")}</td>
                    <td><a href="${esc(url)}" target="_blank" rel="noopener">Open</a></td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>

        <aside class="surface-panel" style="display: flex; flex-direction: column; gap: 14px;">
          <h2>Keep tonight's playlist</h2>
          <p class="small-note">Turn every track pulled from tonight's pot into a real Spotify playlist for the club.</p>

          ${
            runtime.spotifyConnected
              ? `<button type="button" class="btn-primary btn-block" id="btn-final-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                  ${runtime.playlistBusy ? "Creating Spotify playlist..." : "Save as Spotify playlist"}
                </button>`
              : `<button type="button" class="btn-primary btn-block" id="btn-final-connect-spotify">
                  Connect Spotify &amp; save playlist
                </button>`
          }

          ${
            state.lastPlaylistUrl
              ? `<a class="btn-secondary btn-block" href="${esc(state.lastPlaylistUrl)}" target="_blank" rel="noopener">Open saved Spotify playlist</a>`
              : ""
          }

          <button type="button" class="btn-secondary btn-block" id="btn-copy-tracklist">Copy tracklist text</button>

          <div style="padding-top: 14px; border-top: 1px solid var(--border);">
            <button type="button" class="btn-secondary btn-block" id="btn-play-rematch">Play again with same club</button>
          </div>
        </aside>
      </div>
    </section>
  `;

  document.getElementById("btn-final-export-playlist")?.addEventListener("click", handleCreatePlaylist);
  document.getElementById("btn-final-connect-spotify")?.addEventListener("click", openSpotifyModal);

  document.getElementById("btn-copy-tracklist")?.addEventListener("click", async () => {
    const lines = state.roundHistory.map((r, i) => {
      const owner = getPlayerById(state, r.ownerId);
      return `${i + 1}. ${r.title} - ${r.artist} (picked by ${owner?.name || "Unknown"}) ${buildSpotifyOpenUrl(r)}`;
    });
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showToast("Tracklist copied to clipboard.", "success");
    } catch {
      showToast("Could not copy automatically.", "error");
    }
  });

  document.getElementById("btn-play-rematch")?.addEventListener("click", async () => {
    resetForRematch(state);
    saveGameState(state);
    if (state.mode === "room" && state.roomCode) {
      await pushHostStateToRoom({ clearVotes: true, clearSubmissions: true }).catch(() => {});
    }
    render();
  });
}

/* ==========================================================================
   Phone Client View (?join=ROOMCODE on Club Wi-Fi)
   ========================================================================== */

function startPhonePolling() {
  if (runtime.phonePollTimer) window.clearInterval(runtime.phonePollTimer);
  const poll = async () => {
    if (!runtime.phoneRoomCode || !runtime.phonePlayerId) return;
    try {
      const view = await fetchPlayerRoomView(runtime.phoneRoomCode, runtime.phonePlayerId);
      const prevVersion = runtime.phoneRoomView?.version;
      runtime.phoneRoomView = view;
      if (view.mySlips && runtime.phoneDraftSlips.length === 0 && view.mySlips.length > 0) {
        runtime.phoneDraftSlips = [...view.mySlips];
      }
      if (prevVersion !== view.version) {
        renderPhoneClient();
      }
    } catch {
      // Retry cleanly
    }
  };
  poll();
  runtime.phonePollTimer = window.setInterval(poll, 1500);
}

function renderPhoneClient() {
  // Step 1: Join with player name
  if (!runtime.phonePlayerId) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <h1>Join room ${esc(runtime.phoneRoomCode)}</h1>
        <p>Enter your name to secretly drop your songs into the club pot and vote from your phone.</p>
        <form id="phone-join-form" style="display: flex; flex-direction: column; gap: 12px; max-width: 340px; margin: 0 auto;">
          <input type="text" id="phone-name-input" class="text-input" placeholder="Your name" maxlength="28" required autocomplete="off" />
          <button type="submit" class="btn-primary btn-block">Join the club</button>
        </form>
      </section>
    `;

    document.getElementById("phone-join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("phone-name-input").value.trim();
      const color = PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)];
      try {
        const res = await joinClubRoomAsPlayer(runtime.phoneRoomCode, { name, color });
        runtime.phonePlayerId = res.player.id;
        runtime.phonePlayerName = res.player.name;
        runtime.phoneRoomView = res.room;
        sessionStorage.setItem("songpot_phone_pid", res.player.id);
        sessionStorage.setItem("songpot_phone_name", res.player.name);
        startPhonePolling();
        renderPhoneClient();
      } catch (err) {
        showToast(err.message || "Could not join room.", "error");
      }
    });
    return;
  }

  const room = runtime.phoneRoomView;
  if (!room) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <h2>Connecting to room ${esc(runtime.phoneRoomCode)}...</h2>
        <p class="small-note">Hold tight while we sync with the host screen.</p>
      </section>
    `;
    return;
  }

  // Phone: Collect slips phase
  if (room.phase === "lobby" || room.phase === "collect") {
    const needed = room.songsPerPlayer || 2;
    const mySlips = runtime.phoneDraftSlips;
    const remaining = Math.max(0, needed - mySlips.length);

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        <h2>Hi ${esc(runtime.phonePlayerName)}, fill the pot</h2>
        <p class="small-note">
          ${remaining > 0 ? `Drop ${remaining} more ${remaining === 1 ? "song" : "songs"} secretly into the pot.` : "You're all set! Watch the host screen for Round 1."}
        </p>

        ${
          remaining > 0
            ? `
          <form class="input-row" id="phone-search-form" style="margin-top: 14px;">
            <input type="text" id="phone-search-input" class="text-input" placeholder="Search song or paste Spotify link" value="${esc(runtime.searchQuery)}" />
            <button type="submit" class="btn-secondary">${runtime.searchLoading ? "..." : "Search"}</button>
          </form>
          ${renderSearchResultsHtml()}
          <form id="phone-manual-form" style="margin-top: 14px; display: flex; flex-direction: column; gap: 10px;">
            <input type="text" id="phone-manual-title" class="text-input" placeholder="Or type song title" />
            <input type="text" id="phone-manual-artist" class="text-input" placeholder="Artist name" />
            <button type="submit" class="btn-secondary">Drop manual slip</button>
          </form>`
            : ""
        }

        <ul class="my-slips-list" style="margin-top: 18px;">
          ${mySlips
            .map(
              (s, i) => `
            <li class="my-slip-row">
              <div>
                <strong>${esc(s.title)}</strong>
                <span>${esc(s.artist)}</span>
              </div>
              <button type="button" class="btn-danger-link" data-phone-remove="${i}">Remove</button>
            </li>`
            )
            .join("")}
        </ul>
      </section>
    `;

    const syncDraft = async () => {
      try {
        const res = await submitPlayerSlips(runtime.phoneRoomCode, runtime.phonePlayerId, runtime.phoneDraftSlips);
        runtime.phoneRoomView = res.room;
        renderPhoneClient();
      } catch (err) {
        showToast(err.message || "Sync failed.", "error");
      }
    };

    document.getElementById("phone-search-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const q = document.getElementById("phone-search-input").value.trim();
      runtime.searchQuery = q;
      if (!q) return;
      runtime.searchLoading = true;
      renderPhoneClient();
      runtime.searchResults = await searchTracksUnified(q, false);
      runtime.searchLoading = false;
      renderPhoneClient();
    });

    dom.main.querySelectorAll("[data-pick-track]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const t = runtime.searchResults[Number(btn.dataset.pickTrack)];
        if (!t) return;
        runtime.phoneDraftSlips.push(t);
        runtime.searchResults = [];
        runtime.searchQuery = "";
        await syncDraft();
      });
    });

    document.getElementById("phone-manual-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = document.getElementById("phone-manual-title").value.trim();
      const artist = document.getElementById("phone-manual-artist").value.trim();
      if (!title || !artist) return;
      runtime.phoneDraftSlips.push({ title, artist });
      await syncDraft();
    });

    dom.main.querySelectorAll("[data-phone-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        runtime.phoneDraftSlips.splice(Number(btn.dataset.phoneRemove), 1);
        await syncDraft();
      });
    });
    return;
  }

  // Phone: Round playing / voting
  const round = room.currentRound;
  if (room.phase === "round" && round) {
    if (!round.slipDrawn) {
      dom.main.innerHTML = `
        <section class="handoff-stage">
          <h2>Round ${round.roundNumber} of ${round.totalRounds}</h2>
          <p>The pot is with <strong>${esc(round.drawerName)}</strong>. Waiting for them to pull a slip...</p>
        </section>
      `;
      return;
    }

    if (round.revealed) {
      dom.main.innerHTML = `
        <section class="handoff-stage">
          <p class="small-note">Round ${round.roundNumber} reveal</p>
          <h1>${esc(round.ownerName)}</h1>
          <p>put <strong>${esc(round.title)}</strong> by ${esc(round.artist)} in the pot. Your score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong>.</p>
        </section>
      `;
      return;
    }

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        <p class="small-note">Round ${round.roundNumber} of ${round.totalRounds}</p>
        <h2>${esc(round.title)}</h2>
        <p class="small-note" style="margin-bottom: 14px;">${esc(round.artist)}</p>
        ${
          round.isMySong
            ? `<div class="notice-banner is-success">This is your song. Pick anyone as a bluff so nobody notices!</div>`
            : `<p>Who put this song in the pot?</p>`
        }
        <div class="suspect-grid">
          ${room.players
            .map(
              (p) => `
            <button type="button" class="suspect-btn ${room.myVote === p.id ? "is-selected" : ""}" data-phone-vote="${esc(p.id)}">
              <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
              <span class="player-name">${esc(p.name)}</span>
            </button>`
            )
            .join("")}
        </div>
        ${room.myVote ? `<p class="small-note" style="margin-top: 14px; color: var(--accent);">Vote locked in! Waiting for the reveal.</p>` : ""}
      </section>
    `;

    dom.main.querySelectorAll("[data-phone-vote]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await submitPlayerVote(runtime.phoneRoomCode, runtime.phonePlayerId, btn.dataset.phoneVote);
          runtime.phoneRoomView = res.room;
          renderPhoneClient();
        } catch (err) {
          showToast(err.message || "Could not send vote.", "error");
        }
      });
    });
    return;
  }

  // Phone: Pot ready / Finished waiting view
  dom.main.innerHTML = `
    <section class="handoff-stage">
      <h2>${room.phase === "finished" ? "Game complete!" : "Pot shuffled & ready"}</h2>
      <p>${room.phase === "finished" ? `Check the host screen for the final podium! Your final score: ${room.scores?.[runtime.phonePlayerId] || 0}.` : "Watch the host screen as the first slip gets pulled."}</p>
    </section>
  `;
}

init();
