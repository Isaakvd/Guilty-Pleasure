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
  finalizeAndShufflePot,
  getCurrentSlip,
  getInitials,
  getPlayerById,
  getSlipsByPlayer,
  getSortedLeaderboard,
  loadSavedGameState,
  markSlipAddedToPlaylist,
  removePlayer,
  removeSlipFromPot,
  resetForRematch,
  revealCurrentRound,
  saveGameState,
  startCollectionPhase,
  uid,
} from "./game-state.js";
import {
  addSlipToSpotifyPlaylist,
  beginSpotifyLogin,
  buildSpotifyAppDeepLink,
  buildSpotifyEmbedUrl,
  buildSpotifyOpenUrl,
  clearSpotifySession,
  createEmptySpotifyPlaylist,
  createSpotifyPlaylistFromSlips,
  getCustomClientIdOverride,
  getLoopbackUrl,
  getRedirectUri,
  getSavedClientId,
  getSpotifyDevices,
  getSpotifyProfile,
  getUserSpotifyPlaylists,
  getValidAccessToken,
  handleSpotifyCallbackIfPresent,
  isFileProtocol,
  isUsingLocalhostInsteadOfLoopback,
  pauseOnSpotifyDevice,
  playOnSpotifyDevice,
  resolveSlipSpotifyTrack,
  searchFallbackCatalog,
  searchTracksUnified,
} from "./spotify.js";
import {
  KahootRoomHost,
  KahootRoomPlayer,
  buildJoinUrl,
  fetchServerInfo,
  formatPinDisplay,
  normalizePin,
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
   Persistent Phone Session Storage (survives accidental page refreshes)
   ========================================================================== */

const STORAGE_PHONE_SESSION = "guilty_tracker_phone_session_v1";

function savePhoneSession(data) {
  try {
    localStorage.setItem(STORAGE_PHONE_SESSION, JSON.stringify(data));
  } catch {
    // Ignore
  }
}

function loadPhoneSession() {
  try {
    const raw = localStorage.getItem(STORAGE_PHONE_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.pin) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearPhoneSession() {
  localStorage.removeItem(STORAGE_PHONE_SESSION);
}

/* ==========================================================================
   Runtime State
   ========================================================================== */

let state = loadSavedGameState() || createInitialState();

const runtime = {
  serverInfo: null,
  spotifyConnected: false,
  spotifyProfile: null,
  spotifyDevices: [],
  spotifyPlaylists: [],
  spotifyPlaylistsError: "",
  selectedDeviceId: "",
  spotifyPlaying: false,
  spotifyAuthBusy: false,
  addingSlipToPlaylist: false,
  searchResults: [],
  searchLoading: false,
  searchQuery: "",
  manualEntryOpen: false,
  playlistBusy: false,
  // Audio preview auto-player
  previewAudioEl: null,
  previewPlayingSlipId: null,
  // Refresh / leave protection
  allowUnload: false,
  // Lobby role toggle: "host" | "join"
  lobbyView: "host",
  roomOpening: false,
  roomTransport: "",
  roomHost: null,
  localHostPollTimer: null,
  // Phone / PIN player mode
  isPhoneClient: false,
  phoneRoomPin: "",
  phoneJoining: false,
  phoneDisconnected: false,
  phonePlayerId: "",
  phonePlayerName: "",
  phoneRoomView: null,
  phoneDraftSlips: [],
  phoneClient: null,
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
   Utilities & Refresh Protection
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
  }, 3800);
}

function isActiveGameSession() {
  if (runtime.allowUnload) return false;
  if (runtime.isPhoneClient && (runtime.phoneRoomView || runtime.phoneJoining)) return true;
  if (!runtime.isPhoneClient && state.phase !== "lobby" && state.phase !== "finished") return true;
  return false;
}

// Warn before refreshing or closing the tab during an active game
window.addEventListener("beforeunload", (e) => {
  if (!isActiveGameSession()) return;
  e.preventDefault();
  e.returnValue = "A Guilty Tracker game is in progress. Are you sure you want to leave?";
});

function stopPreviewAudio() {
  if (runtime.previewAudioEl) {
    try {
      runtime.previewAudioEl.pause();
      runtime.previewAudioEl.currentTime = 0;
    } catch {
      // Ignore
    }
    runtime.previewAudioEl = null;
  }
  runtime.previewPlayingSlipId = null;
}

function persistAndRender({ clearVotes = false, clearSubmissions = false } = {}) {
  saveGameState(state);
  render();
  if (state.mode === "room" && runtime.roomHost && state.roomCode) {
    runtime.roomHost.broadcastState();
    syncHostMirrorToLocal({ clearVotes, clearSubmissions }).catch(() => {});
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

  const inPlayerJoinMode = runtime.isPhoneClient || (state.phase === "lobby" && runtime.lobbyView === "join");
  dom.phaseNav.classList.toggle("hidden", inPlayerJoinMode);

  if (runtime.isPhoneClient && runtime.phoneRoomView) {
    dom.btnResetGame.textContent = "Leave room";
    dom.btnResetGame.classList.remove("hidden");
  } else {
    dom.btnResetGame.textContent = "New night";
    dom.btnResetGame.classList.toggle("hidden", runtime.isPhoneClient || state.phase === "lobby");
  }

  dom.phaseNav.querySelectorAll(".phase-item").forEach((item) => {
    const idx = phaseOrder.indexOf(item.dataset.phase);
    item.classList.toggle("is-active", idx === activeIdx);
    item.classList.toggle("is-done", idx < activeIdx);
  });
}

/* ==========================================================================
   Initialization (with Automatic Session Recovery on Refresh!)
   ========================================================================== */

async function init() {
  updateMuteUi();
  updateSpotifyButtonUi();

  // 1) Check if opened via QR code (?pin=482917 or legacy ?join=ABCD)
  const params = new URLSearchParams(window.location.search);
  const urlPin = normalizePin(params.get("pin") || params.get("join") || "");
  const savedPhone = loadPhoneSession();

  if (urlPin) {
    runtime.isPhoneClient = true;
    runtime.phoneRoomPin = urlPin;
    dom.btnOpenSpotify.classList.add("hidden");
    // If they refreshed while already joined to this exact PIN, reconnect automatically!
    if (savedPhone && savedPhone.pin === urlPin && savedPhone.playerName) {
      runtime.phonePlayerId = savedPhone.playerId || "";
      runtime.phonePlayerName = savedPhone.playerName;
      runtime.phoneDraftSlips = Array.isArray(savedPhone.draftSlips) ? savedPhone.draftSlips : [];
      render();
      await connectAsPhonePlayer(urlPin, savedPhone.playerName, { silent: true });
      return;
    }
    if (savedPhone?.playerName) {
      runtime.phonePlayerName = savedPhone.playerName;
    }
    render();
    return;
  }

  // 2) If a phone player accidentally refreshed without ?pin in URL, auto-restore them back into their room!
  //    (Never hijack a tab explicitly marked as the host tab when testing two tabs in one browser.)
  if (savedPhone && savedPhone.pin && savedPhone.playerName && sessionStorage.getItem("guilty_tracker_tab_role") !== "host") {
    runtime.isPhoneClient = true;
    runtime.phoneRoomPin = savedPhone.pin;
    runtime.phonePlayerId = savedPhone.playerId || "";
    runtime.phonePlayerName = savedPhone.playerName;
    runtime.phoneDraftSlips = Array.isArray(savedPhone.draftSlips) ? savedPhone.draftSlips : [];
    dom.btnOpenSpotify.classList.add("hidden");
    render();
    await connectAsPhonePlayer(savedPhone.pin, savedPhone.playerName, { silent: true });
    return;
  }

  // 3) Host mode startup
  runtime.serverInfo = await fetchServerInfo();

  const cb = await handleSpotifyCallbackIfPresent();
  if (cb.handled) {
    if (cb.ok) {
      showToast("Connected to Spotify.", "success");
    } else {
      showToast(cb.error || "Spotify sign-in failed.", "error");
    }
  }

  await refreshSpotifyConnection();

  // If the host refreshed mid-game while running a Phone Room, automatically re-open the same 6-digit PIN!
  if (state.mode === "room" && state.roomCode && state.phase !== "lobby" && state.phase !== "finished") {
    render();
    await openKahootHostRoom({ preferredPin: state.roomCode, keepPhase: true });
    return;
  }

  render();
}

async function refreshSpotifyConnection() {
  const token = await getValidAccessToken();
  if (!token) {
    runtime.spotifyConnected = false;
    runtime.spotifyProfile = null;
    runtime.spotifyDevices = [];
    runtime.spotifyPlaylists = [];
    updateSpotifyButtonUi();
    return;
  }
  try {
    const profile = await getSpotifyProfile();
    runtime.spotifyConnected = true;
    runtime.spotifyProfile = profile;
    await Promise.all([refreshSpotifyDevices(), refreshSpotifyPlaylists()]);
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

async function refreshSpotifyPlaylists() {
  if (!runtime.spotifyConnected) return;
  runtime.spotifyPlaylistsError = "";
  try {
    const list = await getUserSpotifyPlaylists();
    runtime.spotifyPlaylists = list;
  } catch (err) {
    runtime.spotifyPlaylists = [];
    if (err?.status === 403) {
      runtime.spotifyPlaylistsError = "Reconnect Spotify once to load your existing playlists.";
    }
  }
}

/* ==========================================================================
   Instant Auto-Playback + Instant Playlist Add
   ========================================================================== */

async function autoPlayAndTrackSlip(slip) {
  if (!slip) return;
  stopPreviewAudio();
  runtime.spotifyPlaying = false;

  // 1) Auto-add to active Spotify playlist immediately if configured
  if (
    runtime.spotifyConnected &&
    state.activePlaylistId &&
    state.autoAddToPlaylist &&
    !(state.addedToPlaylistSlipIds || []).includes(slip.id)
  ) {
    addSlipImmediatelyToPlaylist(slip, { silent: true }).catch(() => {});
  }

  // 2) If Spotify is connected, immediately start playback on the host's Spotify Connect speaker!
  if (runtime.spotifyConnected) {
    try {
      const resolved = await resolveSlipSpotifyTrack(slip);
      if (resolved?.spotifyUri) {
        slip.spotifyUri = resolved.spotifyUri;
        if (resolved.spotifyId) slip.spotifyId = resolved.spotifyId;
        if (resolved.spotifyUrl) slip.spotifyUrl = resolved.spotifyUrl;
        if (!slip.artwork && resolved.artwork) slip.artwork = resolved.artwork;
        if (!slip.previewUrl && resolved.previewUrl) slip.previewUrl = resolved.previewUrl;
        saveGameState(state);

        await refreshSpotifyDevices();
        await playOnSpotifyDevice(resolved.spotifyUri, runtime.selectedDeviceId);
        runtime.spotifyPlaying = true;
        render();
        return;
      }
    } catch {
      // Fall through cleanly to instant audio preview playback if no active Premium speaker
    }
  }

  // 3) Instant audio preview playback (auto-fetches preview from catalog if missing!)
  let previewUrl = slip.previewUrl;
  if (!previewUrl) {
    try {
      const matches = await searchFallbackCatalog(`${slip.title} ${slip.artist}`);
      if (matches.length > 0) {
        if (matches[0].previewUrl) {
          slip.previewUrl = matches[0].previewUrl;
          previewUrl = matches[0].previewUrl;
        }
        if (!slip.artwork && matches[0].artwork) {
          slip.artwork = matches[0].artwork;
        }
        saveGameState(state);
        render();
      }
    } catch {
      // Ignore network fallback failure
    }
  }

  if (previewUrl) {
    startPreviewAudio(slip.id, previewUrl);
  }
}

function startPreviewAudio(slipId, url) {
  stopPreviewAudio();
  // Prefer the visible <audio id="stage-preview-audio"> if rendered in the DOM
  const existingEl = document.getElementById("stage-preview-audio");
  const audio = existingEl || new Audio(url);
  if (existingEl && existingEl.src !== url) {
    existingEl.src = url;
  }
  runtime.previewAudioEl = audio;
  runtime.previewPlayingSlipId = slipId;

  audio.play().catch(() => {
    // Browser blocked autoplay without gesture; user can tap Play on the audio bar
  });
}

async function addSlipImmediatelyToPlaylist(slip, { silent = false } = {}) {
  if (!runtime.spotifyConnected) {
    openSpotifyModal();
    return;
  }
  if (!slip) return;

  runtime.addingSlipToPlaylist = true;
  if (!silent) render();

  try {
    // If host hasn't chosen a playlist yet, create one on the spot!
    if (!state.activePlaylistId) {
      const dateLabel = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const created = await createEmptySpotifyPlaylist({
        name: `Guilty Tracker (${dateLabel})`,
        description: `Tracks from tonight's Guilty Tracker game with ${state.players.map((p) => p.name).join(", ")}.`,
        isPublic: false,
      });
      state.activePlaylistId = created.id;
      state.activePlaylistName = created.name;
      state.activePlaylistUrl = created.url;
      state.lastPlaylistUrl = created.url;
      runtime.spotifyPlaylists = [created, ...runtime.spotifyPlaylists];
    }

    const resolved = await addSlipToSpotifyPlaylist(state.activePlaylistId, slip);
    if (resolved?.spotifyUri) slip.spotifyUri = resolved.spotifyUri;
    if (resolved?.spotifyId) slip.spotifyId = resolved.spotifyId;
    if (resolved?.spotifyUrl) slip.spotifyUrl = resolved.spotifyUrl;
    if (!slip.artwork && resolved?.artwork) slip.artwork = resolved.artwork;

    markSlipAddedToPlaylist(state, slip.id);
    saveGameState(state);
    showToast(`Added "${slip.title}" to ${state.activePlaylistName || "Spotify playlist"}.`, "success");
  } catch (err) {
    if (!silent) {
      showToast(err.message || "Could not add song to Spotify playlist.", "error");
    }
  } finally {
    runtime.addingSlipToPlaylist = false;
    render();
  }
}

/* ==========================================================================
   Topbar & Modal Global Listeners
   ========================================================================== */

dom.btnBrandHome.addEventListener("click", () => {
  if (runtime.isPhoneClient) {
    if (window.confirm("Are you sure you want to leave this Guilty Tracker room?")) {
      leavePhoneRoom();
    }
    return;
  }
  if (state.phase === "lobby") {
    runtime.lobbyView = "host";
    render();
    return;
  }
  if (window.confirm("Are you sure you want to leave the current game and return to setup?")) {
    stopPreviewAudio();
    closeHostRoom();
    resetForRematch(state);
    state.roomCode = null;
    persistAndRender();
  }
});

dom.btnResetGame.addEventListener("click", () => {
  if (runtime.isPhoneClient) {
    if (window.confirm("Are you sure you want to leave this room?")) {
      leavePhoneRoom();
    }
    return;
  }
  if (window.confirm("Are you sure you want to end this game and start a brand new night?")) {
    stopPreviewAudio();
    closeHostRoom();
    clearSavedGameState();
    state = createInitialState();
    runtime.lobbyView = "host";
    render();
    showToast("Ready for a fresh Guilty Tracker night.");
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
   Spotify Modal (Popup Callback + Device Picker + Target Playlist Selector)
   ========================================================================== */

function openSpotifyModal() {
  renderSpotifyModalBody();
  dom.spotifyModal.classList.remove("hidden");
}

function closeSpotifyModal() {
  dom.spotifyModal.classList.add("hidden");
}

function renderPlaylistSelectorHtml(selectId = "target-playlist-select") {
  const options = runtime.spotifyPlaylists
    .map(
      (pl) =>
        `<option value="${esc(pl.id)}" ${pl.id === state.activePlaylistId ? "selected" : ""}>${esc(pl.name)}</option>`
    )
    .join("");

  return `
    <div class="playlist-inline-bar">
      <select class="select-input" id="${esc(selectId)}" aria-label="Target Spotify playlist">
        <option value="">Create new playlist automatically</option>
        ${options}
      </select>
      <button type="button" class="btn-secondary" data-create-new-playlist style="min-height: 38px; padding: 0 14px;">+ New playlist</button>
    </div>
    ${runtime.spotifyPlaylistsError ? `<p class="small-note" style="margin-top: 6px; color: var(--coral);">${esc(runtime.spotifyPlaylistsError)}</p>` : ""}
  `;
}

function wirePlaylistSelector(root, selectId = "target-playlist-select") {
  root.querySelector(`#${selectId}`)?.addEventListener("change", (e) => {
    const id = e.target.value;
    const found = runtime.spotifyPlaylists.find((p) => p.id === id);
    state.activePlaylistId = found ? found.id : "";
    state.activePlaylistName = found ? found.name : "";
    state.activePlaylistUrl = found ? found.url : "";
    saveGameState(state);
    render();
    if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();
  });

  root.querySelector("[data-create-new-playlist]")?.addEventListener("click", async () => {
    const defaultName = `Guilty Tracker (${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })})`;
    const customName = window.prompt("New Spotify playlist name:", defaultName);
    if (!customName || !customName.trim()) return;
    try {
      const created = await createEmptySpotifyPlaylist({
        name: customName.trim(),
        description: "Songs played during Guilty Tracker.",
        isPublic: false,
      });
      runtime.spotifyPlaylists = [created, ...runtime.spotifyPlaylists];
      state.activePlaylistId = created.id;
      state.activePlaylistName = created.name;
      state.activePlaylistUrl = created.url;
      state.lastPlaylistUrl = created.url;
      saveGameState(state);
      showToast(`Playlist "${created.name}" created and selected!`, "success");
      render();
      if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();
    } catch (err) {
      showToast(err.message || "Could not create Spotify playlist.", "error");
    }
  });
}

function renderSpotifyModalBody() {
  const customOverride = getCustomClientIdOverride();
  const redirectUri = getRedirectUri();
  const onLocalhost = isUsingLocalhostInsteadOfLoopback();
  const onFile = isFileProtocol();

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
        <p class="small-note">Songs play automatically on your chosen Spotify speaker the moment you start a round.</p>
        <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 10px;">
          ${devicesHtml}
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn-secondary" id="btn-refresh-devices">Refresh devices</button>
            <button type="button" class="btn-danger-link" id="btn-disconnect-spotify">Disconnect Spotify</button>
          </div>
        </div>
      </div>

      <div class="section-block">
        <h3>Live Spotify playlist</h3>
        <p class="small-note" style="margin-bottom: 10px;">Pick an existing playlist or create a new one so songs can be added immediately.</p>
        ${renderPlaylistSelectorHtml("modal-playlist-select")}
        <label class="switch-row" style="margin-top: 12px;">
          <span class="switch-copy">
            <span class="switch-title">Auto-add songs as they play</span>
            <span class="switch-desc">Each song is added immediately when its round starts.</span>
          </span>
          <input type="checkbox" class="switch-input" id="modal-toggle-autoadd" ${state.autoAddToPlaylist ? "checked" : ""} />
        </label>

        ${
          state.slips.length > 0
            ? `<div style="margin-top: 14px;">
                <button type="button" class="btn-primary btn-block" id="btn-modal-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                  ${
                    runtime.playlistBusy
                      ? "Adding songs to Spotify..."
                      : state.activePlaylistId
                        ? `Add all ${state.slips.length} songs to "${esc(state.activePlaylistName)}"`
                        : `Create playlist with all ${state.slips.length} songs`
                  }
                </button>
              </div>`
            : ""
        }
      </div>
    `;

    dom.spotifyModalBody.querySelector("#modal-device-select")?.addEventListener("change", (e) => {
      runtime.selectedDeviceId = e.target.value;
      render();
    });

    dom.spotifyModalBody.querySelector("#btn-refresh-devices")?.addEventListener("click", async () => {
      await Promise.all([refreshSpotifyDevices(), refreshSpotifyPlaylists()]);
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
      runtime.spotifyPlaylists = [];
      updateSpotifyButtonUi();
      renderSpotifyModalBody();
      render();
      showToast("Disconnected from Spotify.");
    });

    wirePlaylistSelector(dom.spotifyModalBody, "modal-playlist-select");

    dom.spotifyModalBody.querySelector("#modal-toggle-autoadd")?.addEventListener("change", (e) => {
      state.autoAddToPlaylist = e.target.checked;
      saveGameState(state);
      render();
    });

    dom.spotifyModalBody.querySelector("#btn-modal-export-playlist")?.addEventListener("click", handleCreatePlaylist);
    return;
  }

  dom.spotifyModalBody.innerHTML = `
    ${
      onFile
        ? `<div class="notice-banner">
            You opened Guilty Tracker directly from a file folder. Start <strong>python server.py</strong> and open <strong>http://127.0.0.1:8080</strong> (or your GitHub Pages URL) to sign in with Spotify.
          </div>`
        : ""
    }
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
    <p>Sign in with your Spotify account to auto-play tracks on your club speaker, search Spotify directly, and add songs straight to your playlists.</p>

    <div style="margin-top: 18px;">
      <button type="button" class="btn-primary btn-block" id="btn-oneclick-spotify" ${runtime.spotifyAuthBusy || onFile || onLocalhost ? "disabled" : ""}>
        ${runtime.spotifyAuthBusy ? "Waiting for Spotify window..." : "Sign in with Spotify"}
      </button>
    </div>

    <p class="small-note" style="margin-top: 12px;">Players joining by Game PIN do not need to sign in to Spotify.</p>

    <details style="margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border);">
      <summary class="small-note" style="cursor: pointer; font-weight: 600; color: var(--text);">App settings (Redirect URI &amp; custom Client ID)</summary>
      <div style="margin-top: 12px; display: flex; flex-direction: column; gap: 12px;">
        <p class="small-note">Make sure this Redirect URI is saved in your Spotify Developer app:</p>
        <div class="code-copy-box">
          <span id="redirect-uri-text">${esc(redirectUri)}</span>
          <button type="button" class="btn-secondary" id="btn-copy-redirect" style="min-height: 34px; padding: 0 12px;">Copy</button>
        </div>

        <form id="spotify-login-form" style="display: flex; flex-direction: column; gap: 10px;">
          <div class="field">
            <label for="spotify-client-id">Custom Spotify Client ID (optional override)</label>
            <input type="text" id="spotify-client-id" class="text-input" placeholder="Using built-in club Client ID" value="${esc(customOverride)}" autocomplete="off" />
          </div>
          <button type="submit" class="btn-secondary" ${runtime.spotifyAuthBusy || onFile || onLocalhost ? "disabled" : ""}>Save &amp; sign in with custom ID</button>
        </form>
      </div>
    </details>
  `;

  dom.spotifyModalBody.querySelector("#btn-copy-redirect")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(redirectUri);
      showToast("Redirect URI copied.", "success");
    } catch {
      showToast("Select and copy the URI manually.", "error");
    }
  });

  const runSpotifyAuth = async (overrideId = "") => {
    runtime.spotifyAuthBusy = true;
    renderSpotifyModalBody();
    try {
      const res = await beginSpotifyLogin(overrideId);
      if (res?.ok) {
        await refreshSpotifyConnection();
        showToast("Connected to Spotify!", "success");
        render();
      }
    } catch (err) {
      showToast(err.message || "Could not complete Spotify sign-in.", "error");
    } finally {
      runtime.spotifyAuthBusy = false;
      renderSpotifyModalBody();
    }
  };

  dom.spotifyModalBody.querySelector("#btn-oneclick-spotify")?.addEventListener("click", () => {
    runSpotifyAuth("");
  });

  dom.spotifyModalBody.querySelector("#spotify-login-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const id = dom.spotifyModalBody.querySelector("#spotify-client-id").value.trim();
    runSpotifyAuth(id);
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

  // Filter out tracks already added to the target playlist so we don't duplicate
  const toAdd = state.activePlaylistId
    ? slipsInOrder.filter((s) => !(state.addedToPlaylistSlipIds || []).includes(s.id))
    : slipsInOrder;

  if (toAdd.length === 0) {
    showToast("All songs are already in this playlist!", "success");
    if (state.activePlaylistUrl) window.open(state.activePlaylistUrl, "_blank", "noopener");
    return;
  }

  runtime.playlistBusy = true;
  render();
  if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();

  try {
    const dateLabel = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const res = await createSpotifyPlaylistFromSlips(toAdd, {
      name: state.activePlaylistName || `Guilty Tracker (${dateLabel})`,
      description: `Shuffled tracks from Guilty Tracker with ${state.players.map((p) => p.name).join(", ")}.`,
      isPublic: false,
      existingPlaylistId: state.activePlaylistId || "",
    });
    state.activePlaylistId = res.id;
    state.activePlaylistName = res.name;
    state.activePlaylistUrl = res.url;
    state.lastPlaylistUrl = res.url;
    for (const s of toAdd) markSlipAddedToPlaylist(state, s.id);
    saveGameState(state);
    showToast(
      `Added ${res.addedCount} track${res.addedCount === 1 ? "" : "s"} to "${res.name}".`,
      "success"
    );
    window.open(res.url, "_blank", "noopener");
  } catch (err) {
    showToast(err.message || "Could not update Spotify playlist.", "error");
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
   Host Kahoot-Style PIN Room Engine (PeerJS + Local Fallback + Same-PIN Recovery)
   ========================================================================== */

function buildSanitizedPlayerView(playerId) {
  const counts = {};
  const mySlips = [];
  for (const s of state.slips) {
    counts[s.playerId] = (counts[s.playerId] || 0) + 1;
    if (s.playerId === playerId) mySlips.push(s);
  }

  let safeRound = null;
  if (state.phase === "round") {
    const slip = getCurrentSlip(state);
    const owner = slip ? getPlayerById(state, slip.playerId) : null;
    if (slip) {
      const revealed = state.roundSubPhase === "reveal";
      const latest = revealed ? state.roundHistory[state.roundHistory.length - 1] : null;
      const myEntry = latest?.voteBreakdown?.find((v) => v.voterId === playerId) || null;
      safeRound = {
        roundNumber: state.roundIndex + 1,
        totalRounds: state.potOrder.length,
        slipDrawn: true,
        revealed,
        isMySong: slip.playerId === playerId,
        ownerId: revealed ? slip.playerId : null,
        ownerName: revealed ? owner?.name || "" : null,
        myGuessCorrect: Boolean(myEntry?.isCorrect),
        sneakyBonusEarned: Boolean(revealed && slip.playerId === playerId && latest?.sneakyAwarded),
        title: revealed || !state.hideTitleUntilReveal ? slip.title : "Mystery track",
        artist: revealed || !state.hideTitleUntilReveal ? slip.artist : "Listen closely",
        artwork: revealed || !state.hideTitleUntilReveal ? slip.artwork || "" : "",
      };
    }
  }

  return {
    code: state.roomCode,
    phase: state.phase,
    songsPerPlayer: state.songsPerPlayer,
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players,
    submissionCounts: counts,
    mySlips,
    currentRound: safeRound,
    myVote: state.currentVotes[playerId] || null,
    voteCount: Object.keys(state.currentVotes).length,
    scores: state.scores,
  };
}

async function openKahootHostRoom({ preferredPin = "", keepPhase = false } = {}) {
  closeHostRoom();
  runtime.roomOpening = true;
  render();

  const host = new KahootRoomHost({
    buildPlayerView: (playerId) => buildSanitizedPlayerView(playerId),
    onPlayerJoin: ({ name, color, playerId }) => {
      const cleanName = String(name || "").trim().slice(0, 28);
      if (!cleanName) return null;

      let existing =
        (playerId && state.players.find((p) => p.id === playerId)) ||
        state.players.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());

      if (!existing) {
        existing = {
          id: uid("p"),
          name: cleanName,
          color: color || PLAYER_COLORS[state.players.length % PLAYER_COLORS.length],
        };
        state.players.push(existing);
        state.scores[existing.id] = state.scores[existing.id] || 0;
        playSlipDrop();
        showToast(`${cleanName} joined the room!`, "success");
      }
      saveGameState(state);
      render();
      return existing;
    },
    onPlayerSubmit: (playerId, slips) => {
      state.slips = state.slips.filter((s) => s.playerId !== playerId);
      for (const s of slips.slice(0, state.songsPerPlayer)) {
        addSlipToPot(state, playerId, s);
      }
      playSlipDrop();
      saveGameState(state);
      render();
    },
    onPlayerVote: (voterId, guessedPlayerId) => {
      if (state.phase === "round" && state.roundSubPhase === "playing") {
        castVote(state, voterId, guessedPlayerId);
        playVoteLock();
        saveGameState(state);
        render();
      }
    },
    onStatusChange: ({ transport }) => {
      runtime.roomTransport = transport;
    },
  });

  try {
    const res = await host.open(state, { preferredPin });
    runtime.roomHost = host;
    runtime.roomTransport = res.transport;
    sessionStorage.setItem("guilty_tracker_tab_role", "host");
    state.roomCode = res.pin;
    if (!keepPhase) {
      state.phase = "collect";
    }
    saveGameState(state);
    startLocalHostMirrorPolling();
    if (keepPhase) {
      showToast(`Restored room PIN ${formatPinDisplay(res.pin)}.`, "success");
    } else {
      showToast(`Room live! Share Game PIN ${formatPinDisplay(res.pin)}.`, "success");
    }
  } catch (err) {
    host.close();
    showToast(err.message || "Could not open room.", "error");
  } finally {
    runtime.roomOpening = false;
    render();
  }
}

async function syncHostMirrorToLocal({ clearVotes = false, clearSubmissions = false } = {}) {
  if (!runtime.roomHost || !state.roomCode) return;
  const slip = state.phase === "round" ? getCurrentSlip(state) : null;
  const owner = slip ? getPlayerById(state, slip.playerId) : null;

  await runtime.roomHost.syncLocalMirror({
    phase: state.phase,
    songsPerPlayer: state.songsPerPlayer,
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players,
    scores: state.scores,
    clearVotes,
    clearSubmissions,
    currentRound:
      state.phase === "round" && slip
        ? {
            roundNumber: state.roundIndex + 1,
            totalRounds: state.potOrder.length,
            slipDrawn: true,
            revealed: state.roundSubPhase === "reveal",
            ownerId: slip.playerId,
            ownerName: owner?.name || "",
            title: slip.title,
            artist: slip.artist,
            artwork: slip.artwork || "",
          }
        : null,
  });
}

function startLocalHostMirrorPolling() {
  if (runtime.localHostPollTimer) window.clearInterval(runtime.localHostPollTimer);
  if (!runtime.serverInfo) return;
  runtime.localHostPollTimer = window.setInterval(async () => {
    if (!runtime.roomHost || state.mode !== "room") return;
    const room = await runtime.roomHost.pollLocalRoom();
    if (!room) return;
    let changed = false;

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

    if (state.phase === "collect" && Array.isArray(room.submissions) && room.submissions.length > 0) {
      const localPids = new Set(room.submissions.map((s) => s.playerId));
      const kept = state.slips.filter((s) => !localPids.has(s.playerId));
      const merged = [...kept, ...room.submissions];
      if (JSON.stringify(merged) !== JSON.stringify(state.slips)) {
        state.slips = merged;
        changed = true;
      }
    }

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
  }, 2000);
}

function closeHostRoom() {
  if (runtime.localHostPollTimer) {
    window.clearInterval(runtime.localHostPollTimer);
    runtime.localHostPollTimer = null;
  }
  if (runtime.roomHost) {
    runtime.roomHost.close();
    runtime.roomHost = null;
  }
  runtime.roomTransport = "";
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
    const spread = shown <= 1 ? 0 : (i / (shown - 1)) * 2 - 1;
    const rot = (spread * 28 + (i % 2 === 0 ? 1 : -1) * 4).toFixed(1);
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
   View 1: Lobby (Host Controls Music OR Join with Kahoot Game PIN)
   ========================================================================== */

function renderLobby() {
  const roleSwitcherHtml = `
    <div class="role-switcher-wrap">
      <div class="segmented" role="radiogroup" aria-label="Host or join game">
        <input type="radio" name="lobbyRole" id="role-host" value="host" ${runtime.lobbyView === "host" ? "checked" : ""} />
        <label for="role-host">Host a club night</label>
        <input type="radio" name="lobbyRole" id="role-join" value="join" ${runtime.lobbyView === "join" ? "checked" : ""} />
        <label for="role-join">Join with Game PIN</label>
      </div>
    </div>
  `;

  if (runtime.lobbyView === "join") {
    dom.main.innerHTML = `
      ${roleSwitcherHtml}
      <section class="handoff-stage" style="margin-top: 8px;">
        <h1>Join Guilty Tracker</h1>
        <p>Enter the 6-digit Game PIN shown on the host screen and your name.</p>

        <form id="lobby-pin-join-form" style="display: flex; flex-direction: column; gap: 14px; max-width: 360px; margin: 0 auto; text-align: left;">
          <div class="field">
            <label for="join-pin-input">Game PIN</label>
            <input type="text" id="join-pin-input" class="text-input pin-input" inputmode="numeric" placeholder="482 917" maxlength="9" value="${esc(formatPinDisplay(runtime.phoneRoomPin))}" autocomplete="off" required />
          </div>

          <div class="field">
            <label for="join-name-input">Your name</label>
            <input type="text" id="join-name-input" class="text-input" placeholder="e.g. Sanne" maxlength="28" value="${esc(runtime.phonePlayerName)}" autocomplete="off" required />
          </div>

          <button type="submit" class="btn-primary btn-block" ${runtime.phoneJoining ? "disabled" : ""}>
            ${runtime.phoneJoining ? "Connecting to room..." : "Join game"}
          </button>
        </form>
      </section>
    `;

    wireLobbyRoleSwitcher();
    document.getElementById("lobby-pin-join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pin = normalizePin(document.getElementById("join-pin-input").value);
      const name = document.getElementById("join-name-input").value.trim();
      await connectAsPhonePlayer(pin, name);
    });
    return;
  }

  const plannedSlips = state.players.length * state.songsPerPlayer;
  const canStart = state.players.length >= 2 || state.mode === "room";

  dom.main.innerHTML = `
    ${roleSwitcherHtml}
    <section class="workspace-grid">
      <div class="surface-panel">
        <div class="lobby-head">
          <h1>Drop your guilty pleasures, guess who picked them</h1>
          <p>Everyone secretly adds songs to the pot. One host controls the music, plays each track immediately, and everyone scores points for guessing whose song it is.</p>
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
              : `<p class="small-note" style="margin-top: 14px;">Add at least 2 players here, or pick Phone room below so everyone joins with a 6-digit Game PIN.</p>`
          }
        </div>

        <div class="section-block">
          <h2>Game setup</h2>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 16px; margin-top: 12px;">
            <div class="field">
              <label>How players join</label>
              <div class="segmented" role="radiogroup" aria-label="Play mode">
                <input type="radio" name="playMode" id="mode-pass" value="pass" ${state.mode === "pass" ? "checked" : ""} />
                <label for="mode-pass">Single device</label>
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
                : state.mode === "room"
                  ? "Host a live Game PIN room"
                  : "Your song pot is empty"
            }
          </div>
          <p class="small-note" style="margin-top: 6px;">
            ${
              state.mode === "room"
                ? "Generates a 6-digit Kahoot-style Game PIN and QR code while you control the music on this host screen."
                : runtime.spotifyConnected
                  ? "Spotify is connected for instant playback and live playlist adding."
                  : "Plays instant previews and Hitster QR codes right away, or connect Spotify above for full playback and live playlist adding."
            }
          </p>
        </div>

        <button type="button" class="btn-primary btn-block" id="btn-start-collect" ${canStart && !runtime.roomOpening ? "" : "disabled"}>
          ${
            runtime.roomOpening
              ? "Opening live room..."
              : state.mode === "room"
                ? "Host room & get Game PIN"
                : "Start filling the pot"
          }
        </button>

        <button type="button" class="text-btn" id="btn-load-demo">
          Try a 4-player demo night
        </button>
      </aside>
    </section>
  `;

  wireLobbyRoleSwitcher();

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
      await openKahootHostRoom();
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
    closeHostRoom();
    state = buildDemoClubState();
    playSlipDrop();
    saveGameState(state);
    render();
    showToast("Loaded a 4-player demo night with 8 shuffled songs.", "success");
  });
}

function wireLobbyRoleSwitcher() {
  dom.main.querySelectorAll('input[name="lobbyRole"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      runtime.lobbyView = e.target.value;
      render();
    });
  });
}

/* ==========================================================================
   View 2: Fill the Pot (Single-Device Entry OR Kahoot PIN Room Lobby)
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

  if (!state.collectPrivacyOpen) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <div class="handoff-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</div>
        <h1>${esc(currentPlayer.name)}'s turn to add songs</h1>
        <p>Player ${state.collectPlayerIndex + 1} of ${state.players.length}. Keep the screen angled away while you drop ${state.songsPerPlayer} secret ${state.songsPerPlayer === 1 ? "song" : "songs"} into the pot.</p>
        <button type="button" class="btn-primary" id="btn-open-turn">I'm ${esc(currentPlayer.name)}, add my songs</button>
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
                  : "All slips dropped. Hide your screen before continuing."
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
              : `Next player: ${esc(state.players[state.collectPlayerIndex + 1].name)}`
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
  const pinFormatted = formatPinDisplay(state.roomCode);
  const joinUrl = buildJoinUrl(state.roomCode, runtime.serverInfo);
  const qrSvg = renderQRSvg(joinUrl, { ariaLabel: `Join Guilty Tracker PIN ${pinFormatted}` });
  const isLocalHost = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost";

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <h1>Join with Game PIN or QR code</h1>
        <p>Players scan the QR code or open Guilty Tracker on their phone, tap <strong>Join with Game PIN</strong>, enter <strong>${esc(pinFormatted)}</strong>, and secretly drop ${state.songsPerPlayer} ${state.songsPerPlayer === 1 ? "song" : "songs"} into the pot.</p>

        ${
          isLocalHost
            ? `<div class="notice-banner" style="margin-top: 14px;">
                Hosting locally on your laptop. For phones on 4G/5G or outside your Wi-Fi, open Guilty Tracker via GitHub Pages / Netlify so everyone joins the same PIN from anywhere.
              </div>`
            : ""
        }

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
              : `<p class="small-note" style="margin-top: 8px;">Waiting for the first player to enter PIN ${esc(pinFormatted)}...</p>`
          }
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        <div class="pin-hero-box">
          <div class="pin-label">Game PIN</div>
          <div class="pin-digits">${esc(pinFormatted)}</div>
          <button type="button" class="text-btn" id="btn-copy-pin" style="margin-top: 6px;">Copy PIN &amp; join link</button>
        </div>

        <div class="qr-large">${qrSvg}</div>
        <p class="small-note" style="word-break: break-all;">${esc(joinUrl)}</p>

        <p class="small-note">${state.slips.length} secret ${state.slips.length === 1 ? "slip" : "slips"} in the pot so far.</p>

        <button type="button" class="btn-primary btn-block" id="btn-seal-room-pot" ${state.players.length < 2 || state.slips.length === 0 ? "disabled" : ""}>
          Seal &amp; shuffle the pot
        </button>
      </aside>
    </section>
  `;

  document.getElementById("btn-copy-pin")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`Join Guilty Tracker! PIN: ${pinFormatted} - ${joinUrl}`);
      showToast("Game PIN and link copied.", "success");
    } catch {
      showToast(`Game PIN: ${pinFormatted}`);
    }
  });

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
   View 3: Pot Ready (1 Host Controls Music + Live Spotify Playlist Selector)
   ========================================================================== */

function renderPotReady() {
  dom.main.innerHTML = `
    <section class="handoff-stage" style="max-width: 640px;">
      ${renderPotVisualHtml(state.potOrder.length)}
      <h1 style="margin-top: 12px;">The pot is shuffled</h1>
      <p>${state.potOrder.length} secret ${state.potOrder.length === 1 ? "song is" : "songs are"} mixed for ${state.players.length} players. As host, you control the music: each song starts playing automatically as soon as its round begins.</p>

      ${
        runtime.spotifyConnected
          ? `<div style="text-align: left; margin: 0 auto 22px; max-width: 480px;">
              <h3 style="margin-bottom: 8px;">Add immediately to Spotify playlist</h3>
              ${renderPlaylistSelectorHtml("pot-ready-playlist-select")}
              <label class="switch-row" style="margin-top: 8px;">
                <span class="switch-copy">
                  <span class="switch-title">Auto-add each song as it plays</span>
                  <span class="switch-desc">Tracks are added one by one so nobody can peek ahead.</span>
                </span>
                <input type="checkbox" class="switch-input" id="pot-toggle-autoadd" ${state.autoAddToPlaylist ? "checked" : ""} />
              </label>
            </div>`
          : ""
      }

      <div style="display: flex; flex-direction: column; gap: 12px; max-width: 380px; margin: 0 auto;">
        <button type="button" class="btn-primary btn-block" id="btn-begin-round-1">
          Play Round 1 immediately
        </button>

        ${
          runtime.spotifyConnected
            ? `<button type="button" class="btn-secondary btn-block" id="btn-pre-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                ${
                  runtime.playlistBusy
                    ? "Adding all songs to Spotify..."
                    : state.activePlaylistId
                      ? `Add all ${state.potOrder.length} songs to "${esc(state.activePlaylistName)}" now`
                      : "Create shuffled Spotify playlist now"
                }
              </button>`
            : `<button type="button" class="text-btn" id="btn-connect-for-playlist">Connect Spotify for full autoplay &amp; live playlist adding</button>`
        }
      </div>
    </section>
  `;

  if (runtime.spotifyConnected) {
    wirePlaylistSelector(dom.main, "pot-ready-playlist-select");
    document.getElementById("pot-toggle-autoadd")?.addEventListener("change", (e) => {
      state.autoAddToPlaylist = e.target.checked;
      saveGameState(state);
    });
  }

  document.getElementById("btn-begin-round-1").addEventListener("click", () => {
    playPaperDraw();
    beginRoundLoop(state);
    persistAndRender({ clearVotes: true });
    const slip = getCurrentSlip(state);
    autoPlayAndTrackSlip(slip);
  });

  document.getElementById("btn-pre-playlist")?.addEventListener("click", handleCreatePlaylist);
  document.getElementById("btn-connect-for-playlist")?.addEventListener("click", openSpotifyModal);
}

/* ==========================================================================
   View 4: Round Loop (1 Host Controls Music -> Instant Autoplay -> Reveal)
   ========================================================================== */

function renderRound() {
  const slip = getCurrentSlip(state);
  if (!slip) {
    stopPreviewAudio();
    state.phase = "finished";
    persistAndRender();
    return;
  }

  // Upgrade any old saved "draw" sub-phase smoothly straight into playing
  if (state.roundSubPhase === "draw") {
    state.roundSubPhase = "playing";
  }

  const pinBadgeText = state.mode === "room" && state.roomCode ? ` · PIN ${formatPinDisplay(state.roomCode)}` : "";

  if (state.roundSubPhase === "playing") {
    renderRoundPlaying(slip, pinBadgeText);
    return;
  }

  renderRoundReveal(slip, pinBadgeText);
}

function renderRoundPlaying(slip, pinBadgeText) {
  const blind = state.hideTitleUntilReveal;
  const spotifyOpenUrl = buildSpotifyOpenUrl(slip);
  const spotifyAppLink = buildSpotifyAppDeepLink(slip);
  const spotifyEmbedUrl = buildSpotifyEmbedUrl(slip);
  const qrSvg = renderQRSvg(spotifyOpenUrl, { ariaLabel: `Open ${slip.title} on Spotify` });
  const votedCount = Object.keys(state.currentVotes).length;
  const isInPlaylist = (state.addedToPlaylistSlipIds || []).includes(slip.id);

  dom.main.innerHTML = `
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; flex-wrap: wrap;">
      <p class="small-note" style="margin: 0;">Round ${state.roundIndex + 1} of ${state.potOrder.length} · Host DJ controls${esc(pinBadgeText)}</p>
      <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
    </div>

    <section class="workspace-grid">
      <div class="surface-panel playback-deck">
        <article class="paper-slip">
          <div class="paper-slip-top">
            ${
              !blind && slip.artwork
                ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />`
                : `<div class="slip-vinyl-placeholder is-spinning" aria-hidden="true"></div>`
            }
            <div class="slip-meta">
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(blind ? "Mystery track" : slip.title)}</h1>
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
            <button type="button" class="btn-secondary" id="btn-instant-add-playlist" ${runtime.addingSlipToPlaylist ? "disabled" : ""}>
              ${
                runtime.addingSlipToPlaylist
                  ? "Adding..."
                  : isInPlaylist
                    ? "In playlist"
                    : state.activePlaylistName
                      ? `+ Add to ${esc(state.activePlaylistName)}`
                      : "+ Add to playlist"
              }
            </button>
            ${
              runtime.spotifyDevices.length > 0
                ? `<select class="select-input" id="stage-device-select" style="width: auto; flex: 1; min-width: 170px;">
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
          slip.previewUrl
            ? `<div>
                <p class="small-note" style="margin-bottom: 6px;">Now playing preview (auto-started)</p>
                <audio id="stage-preview-audio" class="preview-audio" controls autoplay src="${esc(slip.previewUrl)}"></audio>
              </div>`
            : ""
        }

        ${
          spotifyEmbedUrl && !blind
            ? `<iframe class="spotify-embed-frame" src="${esc(spotifyEmbedUrl)}" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="Spotify player"></iframe>`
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

  // Sync audio element reference if already rendered
  const stageAudio = document.getElementById("stage-preview-audio");
  if (stageAudio && runtime.previewPlayingSlipId === slip.id) {
    runtime.previewAudioEl = stageAudio;
  }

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
      const resolved = await resolveSlipSpotifyTrack(slip);
      if (!resolved?.spotifyUri) {
        showToast("Could not find a Spotify track URI. Use the Open in Spotify button below.", "error");
        return;
      }
      slip.spotifyUri = resolved.spotifyUri;
      if (resolved.spotifyId) slip.spotifyId = resolved.spotifyId;
      if (resolved.spotifyUrl) slip.spotifyUrl = resolved.spotifyUrl;
      if (!slip.artwork && resolved.artwork) slip.artwork = resolved.artwork;
      saveGameState(state);

      await refreshSpotifyDevices();
      await playOnSpotifyDevice(resolved.spotifyUri, runtime.selectedDeviceId);
      stopPreviewAudio();
      runtime.spotifyPlaying = true;
      render();
      showToast("Playing on Spotify.", "success");
    } catch (err) {
      showToast(err.message || "Open Spotify on a device first (Premium required for remote play).", "error");
    }
  });

  document.getElementById("btn-spotify-pause")?.addEventListener("click", async () => {
    stopPreviewAudio();
    try {
      await pauseOnSpotifyDevice(runtime.selectedDeviceId);
      runtime.spotifyPlaying = false;
      render();
    } catch (err) {
      showToast(err.message || "Could not pause Spotify.", "error");
    }
  });

  document.getElementById("btn-instant-add-playlist")?.addEventListener("click", () => {
    addSlipImmediatelyToPlaylist(slip);
  });

  wireVotingListeners();

  document.getElementById("btn-reveal-owner")?.addEventListener("click", () => {
    revealCurrentRound(state);
    playRevealChord();
    persistAndRender();
  });
}

function renderVotingAreaHtml(slip) {
  if (state.mode === "room") {
    return `
      <p class="small-note" style="margin-bottom: 12px;">Players are voting on their phones right now. You can also record a vote here if someone's phone locked.</p>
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
          <h3>${esc(voter.name)}'s turn to vote</h3>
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
  const isInPlaylist = (state.addedToPlaylistSlipIds || []).includes(slip.id);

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
          runtime.spotifyConnected
            ? `<div style="margin-top: 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
                <span class="small-note">${isInPlaylist ? `Saved in ${esc(state.activePlaylistName || "Spotify playlist")}` : "Want to keep this track?"}</span>
                <button type="button" class="btn-secondary" id="btn-reveal-add-playlist" style="min-height: 36px; padding: 0 14px;" ${runtime.addingSlipToPlaylist || isInPlaylist ? "disabled" : ""}>
                  ${isInPlaylist ? "In playlist" : runtime.addingSlipToPlaylist ? "Adding..." : "+ Add to playlist"}
                </button>
              </div>`
            : ""
        }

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
                ? `Play next song (Round ${state.roundIndex + 2} of ${state.potOrder.length})`
                : "See final podium"
            }
          </button>
        </div>
      </aside>
    </section>
  `;

  document.getElementById("btn-reveal-add-playlist")?.addEventListener("click", () => {
    addSlipImmediatelyToPlaylist(slip);
  });

  document.getElementById("btn-next-round").addEventListener("click", () => {
    stopPreviewAudio();
    const hasNext = advanceToNextRound(state);
    if (hasNext) {
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      const nextSlip = getCurrentSlip(state);
      autoPlayAndTrackSlip(nextSlip);
    } else {
      persistAndRender();
    }
  });
}

/* ==========================================================================
   View 5: Final Podium & Spotify Playlist Export
   ========================================================================== */

function renderFinished() {
  stopPreviewAudio();
  const board = getSortedLeaderboard(state);
  const winner = board[0];
  const awards = computeClubAwards(state);

  const podiumSlots = [
    board[1] ? { rank: "2nd place", player: board[1], first: false } : null,
    board[0] ? { rank: "Club champion", player: board[0], first: true } : null,
    board[2] ? { rank: "3rd place", player: board[2], first: false } : null,
  ].filter(Boolean);

  dom.main.innerHTML = `
    <section>
      <div style="text-align: center; max-width: 680px; margin: 0 auto 28px;">
        <h1>${esc(winner ? `${winner.name} wins Guilty Tracker` : "Pot empty!")}</h1>
        <p style="margin: 0 auto;">All ${state.roundHistory.length} song slips played and unmasked. Save tonight's songs to a Spotify playlist or jump straight into a rematch.</p>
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
          <p class="small-note">Save every track from tonight into a new or existing Spotify playlist.</p>

          ${runtime.spotifyConnected ? renderPlaylistSelectorHtml("final-playlist-select") : ""}

          ${
            runtime.spotifyConnected
              ? `<button type="button" class="btn-primary btn-block" id="btn-final-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                  ${
                    runtime.playlistBusy
                      ? "Adding to Spotify..."
                      : state.activePlaylistId
                        ? `Sync all songs to "${esc(state.activePlaylistName)}"`
                        : "Save as Spotify playlist"
                  }
                </button>`
              : `<button type="button" class="btn-primary btn-block" id="btn-final-connect-spotify">
                  Connect Spotify &amp; save playlist
                </button>`
          }

          ${
            state.lastPlaylistUrl || state.activePlaylistUrl
              ? `<a class="btn-secondary btn-block" href="${esc(state.activePlaylistUrl || state.lastPlaylistUrl)}" target="_blank" rel="noopener">Open Spotify playlist</a>`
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

  if (runtime.spotifyConnected) {
    wirePlaylistSelector(dom.main, "final-playlist-select");
  }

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

  document.getElementById("btn-play-rematch")?.addEventListener("click", () => {
    resetForRematch(state);
    if (state.mode === "room" && runtime.roomHost) {
      state.phase = "collect";
    }
    persistAndRender({ clearVotes: true, clearSubmissions: true });
  });
}

/* ==========================================================================
   Kahoot Phone Client View (Auto-Reconnecting + Refresh-Safe)
   ========================================================================== */

async function connectAsPhonePlayer(pin, name, { silent = false } = {}) {
  const cleanPin = normalizePin(pin);
  const cleanName = String(name || "").trim().slice(0, 28);
  if (!cleanPin) {
    if (!silent) showToast("Enter the 6-digit Game PIN.", "error");
    return;
  }
  if (!cleanName) {
    if (!silent) showToast("Enter your name.", "error");
    return;
  }

  runtime.phoneJoining = true;
  runtime.phoneRoomPin = cleanPin;
  runtime.phonePlayerName = cleanName;
  render();

  if (runtime.phoneClient) runtime.phoneClient.close();

  const client = new KahootRoomPlayer({
    onStateUpdate: (roomView) => {
      runtime.phoneRoomView = roomView;
      runtime.phoneDisconnected = false;
      if (
        roomView.phase === "collect" &&
        Array.isArray(roomView.mySlips) &&
        roomView.mySlips.length === 0 &&
        runtime.phoneDraftSlips.length > 0 &&
        roomView.submissionCounts &&
        !roomView.submissionCounts[runtime.phonePlayerId]
      ) {
        runtime.phoneDraftSlips = [];
      }
      savePhoneSession({
        pin: cleanPin,
        playerId: runtime.phonePlayerId,
        playerName: runtime.phonePlayerName,
        draftSlips: runtime.phoneDraftSlips,
      });
      render();
    },
    onDisconnect: () => {
      runtime.phoneDisconnected = true;
      render();
    },
    onError: (msg) => {
      showToast(msg, "error");
    },
  });

  try {
    const color = PLAYER_COLORS[Math.floor(Math.random() * PLAYER_COLORS.length)];
    const res = await client.join(cleanPin, {
      name: cleanName,
      color,
      existingPlayerId: runtime.phonePlayerId,
    });
    runtime.phoneClient = client;
    runtime.isPhoneClient = true;
    runtime.phoneDisconnected = false;
    runtime.phonePlayerId = res.player.id;
    runtime.phonePlayerName = res.player.name;
    runtime.phoneRoomView = res.room;
    if (Array.isArray(res.room?.mySlips) && res.room.mySlips.length > 0) {
      runtime.phoneDraftSlips = [...res.room.mySlips];
    }
    savePhoneSession({
      pin: cleanPin,
      playerId: res.player.id,
      playerName: res.player.name,
      draftSlips: runtime.phoneDraftSlips,
    });
    sessionStorage.setItem("guilty_tracker_tab_role", "player");
    dom.btnOpenSpotify.classList.add("hidden");
    if (!silent) {
      showToast(`Joined room ${formatPinDisplay(cleanPin)}!`, "success");
    }
  } catch (err) {
    client.close();
    if (silent) {
      // Room no longer exists after a stale refresh: return cleanly to Join screen
      clearPhoneSession();
      runtime.isPhoneClient = false;
      runtime.phoneRoomView = null;
      runtime.lobbyView = "join";
      dom.btnOpenSpotify.classList.remove("hidden");
      showToast("Previous room ended. Enter a new Game PIN to join.", "error");
    } else {
      showToast(err.message || "Could not join room.", "error");
    }
  } finally {
    runtime.phoneJoining = false;
    render();
  }
}

function leavePhoneRoom() {
  if (runtime.phoneClient) {
    runtime.phoneClient.close();
    runtime.phoneClient = null;
  }
  clearPhoneSession();
  runtime.isPhoneClient = false;
  runtime.phoneRoomView = null;
  runtime.phoneDisconnected = false;
  runtime.phoneDraftSlips = [];
  runtime.lobbyView = "host";
  dom.btnOpenSpotify.classList.remove("hidden");

  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("pin");
  cleanUrl.searchParams.delete("join");
  window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);
  render();
}

function renderPhoneClient() {
  if (!runtime.phoneRoomView) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <div class="pin-hero-box" style="margin-bottom: 20px;">
          <div class="pin-label">Joining Game PIN</div>
          <div class="pin-digits">${esc(formatPinDisplay(runtime.phoneRoomPin))}</div>
        </div>
        <h1>${runtime.phoneJoining ? "Reconnecting..." : "What's your name?"}</h1>
        <p>Join Guilty Tracker to secretly drop your songs into the pot and vote from your phone.</p>
        <form id="phone-join-form" style="display: flex; flex-direction: column; gap: 12px; max-width: 340px; margin: 0 auto;">
          <input type="text" id="phone-name-input" class="text-input" placeholder="Your name" maxlength="28" value="${esc(runtime.phonePlayerName)}" required autocomplete="off" />
          <button type="submit" class="btn-primary btn-block" ${runtime.phoneJoining ? "disabled" : ""}>
            ${runtime.phoneJoining ? "Joining room..." : "Join game"}
          </button>
          <button type="button" class="text-btn" id="btn-cancel-pin-join">Back to home</button>
        </form>
      </section>
    `;

    document.getElementById("phone-join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = document.getElementById("phone-name-input").value.trim();
      await connectAsPhonePlayer(runtime.phoneRoomPin, name);
    });
    document.getElementById("btn-cancel-pin-join")?.addEventListener("click", leavePhoneRoom);
    return;
  }

  const room = runtime.phoneRoomView;
  const reconnectBanner = runtime.phoneDisconnected
    ? `<div class="notice-banner" style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
        <span>Connection paused (phone slept).</span>
        <button type="button" class="btn-secondary" id="btn-phone-reconnect" style="min-height: 34px; padding: 0 12px;">Reconnect</button>
      </div>`
    : "";

  if (room.phase === "lobby" || room.phase === "collect") {
    const needed = room.songsPerPlayer || 2;
    const mySlips = runtime.phoneDraftSlips;
    const remaining = Math.max(0, needed - mySlips.length);

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        <p class="small-note" style="margin-bottom: 4px;">Game PIN ${esc(formatPinDisplay(runtime.phoneRoomPin))}</p>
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

    wirePhoneReconnect();

    const syncDraft = async () => {
      try {
        savePhoneSession({
          pin: runtime.phoneRoomPin,
          playerId: runtime.phonePlayerId,
          playerName: runtime.phonePlayerName,
          draftSlips: runtime.phoneDraftSlips,
        });
        await runtime.phoneClient.submitSlips(runtime.phoneDraftSlips);
        playSlipDrop();
        renderPhoneClient();
      } catch (err) {
        showToast(err.message || "Could not sync slip.", "error");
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

  const round = room.currentRound;
  if (room.phase === "round" && round) {
    if (round.revealed) {
      let verdict = `It was ${round.ownerName}.`;
      if (round.isMySong) {
        verdict = round.sneakyBonusEarned
          ? "Sneaky pick! Nobody guessed you (+1 pt)."
          : "That was your song!";
      } else if (round.myGuessCorrect) {
        verdict = `Spot on! +1 point for guessing ${round.ownerName}.`;
      }

      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Round ${round.roundNumber} reveal</p>
          <h1>${esc(round.ownerName)}</h1>
          <p>${esc(verdict)}</p>
          <p class="small-note"><strong>${esc(round.title)}</strong> by ${esc(round.artist)} · Your score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        <p class="small-note">Round ${round.roundNumber} of ${round.totalRounds}</p>
        <h2>${esc(round.title)}</h2>
        <p class="small-note" style="margin-bottom: 14px;">${esc(round.artist)}</p>
        ${
          round.isMySong
            ? `<div class="notice-banner is-success">This is your song. Tap anyone as a bluff so nobody notices!</div>`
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

    wirePhoneReconnect();

    dom.main.querySelectorAll("[data-phone-vote]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await runtime.phoneClient.submitVote(btn.dataset.phoneVote);
          room.myVote = btn.dataset.phoneVote;
          playVoteLock();
          renderPhoneClient();
        } catch (err) {
          showToast(err.message || "Could not send vote.", "error");
        }
      });
    });
    return;
  }

  dom.main.innerHTML = `
    <section class="handoff-stage">
      ${reconnectBanner}
      <h2>${room.phase === "finished" ? "Game complete!" : "Pot shuffled & ready"}</h2>
      <p>${room.phase === "finished" ? `Check the host screen for the final podium! Your final score: ${room.scores?.[runtime.phonePlayerId] || 0}.` : "Watch the host screen as Round 1 starts playing."}</p>
    </section>
  `;
  wirePhoneReconnect();
}

function wirePhoneReconnect() {
  document.getElementById("btn-phone-reconnect")?.addEventListener("click", async () => {
    await connectAsPhonePlayer(runtime.phoneRoomPin, runtime.phonePlayerName);
  });
}

init();
