import { HITSTER_ERAS, HITSTER_GENRES } from "./music-decks.js";
import {
  fetchMatchHistory,
  fetchProfile,
  getAccountsApiUrl,
  getGoogleClientId,
  isAccountsConfigured,
  isGoogleAuthConfigured,
  loadStoredSession,
  loginWithGoogle,
  loginWithSyncCode,
  logoutAccount,
  recordMatch,
  registerAccount,
  updateProfile,
} from "./accounts-client.js";
import {
  PLAYER_COLORS,
  addPlayer,
  addSlipToPot,
  advanceMrWhiteClueRound,
  advanceMrWhiteListen,
  advanceToNextRound,
  assignMrWhiteRoles,
  banPlayer,
  beginRoundLoop,
  buildDemoForVariant,
  castVote,
  claimMusicBingo,
  clearSavedGameState,
  clearVote,
  computeClubAwards,
  computeGameHighlights,
  computeHitsterRangeAndAnchor,
  computeMrWhiteRoleCounts,
  createInitialState,
  createStarterTimeline,
  ensurePlayerBingoCard,
  ensurePlayerExtras,
  finalizeAndShufflePot,
  finalizeMrWhiteCardGame,
  finalizeMrWhiteScoring,
  getAudioTwistDeckLabel,
  getAudioTwistPool,
  getAudioTwistStyleLabel,
  getBingoPatternLabel,
  getBingoPool,
  getBingoPoolLabel,
  getBingoRequiredItemCount,
  getBingoUniqueSquaresFromPool,
  getCurrentSlip,
  getCurrentTwistRound,
  getDetailedLeaderboard,
  getFilteredHitsterPool,
  getHitsterDeckLabel,
  getInitials,
  getMrWhiteAliveStats,
  getMrWhiteEligibleTargets,
  getMrWhiteRoleLabel,
  getPlayerById,
  getRequiredSlipsPerPlayer,
  getSlipsByPlayer,
  getSortedLeaderboard,
  getTimelineSlots,
  hasPlayerCompletedBingoPattern,
  isClassicMrWhite,
  isHitsterOnlyRound,
  isPlayerBanned,
  loadSavedGameState,
  markSlipAddedToPlaylist,
  needsSongSubmission,
  populateAudioTwistDeck,
  populateHitsterDeck,
  populateRandomHitsterDeck,
  removePlayer,
  removeSlipFromPot,
  resetForRematch,
  resolveMrWhiteLastChanceGuess,
  revealCurrentRound,
  revealMrWhiteVote,
  saveGameState,
  setMrWhiteManualCounts,
  skipMrWhiteTieElimination,
  startCollectionPhase,
  startMrWhiteDiscussion,
  startMrWhiteTieRevote,
  startMrWhiteVoting,
  startMusicBingoGame,
  startNextMrWhiteRound,
  startPromptShowdownGame,
  submitMrWhiteLastChanceGuess,
  tallyMrWhiteEliminationVote,
  toggleBingoMark,
  uid,
  unbanPlayer,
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
  getSpotifyDevices,
  getSpotifyPlaylistMeta,
  getSpotifyPlaylistTracks,
  getSpotifyProfile,
  getUserSpotifyPlaylists,
  getValidAccessToken,
  handleSpotifyCallbackIfPresent,
  isFileProtocol,
  isLikelyReissueTrack,
  isUsingLocalhostInsteadOfLoopback,
  parseSpotifyPlaylistLink,
  pauseOnSpotifyDevice,
  playOnSpotifyDevice,
  resolveBatchOriginalYears,
  resolveSlipSpotifyTrack,
  searchFallbackCatalog,
  searchTracksUnified,
} from "./spotify.js";
import {
  buildYouTubeEmbedUrl,
  buildYouTubeSearchUrl,
  buildYouTubeWatchUrl,
  parseYouTubeVideoId,
} from "./youtube.js";
import {
  KahootRoomHost,
  KahootRoomPlayer,
  buildJoinUrl,
  fetchServerInfo,
  formatPinDisplay,
  normalizePin,
} from "./room-sync.js";
import { renderQRSvg } from "./qr.js";
import { twistEngine } from "./audio-twist.js";
import {
  getNewModeSetupMeta,
  launchAudioTwistPlayback,
  renderAudioTwistRound,
  renderMusicBingoRound,
  renderNewModeSetupOptions,
  renderPhoneNewModeRound,
  renderPromptShowdownRound,
  wireNewModeSetupListeners,
} from "./new-modes.js";
import {
  isMuted,
  playCountdownTick,
  playPaperDraw,
  playRevealChord,
  playRevealSuspense,
  playSlipDrop,
  playTimerEnd,
  playVoteLock,
  setMuted,
} from "./audio-fx.js";

/* ==========================================================================
   Persistent Phone Session Storage (survives accidental refreshes)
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
  spotifyPlaybackState: "idle", // idle | starting | playing | fallback
  spotifyPlaybackSlipId: "",
  spotifyPlaybackError: "",
  playSeq: 0,
  spotifyAuthBusy: false,
  addingSlipToPlaylist: false,
  searchResults: [],
  searchLoading: false,
  searchDoneEmpty: false,
  searchError: "",
  searchQuery: "",
  searchSeq: 0,
  searchDebounceTimer: null,
  manualTitleDraft: "",
  manualArtistDraft: "",
  manualEntryOpen: false,
  playlistBusy: false,
  // Hitster playlist import & original-year resolution
  hitsterPlaylistLoading: false,
  hitsterPlaylistInput: "",
  hitsterCustomTextDraft: "",
  hitsterYearFixing: false,
  // Multi-playlist mixer (Music Bingo & Audio Twist)
  multiPlaylistLoading: false,
  multiPlaylistUrlInput: "",
  multiPlaylistTextDraft: "",
  multiPlaylistNameDraft: "",
  twistStatusMessage: "",
  bingoViewPlayerId: "",
  phoneShowdownSubKey: "",
  handledLocalActionIds: new Set(),
  // Audio preview auto-player
  previewAudioEl: null,
  previewPlayingSlipId: null,
  // Blitz timer ticker
  blitzInterval: null,
  blitzEndBeepedFor: null,
  // Optional auto-reveal countdown when everyone locks in
  autoRevealInterval: null,
  autoRevealRoundKey: null,
  autoRevealEndsAt: 0,
  autoRevealDurationSec: 0,
  autoRevealLastSecShown: null,
  autoRevealCancelledFor: null,
  autoRevealCallback: null,
  lastAutoRevealSeconds: 5,
  // Secret pass-around & phone voting drafts
  secretVoteDraft: { guessedPlayerId: "", yearGuess: 2000, timelineSlot: null, doubleDown: false },
  phoneVoteDraft: { guessedPlayerId: "", yearGuess: 2000, timelineSlot: null, artistGuess: "", titleGuess: "", doubleDown: false, roundKey: "" },
  phoneCardHidden: false,
  phoneGuessDraft: "",
  passPeekPlayerId: "",
  passPeekOpen: false,
  lastHandledGuessStamp: 0,
  // Refresh / leave protection
  allowUnload: false,
  // Top-level screen when in lobby: "join" (Kahoot default!) | "host_modes" | "host_setup"
  lobbyScreen: "join",
  roomOpening: false,
  roomTransport: "",
  roomSignalingConnected: true,
  roomHost: null,
  localHostPollTimer: null,
  cachedQrUrl: "",
  cachedQrSvg: "",
  // Two-stage round reveal state
  revealStage: "standings", // suspense | spotlight | standings
  revealRoundKey: "",
  revealAutoPaused: false,
  revealSuspenseTimer: null,
  revealAutoTimer: null,
  // Host leaderboard & end-of-game view state
  hostShowLeaderboard: true,
  finishedTab: "recap",
  // Compact playlist picker state
  playlistPickerOpen: {},
  playlistCreatingFor: "",
  // Phone / PIN player mode
  isPhoneClient: false,
  phoneRoomPin: "",
  phoneJoining: false,
  phoneJoinStatus: "",
  phoneSyncingSlips: false,
  phoneDisconnected: false,
  phonePlayerId: "",
  phonePlayerName: "",
  phoneRoomView: null,
  phoneDraftSlips: [],
  phoneClient: null,
  phoneHostCmdBusy: false,
  phoneWasCoHost: false,
};

const dom = {
  main: document.getElementById("app-main"),
  phaseNav: document.getElementById("phase-nav"),
  btnBrandHome: document.getElementById("btn-brand-home"),
  btnHeaderHost: document.getElementById("btn-header-host"),
  btnOpenAccount: document.getElementById("btn-open-account"),
  accountAvatarDot: document.getElementById("account-avatar-dot"),
  accountTriggerLabel: document.getElementById("account-trigger-label"),
  accountModal: document.getElementById("account-modal"),
  accountModalBody: document.getElementById("account-modal-body"),
  btnCloseAccount: document.getElementById("btn-close-account"),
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
   Utilities, Refresh Guard & Blitz Timer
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

window.addEventListener("beforeunload", (e) => {
  if (!isActiveGameSession()) return;
  e.preventDefault();
  e.returnValue = "A Guilty Tracker game is in progress. Are you sure you want to leave?";
});

function clearRevealTimers() {
  if (runtime.revealSuspenseTimer) {
    window.clearTimeout(runtime.revealSuspenseTimer);
    runtime.revealSuspenseTimer = null;
  }
  if (runtime.revealAutoTimer) {
    window.clearTimeout(runtime.revealAutoTimer);
    runtime.revealAutoTimer = null;
  }
}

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
  twistEngine.stop();
}

function getBlitzSnapshot(timerSeconds, roundStartedAt) {
  if (!timerSeconds || !roundStartedAt) return null;
  const elapsed = (Date.now() - roundStartedAt) / 1000;
  const remaining = Math.max(0, timerSeconds - elapsed);
  const pct = Math.max(0, Math.min(100, (remaining / timerSeconds) * 100));
  const fastWindow = elapsed <= timerSeconds / 2 && remaining > 0;
  return { remainingSec: Math.ceil(remaining), pct, fastWindow, expired: remaining <= 0 };
}

function renderBlitzBarHtml(timerSeconds, roundStartedAt) {
  const snap = getBlitzSnapshot(timerSeconds, roundStartedAt);
  if (!snap) return "";
  const stateClass = snap.expired ? " is-expired" : !snap.fastWindow ? " is-late" : "";
  const statusText = snap.expired
    ? "Time's up! Reveal when ready"
    : snap.fastWindow
      ? "Fast Finger bonus active (+1 extra pt!)"
      : "Lock your answer before time runs out";

  return `
    <div class="blitz-bar-wrap${stateClass}" data-blitz-bar>
      <div class="blitz-bar-head">
        <span data-blitz-status>${esc(statusText)}</span>
        <span class="blitz-time-num" data-blitz-time>${snap.remainingSec}s</span>
      </div>
      <div class="blitz-track">
        <div class="blitz-fill" data-blitz-fill style="width: ${snap.pct.toFixed(1)}%;"></div>
      </div>
    </div>
  `;
}

function ensureBlitzTicker() {
  if (runtime.blitzInterval) return;
  runtime.blitzInterval = window.setInterval(() => {
    const bar = document.querySelector("[data-blitz-bar]");
    if (!bar) return;

    const timerSec = runtime.isPhoneClient
      ? runtime.phoneRoomView?.timerSeconds || 0
      : state.timerSeconds || 0;
    const startedAt = runtime.isPhoneClient
      ? runtime.phoneRoomView?.roundStartedAt || null
      : state.roundStartedAt || null;

    const snap = getBlitzSnapshot(timerSec, startedAt);
    if (!snap) return;

    bar.classList.toggle("is-late", !snap.fastWindow && !snap.expired);
    bar.classList.toggle("is-expired", snap.expired);
    const timeEl = bar.querySelector("[data-blitz-time]");
    const fillEl = bar.querySelector("[data-blitz-fill]");
    const statusEl = bar.querySelector("[data-blitz-status]");
    if (timeEl) timeEl.textContent = `${snap.remainingSec}s`;
    if (fillEl) fillEl.style.width = `${snap.pct.toFixed(1)}%`;
    if (statusEl) {
      statusEl.textContent = snap.expired
        ? "Time's up! Reveal when ready"
        : snap.fastWindow
          ? "Fast Finger bonus active (+1 extra pt!)"
          : "Lock your answer before time runs out";
    }

    if (snap.expired && startedAt && runtime.blitzEndBeepedFor !== startedAt) {
      runtime.blitzEndBeepedFor = startedAt;
      if (!runtime.isPhoneClient) playTimerEnd();
    }
  }, 250);
}

function getActiveVotingRoundKey() {
  if (state.phase !== "round") return null;
  if ((state.gameVariant === "guilty_pot" || state.gameVariant === "hitster") && state.roundSubPhase === "playing") {
    return `${state.gameVariant}_${state.roundIndex}_${state.potOrder?.[state.roundIndex] || ""}`;
  }
  if (state.gameVariant === "mr_white" && state.roundSubPhase === "mrwhite_vote") {
    return `mrw_${state.mrWhite?.roundNumber || 1}_${state.mrWhite?.clueRound || 1}_${state.mrWhite?.revoteCount || 0}`;
  }
  if (state.gameVariant === "prompt_showdown" && state.roundSubPhase === "showdown_vote") {
    return `sd_${state.showdown?.roundNumber || 1}`;
  }
  if (state.gameVariant === "audio_twist" && state.roundSubPhase === "playing") {
    return `tw_${state.roundIndex}`;
  }
  return null;
}

function clearAutoRevealCountdown({ keepCancelled = false } = {}) {
  if (runtime.autoRevealInterval) {
    window.clearInterval(runtime.autoRevealInterval);
    runtime.autoRevealInterval = null;
  }
  runtime.autoRevealRoundKey = null;
  runtime.autoRevealEndsAt = 0;
  runtime.autoRevealDurationSec = 0;
  runtime.autoRevealLastSecShown = null;
  runtime.autoRevealCallback = null;
  if (!keepCancelled) {
    runtime.autoRevealCancelledFor = null;
  }
}

function tickAutoRevealCountdown() {
  const activeKey = getActiveVotingRoundKey();
  if (
    runtime.isPhoneClient ||
    !activeKey ||
    activeKey !== runtime.autoRevealRoundKey ||
    !(Number(state.autoRevealSeconds) > 0)
  ) {
    clearAutoRevealCountdown({ keepCancelled: true });
    return;
  }

  const remainingMs = Math.max(0, runtime.autoRevealEndsAt - Date.now());
  const durationMs = Math.max(1000, (runtime.autoRevealDurationSec || 5) * 1000);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const pct = Math.max(0, Math.min(100, (remainingMs / durationMs) * 100));

  const secEl = document.querySelector("[data-autoreveal-sec]");
  if (secEl) secEl.textContent = `${remainingSec}s`;
  const fillEl = document.querySelector("[data-autoreveal-fill]");
  if (fillEl) fillEl.style.width = `${pct.toFixed(1)}%`;

  if (remainingSec > 0 && remainingSec !== runtime.autoRevealLastSecShown) {
    runtime.autoRevealLastSecShown = remainingSec;
    playCountdownTick(remainingSec === 1);
  }

  if (remainingMs <= 0) {
    const cb = runtime.autoRevealCallback;
    clearAutoRevealCountdown();
    if (typeof cb === "function") cb();
  }
}

function syncAutoRevealCountdown({ roundKey, votedCount, totalCount, onTrigger }) {
  const configuredSec = Number(state.autoRevealSeconds) || 0;
  if (configuredSec > 0) {
    runtime.lastAutoRevealSeconds = configuredSec;
  }

  const allVoted = totalCount > 0 && votedCount >= totalCount;

  if (runtime.autoRevealRoundKey && runtime.autoRevealRoundKey !== roundKey) {
    clearAutoRevealCountdown({ keepCancelled: false });
  }

  if (!allVoted) {
    clearAutoRevealCountdown({ keepCancelled: false });
    return { active: false, allVoted: false, cancelled: false, remainingSec: 0, pct: 0 };
  }

  if (configuredSec <= 0 || runtime.autoRevealCancelledFor === roundKey) {
    clearAutoRevealCountdown({ keepCancelled: true });
    return {
      active: false,
      allVoted: true,
      cancelled: runtime.autoRevealCancelledFor === roundKey,
      remainingSec: 0,
      pct: 0,
    };
  }

  runtime.autoRevealCallback = onTrigger;

  if (!runtime.autoRevealInterval || runtime.autoRevealRoundKey !== roundKey) {
    clearAutoRevealCountdown({ keepCancelled: true });
    runtime.autoRevealRoundKey = roundKey;
    runtime.autoRevealDurationSec = configuredSec;
    runtime.autoRevealEndsAt = Date.now() + configuredSec * 1000;
    runtime.autoRevealLastSecShown = configuredSec;
    runtime.autoRevealCallback = onTrigger;
    playCountdownTick(configuredSec === 1);
    runtime.autoRevealInterval = window.setInterval(tickAutoRevealCountdown, 100);
  }

  const remainingMs = Math.max(0, runtime.autoRevealEndsAt - Date.now());
  const durationMs = Math.max(1000, (runtime.autoRevealDurationSec || configuredSec) * 1000);
  return {
    active: true,
    allVoted: true,
    cancelled: false,
    remainingSec: Math.max(1, Math.ceil(remainingMs / 1000)),
    pct: Math.max(0, Math.min(100, (remainingMs / durationMs) * 100)),
  };
}

function renderVoteStatusBarHtml({
  voters,
  revealLabel = "Reveal",
  canReveal = false,
  countdown = null,
}) {
  const list = Array.isArray(voters) ? voters : state.players;
  const votedIds = new Set(
    list
      .filter((p) => Boolean(state.currentVotes[p.id]))
      .map((p) => p.id)
  );
  const votedCount = votedIds.size;
  const totalCount = list.length;
  const remainingCount = Math.max(0, totalCount - votedCount);
  const allVoted = totalCount > 0 && votedCount >= totalCount;
  const isCounting = Boolean(countdown?.active);
  const autoSec = Number(state.autoRevealSeconds) || 0;
  const displayAutoSec = autoSec > 0 ? autoSec : runtime.lastAutoRevealSeconds || 5;

  const statusHtml = isCounting
    ? `<span class="vote-dock-dot is-all-in" aria-hidden="true"></span>
       <strong class="vote-dock-count is-all-in">Everyone locked in!</strong>
       <span class="vote-dock-countdown-pill">Revealing in <strong data-autoreveal-sec>${countdown.remainingSec}s</strong></span>`
    : allVoted
      ? `<span class="vote-dock-dot is-all-in" aria-hidden="true"></span>
         <strong class="vote-dock-count is-all-in">Everyone locked in (${votedCount}/${totalCount})</strong>`
      : `<span class="vote-dock-dot" aria-hidden="true"></span>
         <strong class="vote-dock-count">${votedCount} / ${totalCount} locked in</strong>
         <span class="small-note">${remainingCount} waiting</span>`;

  return `
    <div class="vote-dock ${allVoted ? "is-all-in" : ""} ${isCounting ? "is-countdown" : ""}">
      <div class="vote-dock-top">
        <div class="vote-dock-status">
          ${statusHtml}
        </div>
        <div class="vote-dock-actions">
          <label class="live-guesses-toggle vote-dock-auto-toggle" title="Automatically count down and reveal once every player locks in">
            <span>Auto (${displayAutoSec}s)</span>
            <input type="checkbox" class="switch-input switch-input-sm" data-vote-dock-auto-toggle ${autoSec > 0 ? "checked" : ""} />
          </label>
          ${
            isCounting
              ? `<button type="button" class="btn-secondary vote-dock-btn" data-vote-dock-cancel>Cancel</button>
                 <button type="button" class="btn-primary vote-dock-btn" data-vote-dock-reveal>Reveal now</button>`
              : `<button type="button" class="${allVoted ? "btn-primary" : "btn-secondary"} vote-dock-btn" data-vote-dock-reveal ${canReveal ? "" : "disabled"}>
                   ${esc(allVoted ? "Reveal now" : revealLabel)}
                 </button>`
          }
        </div>
      </div>

      ${
        isCounting
          ? `<div class="vote-dock-progress" aria-hidden="true">
               <div class="vote-dock-progress-fill" data-autoreveal-fill style="width: ${(countdown.pct ?? 100).toFixed(1)}%;"></div>
             </div>`
          : ""
      }

      ${
        list.length > 0
          ? `<div class="vote-dock-chips" aria-label="Player vote status">
               ${list
                 .map((p) => {
                   const locked = votedIds.has(p.id);
                   return `
                     <span class="vote-chip ${locked ? "is-locked" : "is-waiting"}">
                       <span class="vote-chip-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                       <span class="vote-chip-name">${esc(p.name)}</span>
                       <span class="vote-chip-mark" aria-hidden="true">${locked ? "✓" : "…"}</span>
                     </span>`;
                 })
                 .join("")}
             </div>`
          : ""
      }
    </div>
  `;
}

function wireVoteStatusBar({ roundKey, onReveal, onRerender }) {
  const dock = document.getElementById("round-vote-status-bar");
  if (!dock) return;

  dock.querySelector("[data-vote-dock-auto-toggle]")?.addEventListener("change", (e) => {
    if (e.target.checked) {
      state.autoRevealSeconds = runtime.lastAutoRevealSeconds || 5;
      if (runtime.autoRevealCancelledFor === roundKey) {
        runtime.autoRevealCancelledFor = null;
      }
    } else {
      state.autoRevealSeconds = 0;
      clearAutoRevealCountdown({ keepCancelled: false });
    }
    saveGameState(state);
    if (typeof onRerender === "function") onRerender();
    else render();
  });

  dock.querySelector("[data-vote-dock-cancel]")?.addEventListener("click", () => {
    runtime.autoRevealCancelledFor = roundKey;
    clearAutoRevealCountdown({ keepCancelled: true });
    if (typeof onRerender === "function") onRerender();
    else render();
  });

  dock.querySelector("[data-vote-dock-reveal]")?.addEventListener("click", () => {
    clearAutoRevealCountdown();
    if (typeof onReveal === "function") onReveal();
  });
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
  const isOnKahootLanding = !runtime.isPhoneClient && state.phase === "lobby" && runtime.lobbyScreen === "join";
  const isHostFlow = !runtime.isPhoneClient && !isOnKahootLanding;

  // Tucked-away Host button in header on the Kahoot Join screen; hidden once hosting or playing!
  dom.btnHeaderHost.classList.toggle("hidden", !isOnKahootLanding);
  // Spotify button only shown when hosting (never clutters Kahoot Join or phone player views!)
  dom.btnOpenSpotify.classList.toggle("hidden", !isHostFlow);

  // Phase breadcrumb only on active host flow
  dom.phaseNav.classList.toggle("hidden", !isHostFlow);

  if (runtime.isPhoneClient && runtime.phoneRoomView) {
    dom.btnResetGame.textContent = window.innerWidth <= 600 ? "Leave" : "Leave room";
    dom.btnResetGame.classList.remove("hidden");
  } else if (isHostFlow && state.phase === "lobby") {
    dom.btnResetGame.textContent = window.innerWidth <= 600 ? "Join PIN" : "Join with PIN";
    dom.btnResetGame.classList.remove("hidden");
  } else if (isHostFlow && state.phase !== "lobby") {
    dom.btnResetGame.textContent = "New night";
    dom.btnResetGame.classList.remove("hidden");
  } else {
    dom.btnResetGame.classList.add("hidden");
  }

  const phaseOrder = ["lobby", "collect", "round", "finished"];
  const mappedPhase = state.phase === "pot_ready" ? "collect" : state.phase;
  const activeIdx = phaseOrder.indexOf(mappedPhase);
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
  updateSpotifyButtonUi();
  ensureBlitzTicker();

  const params = new URLSearchParams(window.location.search);
  const urlPin = normalizePin(params.get("pin") || params.get("join") || "");
  const savedPhone = loadPhoneSession();

  if (urlPin) {
    runtime.isPhoneClient = true;
    runtime.phoneRoomPin = urlPin;
    if (savedPhone && savedPhone.pin === urlPin && savedPhone.playerName) {
      runtime.phonePlayerId = savedPhone.playerId || "";
      runtime.phonePlayerName = savedPhone.playerName;
      runtime.phoneDraftSlips = Array.isArray(savedPhone.draftSlips) ? savedPhone.draftSlips : [];
      render();
      await connectAsPhonePlayer(urlPin, savedPhone.playerName, { silent: true });
      return;
    }
    if (savedPhone?.playerName) runtime.phonePlayerName = savedPhone.playerName;
    render();
    return;
  }

  if (savedPhone && savedPhone.pin && savedPhone.playerName && sessionStorage.getItem("guilty_tracker_tab_role") !== "host") {
    runtime.isPhoneClient = true;
    runtime.phoneRoomPin = savedPhone.pin;
    runtime.phonePlayerId = savedPhone.playerId || "";
    runtime.phonePlayerName = savedPhone.playerName;
    runtime.phoneDraftSlips = Array.isArray(savedPhone.draftSlips) ? savedPhone.draftSlips : [];
    render();
    await connectAsPhonePlayer(savedPhone.pin, savedPhone.playerName, { silent: true });
    return;
  }

  runtime.serverInfo = await fetchServerInfo();

  const cb = await handleSpotifyCallbackIfPresent();
  if (cb.handled) {
    runtime.lobbyScreen = "host_modes";
    if (cb.ok) showToast("Connected to Spotify.", "success");
    else showToast(cb.error || "Spotify sign-in failed.", "error");
  }

  await refreshSpotifyConnection();

  // If host reloaded mid-game, stay in host flow and auto-restore Live Lobby PIN
  if (state.phase !== "lobby") {
    runtime.lobbyScreen = "host_setup";
    if (state.mode === "room" && state.roomCode && state.phase !== "finished") {
      render();
      await openKahootHostRoom({ preferredPin: state.roomCode, keepPhase: true });
      return;
    }
  } else if (sessionStorage.getItem("guilty_tracker_tab_role") === "host") {
    runtime.lobbyScreen = "host_modes";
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
    runtime.spotifyPlaylists = await getUserSpotifyPlaylists();
  } catch (err) {
    runtime.spotifyPlaylists = [];
    if (err?.status === 403) {
      runtime.spotifyPlaylistsError = "Reconnect Spotify once to load your existing playlists.";
    }
  }
}

/* ==========================================================================
   Instant Auto-Playback + Release Year Enrichment + Instant Playlist Add
   ========================================================================== */

async function autoPlayAndTrackSlip(slip) {
  if (!slip) return;
  const seq = ++runtime.playSeq;
  const slipKey = slip.id || slip.title || "";
  stopPreviewAudio();
  runtime.spotifyPlaying = false;
  runtime.spotifyPlaybackSlipId = slipKey;
  runtime.spotifyPlaybackError = "";

  // YouTube tracks auto-play via their embedded YouTube player; pause Spotify so audio never overlaps
  if (slip.youtubeId) {
    runtime.spotifyPlaybackState = "idle";
    if (runtime.spotifyConnected) {
      pauseOnSpotifyDevice(runtime.selectedDeviceId).catch(() => {});
    }
    return;
  }

  if (
    runtime.spotifyConnected &&
    state.activePlaylistId &&
    state.autoAddToPlaylist &&
    slip.id &&
    !(state.addedToPlaylistSlipIds || []).includes(slip.id)
  ) {
    addSlipImmediatelyToPlaylist(slip, { silent: true }).catch(() => {});
  }

  if (runtime.spotifyConnected) {
    runtime.spotifyPlaybackState = "starting";
    render();
    try {
      const resolved = await resolveSlipSpotifyTrack(slip);
      if (seq !== runtime.playSeq) return;
      if (resolved?.spotifyUri) {
        slip.spotifyUri = resolved.spotifyUri;
        if (resolved.spotifyId) slip.spotifyId = resolved.spotifyId;
        if (resolved.spotifyUrl) slip.spotifyUrl = resolved.spotifyUrl;
        if (!slip.artwork && resolved.artwork) slip.artwork = resolved.artwork;
        if (!slip.previewUrl && resolved.previewUrl) slip.previewUrl = resolved.previewUrl;
        if (!slip.releaseYear && resolved.releaseYear) slip.releaseYear = resolved.releaseYear;
        saveGameState(state);

        await refreshSpotifyDevices();
        if (seq !== runtime.playSeq) return;
        const playRes = await playOnSpotifyDevice(resolved.spotifyUri, runtime.selectedDeviceId);
        if (seq !== runtime.playSeq) return;
        if (playRes?.deviceId) runtime.selectedDeviceId = playRes.deviceId;
        stopPreviewAudio();
        runtime.spotifyPlaying = true;
        runtime.spotifyPlaybackState = "playing";
        runtime.spotifyPlaybackError = "";
        render();
        return;
      }
      runtime.spotifyPlaybackError = `Couldn't match "${slip.title}" on Spotify — playing 30s preview instead.`;
    } catch (err) {
      if (seq !== runtime.playSeq) return;
      if (err?.reason === "PREMIUM_REQUIRED") {
        runtime.spotifyPlaybackError = "Spotify Premium is required for full remote playback. Playing 30s browser preview instead.";
      } else if (err?.code === "NO_ACTIVE_DEVICE" || err?.status === 404) {
        runtime.spotifyPlaybackError = "No active Spotify app found — open Spotify on your speaker or laptop, then click 'Play on Spotify' for the full song.";
      } else {
        runtime.spotifyPlaybackError = `Spotify speaker didn't respond (${err?.message || "try again"}). Playing 30s preview — click 'Play on Spotify' for the full song.`;
      }
      showToast(runtime.spotifyPlaybackError, "error");
    }
    runtime.spotifyPlaybackState = "fallback";
    render();
  } else {
    runtime.spotifyPlaybackState = "fallback";
  }

  let previewUrl = slip.previewUrl;
  if (!previewUrl || !slip.releaseYear) {
    try {
      const matches = await searchFallbackCatalog(`${slip.title} ${slip.artist}`);
      if (seq !== runtime.playSeq) return;
      if (matches.length > 0) {
        if (!slip.previewUrl && matches[0].previewUrl) {
          slip.previewUrl = matches[0].previewUrl;
          previewUrl = matches[0].previewUrl;
        }
        if (!slip.artwork && matches[0].artwork) slip.artwork = matches[0].artwork;
        if (!slip.releaseYear && matches[0].releaseYear) slip.releaseYear = matches[0].releaseYear;
        saveGameState(state);
        render();
      }
    } catch {
      // Offline fallback
    }
  }

  if (seq !== runtime.playSeq) return;
  if (previewUrl) {
    startPreviewAudio(slipKey, previewUrl);
  }
}

function startPreviewAudio(slipKey, url) {
  const existingEl = document.getElementById("stage-preview-audio");
  if (
    runtime.previewPlayingSlipId === slipKey &&
    existingEl &&
    existingEl.src === url &&
    !existingEl.paused
  ) {
    runtime.previewAudioEl = existingEl;
    return;
  }
  stopPreviewAudio();
  const audio = existingEl || new Audio(url);
  if (existingEl && existingEl.src !== url) existingEl.src = url;
  runtime.previewAudioEl = audio;
  runtime.previewPlayingSlipId = slipKey;
  audio.play().catch(() => {});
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
    if (!state.activePlaylistId) {
      const dateLabel = new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const created = await createEmptySpotifyPlaylist({
        name: `Guilty Tracker (${dateLabel})`,
        description: "Tracks played during Guilty Tracker.",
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

    if (slip.id) markSlipAddedToPlaylist(state, slip.id);
    saveGameState(state);
    showToast(`Added "${slip.title}" to ${state.activePlaylistName || "Spotify playlist"}.`, "success");
  } catch (err) {
    if (!silent) showToast(err.message || "Could not add song to Spotify playlist.", "error");
  } finally {
    runtime.addingSlipToPlaylist = false;
    render();
  }
}

/* ==========================================================================
   Hitster Playlist Import & Reissue Year Cleanup
   ========================================================================== */

async function loadHitsterSpotifyPlaylist(playlistIdOrUrl, { knownName = "", knownUrl = "" } = {}) {
  const raw = String(playlistIdOrUrl || "").trim();
  const parsedId = parseSpotifyPlaylistLink(raw) || (/^[A-Za-z0-9]{16,32}$/.test(raw) ? raw : "");
  if (!parsedId) {
    showToast("Paste a valid Spotify playlist link (open.spotify.com/playlist/...).", "error");
    return false;
  }
  if (!runtime.spotifyConnected) {
    showToast("Connect Spotify first to import tracks from your playlists.", "error");
    openSpotifyModal();
    return false;
  }

  runtime.hitsterPlaylistLoading = true;
  render();

  try {
    const [meta, tracks] = await Promise.all([
      knownName
        ? Promise.resolve({ id: parsedId, name: knownName, url: knownUrl || `https://open.spotify.com/playlist/${parsedId}` })
        : getSpotifyPlaylistMeta(parsedId).catch(() => ({
            id: parsedId,
            name: "Spotify Playlist",
            url: `https://open.spotify.com/playlist/${parsedId}`,
          })),
      getSpotifyPlaylistTracks(parsedId, { maxTracks: 200 }),
    ]);

    if (!tracks || tracks.length === 0) {
      showToast("No playable tracks found in that playlist.", "error");
      return false;
    }

    state.hitsterPlaylistId = meta.id || parsedId;
    state.hitsterPlaylistName = meta.name || "Spotify Playlist";
    state.hitsterPlaylistUrl = meta.url || `https://open.spotify.com/playlist/${parsedId}`;
    state.hitsterPlaylistTracks = tracks;

    const range = computeHitsterRangeAndAnchor(tracks);
    state.hitsterYearMin = range.minYear;
    state.hitsterYearMax = range.maxYear;
    state.hitsterAnchorYear = range.anchorYear;

    saveGameState(state);
    showToast(`Loaded "${state.hitsterPlaylistName}" (${tracks.length} tracks)!`, "success");
    return true;
  } catch (err) {
    showToast(err.message || "Could not load tracks from that Spotify playlist.", "error");
    return false;
  } finally {
    runtime.hitsterPlaylistLoading = false;
    render();
  }
}

async function loadHitsterCustomTextPlaylist(rawText) {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 40);

  if (lines.length < 4) {
    showToast("Enter at least 4 songs (one per line, e.g. Song - Artist).", "error");
    return false;
  }

  runtime.hitsterPlaylistLoading = true;
  render();

  try {
    const resolved = [];
    const seen = new Set();
    let idx = 0;

    async function worker() {
      while (idx < lines.length) {
        const line = lines[idx++];
        const cleanQuery = line.replace(/^\d+[.)]\s*/, "").replace(/\s*[-–—]\s*/, " ").trim();
        try {
          const matches = await searchFallbackCatalog(cleanQuery);
          if (matches.length > 0 && matches[0].releaseYear) {
            const best = matches[0];
            const key = `${best.title.toLowerCase()}::${best.artist.toLowerCase()}`;
            if (!seen.has(key)) {
              seen.add(key);
              resolved.push(best);
            }
          }
        } catch {
          // Skip unresolved lines
        }
      }
    }

    await Promise.all([worker(), worker(), worker(), worker()]);

    if (resolved.length === 0) {
      showToast("Couldn't match any tracks from that list. Try 'Title - Artist' format.", "error");
      return false;
    }

    state.hitsterPlaylistId = "";
    state.hitsterPlaylistName = `Custom Tracklist (${resolved.length})`;
    state.hitsterPlaylistUrl = "";
    state.hitsterPlaylistTracks = resolved;

    const range = computeHitsterRangeAndAnchor(resolved);
    state.hitsterYearMin = range.minYear;
    state.hitsterYearMax = range.maxYear;
    state.hitsterAnchorYear = range.anchorYear;

    saveGameState(state);
    showToast(`Matched ${resolved.length} of ${lines.length} songs with release years!`, "success");
    return true;
  } finally {
    runtime.hitsterPlaylistLoading = false;
    render();
  }
}

async function prepareAndLaunchHitsterDeck() {
  const deckRes = populateHitsterDeck(state);
  if (!deckRes.ok) {
    showToast(deckRes.error, "error");
    return false;
  }

  if (state.hitsterSource === "playlist" && state.hitsterFixReissueYears) {
    const needsFix = state.slips.some((s) => !s.releaseYear || isLikelyReissueTrack(s));
    if (needsFix) {
      runtime.hitsterYearFixing = true;
      render();
      try {
        const fixed = await resolveBatchOriginalYears(state.slips, {
          useSpotify: runtime.spotifyConnected,
          concurrency: 4,
        });
        state.slips = fixed;
        const range = computeHitsterRangeAndAnchor(fixed);
        state.hitsterYearMin = range.minYear;
        state.hitsterYearMax = range.maxYear;
        state.hitsterAnchorYear = range.anchorYear;
      } catch {
        // Keep existing years if lookup fails
      } finally {
        runtime.hitsterYearFixing = false;
      }
    }
  }

  const fin = finalizeAndShufflePot(state, { skipShuffle: true });
  if (!fin.ok) {
    showToast(fin.error, "error");
    return false;
  }
  return true;
}

/* ==========================================================================
   Topbar & Modal Listeners
   ========================================================================== */

dom.btnHeaderHost.addEventListener("click", () => {
  sessionStorage.setItem("guilty_tracker_tab_role", "host");
  runtime.lobbyScreen = "host_modes";
  render();
});

dom.btnBrandHome.addEventListener("click", () => {
  if (runtime.isPhoneClient) {
    if (window.confirm("Are you sure you want to leave this Guilty Tracker room?")) {
      leavePhoneRoom();
    }
    return;
  }
  if (state.phase === "lobby") {
    runtime.lobbyScreen = "join";
    sessionStorage.removeItem("guilty_tracker_tab_role");
    render();
    return;
  }
  if (window.confirm("Are you sure you want to leave the current game and choose another mode?")) {
    clearRevealTimers();
    stopPreviewAudio();
    closeHostRoom();
    resetForRematch(state);
    state.roomCode = null;
    runtime.lobbyScreen = "host_modes";
    persistAndRender();
  }
});

dom.btnResetGame.addEventListener("click", () => {
  if (runtime.isPhoneClient) {
    if (window.confirm("Are you sure you want to leave this room?")) leavePhoneRoom();
    return;
  }
  if (state.phase === "lobby") {
    runtime.lobbyScreen = "join";
    sessionStorage.removeItem("guilty_tracker_tab_role");
    render();
    return;
  }
  if (window.confirm("Are you sure you want to end this game and pick a new mode?")) {
    clearRevealTimers();
    stopPreviewAudio();
    closeHostRoom();
    clearSavedGameState();
    state = createInitialState();
    runtime.lobbyScreen = "host_modes";
    render();
    showToast("Pick a mode for your next game.");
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

dom.btnOpenAccount?.addEventListener("click", openAccountModal);
dom.btnCloseAccount?.addEventListener("click", closeAccountModal);
dom.accountModal?.addEventListener("click", (e) => {
  if (e.target === dom.accountModal) closeAccountModal();
});

window.addEventListener("resize", () => {
  updateSpotifyButtonUi();
  updateTopbarNav();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeSpotifyModal();
    closeScoreboardModal();
    closeAccountModal();
  }
});

updateAccountHeaderUi();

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

function getUnaddedSlipsCount() {
  const added = new Set(state.addedToPlaylistSlipIds || []);
  return (state.slips || []).filter((s) => !added.has(s.id)).length;
}

function renderPlaylistSelectorHtml(selectId = "target-playlist-select") {
  const isOpen = Boolean(runtime.playlistPickerOpen[selectId]);
  const isCreating = runtime.playlistCreatingFor === selectId;
  const activeLabel = state.activePlaylistId
    ? state.activePlaylistName || "Selected Spotify playlist"
    : "New playlist (created automatically)";
  const defaultNewName = `Guilty Tracker (${new Date().toLocaleDateString(undefined, { month: "short", day: "numeric" })})`;

  if (!isOpen && !isCreating) {
    return `
      <div class="playlist-summary-line">
        <span class="playlist-summary-text">Saving to: <strong>${esc(activeLabel)}</strong></span>
        <button type="button" class="text-btn playlist-change-btn" data-toggle-playlist-picker="${esc(selectId)}">Change</button>
      </div>
      ${runtime.spotifyPlaylistsError ? `<p class="small-note" style="margin-top: 6px; color: var(--coral);">${esc(runtime.spotifyPlaylistsError)}</p>` : ""}
    `;
  }

  const options = runtime.spotifyPlaylists
    .map(
      (pl) =>
        `<option value="${esc(pl.id)}" ${pl.id === state.activePlaylistId ? "selected" : ""}>${esc(pl.name)}</option>`
    )
    .join("");

  return `
    <div class="playlist-picker-expanded">
      <div class="playlist-inline-bar">
        <select class="select-input" id="${esc(selectId)}" aria-label="Target Spotify playlist">
          <option value="" ${!state.activePlaylistId && !isCreating ? "selected" : ""}>Create new playlist automatically</option>
          <option value="__create_new__" ${isCreating ? "selected" : ""}>+ Create new playlist...</option>
          ${options}
        </select>
        <button type="button" class="text-btn playlist-change-btn" data-close-playlist-picker="${esc(selectId)}">Done</button>
      </div>
      ${
        isCreating
          ? `<form class="playlist-create-inline" data-create-playlist-form="${esc(selectId)}">
              <input type="text" class="text-input" data-new-playlist-name placeholder="Playlist name" value="${esc(defaultNewName)}" maxlength="100" required />
              <button type="submit" class="btn-primary" style="min-height: 38px; padding: 0 14px;">Create</button>
              <button type="button" class="text-btn" data-cancel-create-playlist="${esc(selectId)}">Cancel</button>
            </form>`
          : ""
      }
      ${runtime.spotifyPlaylistsError ? `<p class="small-note" style="margin-top: 6px; color: var(--coral);">${esc(runtime.spotifyPlaylistsError)}</p>` : ""}
    </div>
  `;
}

function wirePlaylistSelector(root, selectId = "target-playlist-select") {
  const rerenderView = () => {
    render();
    if (!dom.spotifyModal.classList.contains("hidden")) renderSpotifyModalBody();
  };

  root.querySelector(`[data-toggle-playlist-picker="${selectId}"]`)?.addEventListener("click", () => {
    runtime.playlistPickerOpen[selectId] = true;
    rerenderView();
  });

  root.querySelector(`[data-close-playlist-picker="${selectId}"]`)?.addEventListener("click", () => {
    runtime.playlistPickerOpen[selectId] = false;
    runtime.playlistCreatingFor = "";
    rerenderView();
  });

  root.querySelector(`#${selectId}`)?.addEventListener("change", (e) => {
    const id = e.target.value;
    if (id === "__create_new__") {
      runtime.playlistCreatingFor = selectId;
      rerenderView();
      const input = document.querySelector(`[data-create-playlist-form="${selectId}"] [data-new-playlist-name]`);
      input?.focus();
      input?.select();
      return;
    }
    runtime.playlistCreatingFor = "";
    const found = runtime.spotifyPlaylists.find((p) => p.id === id);
    state.activePlaylistId = found ? found.id : "";
    state.activePlaylistName = found ? found.name : "";
    state.activePlaylistUrl = found ? found.url : "";
    runtime.playlistPickerOpen[selectId] = false;
    saveGameState(state);
    rerenderView();
  });

  root.querySelector(`[data-cancel-create-playlist="${selectId}"]`)?.addEventListener("click", () => {
    runtime.playlistCreatingFor = "";
    rerenderView();
  });

  root.querySelector(`[data-create-playlist-form="${selectId}"]`)?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = e.currentTarget.querySelector("[data-new-playlist-name]");
    const customName = input?.value?.trim() || "";
    if (!customName) return;
    const submitBtn = e.currentTarget.querySelector('button[type="submit"]');
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Creating...";
    }
    try {
      const created = await createEmptySpotifyPlaylist({
        name: customName,
        description: "Songs played during Guilty Tracker.",
        isPublic: false,
      });
      runtime.spotifyPlaylists = [created, ...runtime.spotifyPlaylists];
      state.activePlaylistId = created.id;
      state.activePlaylistName = created.name;
      state.activePlaylistUrl = created.url;
      state.lastPlaylistUrl = created.url;
      runtime.playlistCreatingFor = "";
      runtime.playlistPickerOpen[selectId] = false;
      saveGameState(state);
      showToast(`Playlist "${created.name}" created and selected!`, "success");
      rerenderView();
    } catch (err) {
      showToast(err.message || "Could not create Spotify playlist.", "error");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Create";
      }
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
        <p class="small-note">Songs play automatically on your chosen Spotify speaker the moment a round starts.</p>
        <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 10px;">
          ${devicesHtml}
          <div style="display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn-secondary" id="btn-refresh-devices">Refresh devices</button>
            <button type="button" class="btn-danger-link" id="btn-disconnect-spotify">Disconnect Spotify</button>
          </div>
        </div>
      </div>
      <div class="section-block">
        <h3>Playlist destination</h3>
        ${renderPlaylistSelectorHtml("modal-playlist-select")}
        <label class="switch-row" style="margin-top: 12px;">
          <span class="switch-copy">
            <span class="switch-title">Auto-add songs as they play</span>
            <span class="switch-desc">Each song is added immediately when its round starts.</span>
          </span>
          <input type="checkbox" class="switch-input" id="modal-toggle-autoadd" ${state.autoAddToPlaylist ? "checked" : ""} />
        </label>
        ${(() => {
          const unaddedCount = getUnaddedSlipsCount();
          if (state.slips.length === 0 || unaddedCount === 0) return "";
          return `<div style="margin-top: 14px;">
            <button type="button" class="btn-primary btn-block" id="btn-modal-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
              ${
                runtime.playlistBusy
                  ? "Adding songs to Spotify..."
                  : state.activePlaylistId
                    ? `Add ${unaddedCount} remaining ${unaddedCount === 1 ? "song" : "songs"} to "${esc(state.activePlaylistName)}"`
                    : `Create playlist with ${unaddedCount} ${unaddedCount === 1 ? "song" : "songs"}`
              }
            </button>
          </div>`;
        })()}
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
      showToast(runtime.spotifyDevices.length ? `Found ${runtime.spotifyDevices.length} Spotify device(s).` : "No active Spotify devices found.");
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
    ${onFile ? `<div class="notice-banner">Start <strong>python server.py</strong> and open <strong>http://127.0.0.1:8080</strong> (or your Vercel URL) to sign in with Spotify.</div>` : ""}
    ${onLocalhost ? `<div class="notice-banner">Spotify requires <strong>127.0.0.1</strong> instead of <strong>localhost</strong>. <div style="margin-top: 8px;"><a href="${esc(getLoopbackUrl())}" class="btn-secondary">Switch to 127.0.0.1 now</a></div></div>` : ""}
    <p>Sign in with your Spotify account to auto-play tracks on your club speaker, search Spotify directly, and add songs straight to your playlists.</p>

    <div style="margin-top: 18px;">
      <button type="button" class="btn-primary btn-block" id="btn-oneclick-spotify" ${runtime.spotifyAuthBusy || onFile || onLocalhost ? "disabled" : ""}>
        ${runtime.spotifyAuthBusy ? "Waiting for Spotify window..." : "Sign in with Spotify"}
      </button>
    </div>

    <p class="small-note" style="margin-top: 12px;">Players joining by Game PIN never need to sign in to Spotify.</p>

    <details style="margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border);">
      <summary class="small-note" style="cursor: pointer; font-weight: 600; color: var(--text);">App settings (Redirect URI &amp; custom Client ID)</summary>
      <div style="margin-top: 12px; display: flex; flex-direction: column; gap: 12px;">
        <div class="code-copy-box">
          <span>${esc(redirectUri)}</span>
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

  dom.spotifyModalBody.querySelector("#btn-oneclick-spotify")?.addEventListener("click", () => runSpotifyAuth(""));
  dom.spotifyModalBody.querySelector("#spotify-login-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    runSpotifyAuth(dom.spotifyModalBody.querySelector("#spotify-client-id").value.trim());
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
    showToast("Add songs first.", "error");
    return;
  }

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
      description: "Tracks from Guilty Tracker.",
      isPublic: false,
      existingPlaylistId: state.activePlaylistId || "",
    });
    state.activePlaylistId = res.id;
    state.activePlaylistName = res.name;
    state.activePlaylistUrl = res.url;
    state.lastPlaylistUrl = res.url;
    for (const s of toAdd) markSlipAddedToPlaylist(state, s.id);
    saveGameState(state);
    showToast(`Added ${res.addedCount} track${res.addedCount === 1 ? "" : "s"} to "${res.name}".`, "success");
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

function removePlayerFromSession(playerId) {
  const target = getPlayerById(state, playerId);
  if (!target) return;
  const confirmMsg =
    state.phase === "collect" || state.phase === "lobby"
      ? `Remove "${target.name}" from this lobby? Their songs will be removed, and they can rejoin anytime.`
      : `Remove "${target.name}" from the game? They will be disconnected and their unplayed songs removed, but they can rejoin anytime.`;
  if (!window.confirm(confirmMsg)) return;

  removePlayer(state, playerId);
  if (state.mode === "room" && runtime.roomHost) {
    runtime.roomHost
      .kickPlayer(playerId, "You were removed from this game by the host. You can rejoin with the Game PIN.")
      .catch(() => {});
  }
  persistAndRender();
  if (!dom.scoreboardModal.classList.contains("hidden")) {
    openScoreboardModal();
  }
  showToast(`Removed ${target.name} (they can rejoin anytime).`);
}

function banPlayerFromSession(playerId) {
  const target = getPlayerById(state, playerId);
  if (!target) return;
  const confirmMsg = `Ban "${target.name}" from this game? They will be disconnected and blocked from rejoining until you unban them.`;
  if (!window.confirm(confirmMsg)) return;

  const entry = banPlayer(state, playerId);
  if (!entry) return;
  if (state.mode === "room" && runtime.roomHost) {
    runtime.roomHost
      .banPlayer(entry, "You were banned from this game by the host.")
      .catch(() => {});
  }
  persistAndRender();
  if (!dom.scoreboardModal.classList.contains("hidden")) {
    openScoreboardModal();
  }
  showToast(`Banned ${entry.name} from this session.`, "error");
}

function unbanPlayerFromSession(banId) {
  const entry = unbanPlayer(state, banId);
  if (!entry) return;
  if (state.mode === "room" && runtime.roomHost) {
    runtime.roomHost.unbanPlayer(entry).catch(() => {});
  }
  persistAndRender();
  if (!dom.scoreboardModal.classList.contains("hidden")) {
    openScoreboardModal();
  }
  showToast(`Unbanned ${entry.name}. They can rejoin with the Game PIN.`, "success");
}

function renderBannedPlayersHtml() {
  const banned = Array.isArray(state.bannedPlayers) ? state.bannedPlayers : [];
  if (state.mode !== "room" || banned.length === 0) return "";
  return `
    <div class="section-block banned-section">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
        <h3 style="margin: 0;">Banned players (${banned.length})</h3>
        <span class="small-note">Blocked from rejoining this room</span>
      </div>
      <ul class="leaderboard-list" style="margin-top: 10px;">
        ${banned
          .map(
            (b) => `
          <li class="leaderboard-row is-banned-row">
            <div class="player-identity">
              <span class="player-avatar" style="background-color: ${esc(b.color || "#666")}; opacity: 0.7;">${esc(getInitials(b.name))}</span>
              <div>
                <div class="player-name">${esc(b.name)}</div>
                <div class="small-note">Banned</div>
              </div>
            </div>
            <button type="button" class="btn-unban-link" data-unban-player="${esc(b.id)}" title="Unban ${esc(b.name)} so they can rejoin">Unban</button>
          </li>`
          )
          .join("")}
      </ul>
    </div>
  `;
}

function toggleCoHost(playerId) {
  if (state.mode !== "room") return;
  const target = getPlayerById(state, playerId);
  if (!target) return;
  const isRemoving = state.coHostPlayerId === playerId;
  state.coHostPlayerId = isRemoving ? null : playerId;
  persistAndRender();
  if (!dom.scoreboardModal.classList.contains("hidden")) {
    openScoreboardModal();
  }
  showToast(
    isRemoving
      ? `Removed co-host controls from ${target.name}.`
      : `${target.name} is now a co-host and can control the game from their phone!`,
    isRemoving ? "default" : "success"
  );
}

function renderCoHostBadgeHtml(playerId) {
  if (state.mode !== "room" || state.coHostPlayerId !== playerId) return "";
  return `<span class="cohost-badge">★ Co-host</span>`;
}

function renderCoHostToggleBtnHtml(playerId) {
  if (state.mode !== "room") return "";
  const isCoHost = state.coHostPlayerId === playerId;
  return `<button type="button" class="btn-cohost-link ${isCoHost ? "is-active" : ""}" data-toggle-cohost="${esc(playerId)}" title="${isCoHost ? "Remove co-host controls" : "Give co-host controls on their phone"}">${isCoHost ? "★ Co-host" : "Make co-host"}</button>`;
}

function isPhoneCoHost(room) {
  return Boolean(
    room?.isCoHost ||
      (room?.coHostPlayerId && runtime.phonePlayerId && room.coHostPlayerId === runtime.phonePlayerId)
  );
}

function wirePlayerModerationListeners(container) {
  if (!container) return;
  container.querySelectorAll("[data-toggle-cohost]").forEach((btn) => {
    btn.addEventListener("click", () => toggleCoHost(btn.dataset.toggleCohost));
  });
  container.querySelectorAll("[data-kick-player]").forEach((btn) => {
    btn.addEventListener("click", () => removePlayerFromSession(btn.dataset.kickPlayer));
  });
  container.querySelectorAll("[data-ban-player]").forEach((btn) => {
    btn.addEventListener("click", () => banPlayerFromSession(btn.dataset.banPlayer));
  });
  container.querySelectorAll("[data-unban-player]").forEach((btn) => {
    btn.addEventListener("click", () => unbanPlayerFromSession(btn.dataset.unbanPlayer));
  });
}

function renderScoreSparklineSvg(scoreHistory, color = "#1ED760") {
  if (!Array.isArray(scoreHistory) || scoreHistory.length < 2) return "";
  const w = 72;
  const h = 24;
  const pad = 2;
  const maxVal = Math.max(1, ...scoreHistory);
  const stepX = (w - pad * 2) / (scoreHistory.length - 1);
  const pts = scoreHistory.map((v, i) => {
    const x = pad + i * stepX;
    const y = h - pad - (v / maxVal) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lastPt = pts[pts.length - 1].split(",");
  return `<svg class="score-sparkline" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">
    <polyline points="${pts.join(" ")}" fill="none" stroke="${esc(color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.85" />
    <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="2.5" fill="${esc(color)}" />
  </svg>`;
}

function getGameModeDisplayName() {
  switch (state.gameVariant) {
    case "hitster":
      return `Hitster · ${getHitsterDeckLabel(state)}`;
    case "mr_white":
      return "Music Mr. White";
    case "prompt_showdown":
      return "Prompt Showdown";
    case "audio_twist":
      return `Audio Twist · ${getAudioTwistStyleLabel(state)}`;
    case "music_bingo":
      return "Music Bingo";
    default:
      return "Guilty Pot";
  }
}

function getModeStatHeaderAndCell(player) {
  if (state.gameVariant === "hitster" && state.hitsterStyle === "timeline") {
    return {
      header: "Timeline",
      value: `${player.timelineCount} ${player.timelineCount === 1 ? "card" : "cards"}`,
    };
  }
  if (state.gameVariant === "guilty_pot") {
    const parts = [];
    if (player.ownerRounds > 0) {
      parts.push(
        player.sneakyCount > 0
          ? `${player.sneakyCount} sneaky`
          : `Spotted ${player.timesSpotted}×`
      );
    }
    if (state.doubleDownEnabled) {
      parts.push(`${player.chipsLeft} ${player.chipsLeft === 1 ? "chip" : "chips"}`);
    }
    return {
      header: player.ownerRounds > 0 ? "Stealth" : "Chips",
      value: parts.length > 0 ? parts.join(" · ") : "—",
    };
  }
  if (state.gameVariant === "prompt_showdown") {
    return {
      header: "Wins / Votes",
      value: `${player.promptWins}W · ${player.promptVotes} votes`,
    };
  }
  if (state.gameVariant === "music_bingo") {
    return {
      header: "Bingo",
      value: player.bingoRank ? `#${player.bingoRank} ${player.bingoPattern || "Bingo"}` : "Playing",
    };
  }
  if (state.doubleDownEnabled) {
    return {
      header: "Chips",
      value: `${player.chipsLeft} left`,
    };
  }
  return {
    header: "Fast",
    value: player.speedBonusCount > 0 ? `${player.speedBonusCount}×` : "—",
  };
}

function renderFullLeaderboardHtml(
  board,
  { showModeration = false, showSparkline = false, showLastDelta = false, compact = false, votedMap = null } = {}
) {
  if (!board || board.length === 0) {
    return `<p class="small-note" style="margin: 12px 0 0;">No players yet.</p>`;
  }
  const maxScore = Math.max(1, ...board.map((p) => p.score));
  const modeHeader = getModeStatHeaderAndCell(board[0]).header;
  const hasAnyHistory = state.roundHistory && state.roundHistory.length > 0;

  return `
    <div class="leaderboard-table-wrap ${compact ? "is-compact" : ""}">
      <table class="full-lb-table">
        <thead>
          <tr>
            <th class="col-rank">#</th>
            <th>Player</th>
            ${votedMap ? `<th class="col-num">Vote</th>` : ""}
            <th class="col-num">Right</th>
            <th class="col-num">Streak</th>
            <th class="col-mode">${esc(modeHeader)}</th>
            ${showSparkline && hasAnyHistory ? `<th class="col-spark">Trend</th>` : ""}
            <th class="col-score">Score</th>
            ${showModeration ? `<th class="col-actions"><span class="sr-only">Actions</span></th>` : ""}
          </tr>
        </thead>
        <tbody>
          ${board
            .map((p, i) => {
              const rank = p.rank || i + 1;
              const pct = Math.max(0, Math.min(100, Math.round((p.score / maxScore) * 100)));
              const modeCell = getModeStatHeaderAndCell(p).value;
              const hasVoted = votedMap ? Boolean(votedMap[p.id]) : false;
              const accuracyText =
                p.voteAttempts > 0 ? `${p.correctCount}/${p.voteAttempts} (${p.accuracyPct}%)` : `${p.correctCount}`;
              const streakText = p.bestStreak >= 2 ? `${p.bestStreak}×` : "—";
              const deltaHtml =
                showLastDelta && p.lastDelta !== 0
                  ? `<span class="${p.lastDelta > 0 ? "reveal-points" : "reveal-delta-neg"} lb-delta">${p.lastDelta > 0 ? `+${p.lastDelta}` : p.lastDelta}</span>`
                  : "";
              const rankClass = rank === 1 ? "is-rank-1" : rank === 2 ? "is-rank-2" : rank === 3 ? "is-rank-3" : "";

              return `
                <tr class="full-lb-row ${rankClass}">
                  <td class="col-rank"><span class="lb-rank-num">${rank}</span></td>
                  <td>
                    <div class="player-identity">
                      <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                      <div class="lb-player-cell">
                        <span class="player-name">${esc(p.name)} ${renderCoHostBadgeHtml(p.id)}</span>
                        <div class="lb-score-bar" aria-hidden="true">
                          <span class="lb-score-fill" style="width: ${pct}%; background-color: ${esc(p.color)};"></span>
                        </div>
                      </div>
                    </div>
                  </td>
                  ${
                    votedMap
                      ? `<td class="col-num"><span class="lb-vote-state ${hasVoted ? "is-voted" : ""}">${hasVoted ? "Locked" : "—"}</span></td>`
                      : ""
                  }
                  <td class="col-num">${esc(accuracyText)}</td>
                  <td class="col-num">${esc(streakText)}</td>
                  <td class="col-mode">${esc(modeCell)}</td>
                  ${
                    showSparkline && hasAnyHistory
                      ? `<td class="col-spark">${renderScoreSparklineSvg(p.scoreHistory, p.color)}</td>`
                      : ""
                  }
                  <td class="col-score">
                    <div class="lb-score-wrap">
                      ${deltaHtml}
                      <span class="lb-score-val">${p.score}</span>
                    </div>
                  </td>
                  ${
                    showModeration
                      ? `<td class="col-actions">
                          <div class="player-row-actions">
                            ${renderCoHostToggleBtnHtml(p.id)}
                            <button type="button" class="btn-subtle-link" data-kick-player="${esc(p.id)}" title="Remove ${esc(p.name)} (they can rejoin)">Remove</button>
                            ${
                              state.mode === "room"
                                ? `<button type="button" class="btn-danger-link" data-ban-player="${esc(p.id)}" title="Ban ${esc(p.name)} (blocks rejoining)">Ban</button>`
                                : ""
                            }
                          </div>
                        </td>`
                      : ""
                  }
                </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderHostLiveLeaderboardHtml() {
  const board = getDetailedLeaderboard(state);
  const subtitle =
    state.gameVariant === "mr_white"
      ? `Match ${state.mrWhite.roundNumber}`
      : state.gameVariant === "prompt_showdown"
        ? `Round ${state.showdown?.roundNumber || 1} of ${state.showdown?.totalRounds || state.showdownRoundCount}`
        : state.gameVariant === "music_bingo"
          ? `Track ${(state.bingo?.callIndex || 0) + 1} of ${(state.bingo?.callQueue || []).length}`
          : `Round ${Math.min(state.roundIndex + 1, Math.max(1, state.potOrder.length))} of ${state.potOrder.length}`;

  const showVoted = state.phase === "round" && state.roundSubPhase === "playing" && state.gameVariant !== "mr_white";

  return `
    <section class="surface-panel host-leaderboard-panel" id="host-live-leaderboard">
      <div class="host-lb-head">
        <div>
          <h2>Full leaderboard</h2>
          <p class="small-note" style="margin: 2px 0 0;">${esc(subtitle)} · ${board.length} ${board.length === 1 ? "player" : "players"}</p>
        </div>
        <button type="button" class="text-btn" id="btn-toggle-host-lb">${runtime.hostShowLeaderboard ? "Collapse" : "Expand"}</button>
      </div>
      ${
        runtime.hostShowLeaderboard
          ? renderFullLeaderboardHtml(board, {
              showModeration: true,
              showSparkline: state.roundHistory.length >= 2,
              showLastDelta: state.roundHistory.length >= 1,
              compact: true,
              votedMap: showVoted ? state.currentVotes : null,
            })
          : ""
      }
    </section>
  `;
}

function wireHostLiveLeaderboard() {
  const wrap = document.getElementById("host-live-leaderboard");
  if (!wrap) return;
  document.getElementById("btn-toggle-host-lb")?.addEventListener("click", () => {
    runtime.hostShowLeaderboard = !runtime.hostShowLeaderboard;
    const parent = wrap.parentElement;
    if (parent) {
      wrap.outerHTML = renderHostLiveLeaderboardHtml();
      wireHostLiveLeaderboard();
    }
  });
  wirePlayerModerationListeners(wrap);
}

function openScoreboardModal() {
  const board = getDetailedLeaderboard(state);
  const subtitle =
    state.gameVariant === "mr_white"
      ? `Music Mr. White · Match ${state.mrWhite.roundNumber}`
      : state.gameVariant === "prompt_showdown"
        ? `Prompt Showdown · Round ${state.showdown?.roundNumber || 1} of ${state.showdown?.totalRounds || state.showdownRoundCount}`
        : state.gameVariant === "music_bingo"
          ? `Music Bingo · Track ${(state.bingo?.callIndex || 0) + 1} of ${(state.bingo?.callQueue || []).length}`
          : state.gameVariant === "audio_twist"
            ? `Audio Twist · Round ${Math.min(state.roundIndex + 1, Math.max(1, (state.twist?.rounds || []).length))} of ${(state.twist?.rounds || []).length}`
            : `Round ${Math.min(state.roundIndex + 1, Math.max(1, state.potOrder.length))} of ${state.potOrder.length}`;
  dom.scoreboardModalBody.innerHTML = `
    <p class="small-note" style="margin-bottom: 12px;">${esc(subtitle)}</p>
    ${renderFullLeaderboardHtml(board, {
      showModeration: true,
      showSparkline: state.roundHistory.length >= 2,
      showLastDelta: state.roundHistory.length >= 1,
      compact: true,
    })}
    ${renderBannedPlayersHtml()}
  `;
  wirePlayerModerationListeners(dom.scoreboardModalBody);
  dom.scoreboardModal.classList.remove("hidden");
}

function closeScoreboardModal() {
  dom.scoreboardModal.classList.add("hidden");
}

/* ==========================================================================
   Host Kahoot Live Lobby Engine
   ========================================================================== */

function buildSanitizedPlayerView(playerId) {
  const counts = {};
  const mySlips = [];
  for (const s of state.slips) {
    counts[s.playerId] = (counts[s.playerId] || 0) + 1;
    if (s.playerId === playerId) mySlips.push(s);
  }

  const isMrWhiteVariant = state.gameVariant === "mr_white";
  const isClassicMrw = isClassicMrWhite(state);
  const mrw = state.mrWhite || {};
  const rolesMap = mrw.roles || {};
  const myRole = isMrWhiteVariant
    ? rolesMap[playerId] || (mrw.mrWhiteId === playerId ? "mr_white" : "civilian")
    : null;
  const isRealMrWhite = isMrWhiteVariant && myRole === "mr_white";
  const eliminatedList = Array.isArray(mrw.eliminated) ? mrw.eliminated : [];
  const myMrWhiteEliminated = eliminatedList.some((e) => e.playerId === playerId);
  const matchOver = Boolean(mrw.matchOver);

  // Secret song card for Classic 3-Group Mr. White (Civilians & Undercovers never see a role badge!)
  let secretSong = null;
  let showImpostorBadge = false;
  if (isMrWhiteVariant) {
    if (isClassicMrw) {
      if (myRole === "mr_white") {
        secretSong = null;
        showImpostorBadge = true;
      } else if (myRole === "undercover") {
        secretSong = mrw.undercoverSong || mrw.impostorSong || null;
        showImpostorBadge = false;
      } else {
        secretSong = mrw.civilianSong || null;
        showImpostorBadge = false;
      }
    } else {
      showImpostorBadge = isRealMrWhite;
    }
  }

  const aliveStats = isClassicMrw ? getMrWhiteAliveStats(state) : null;
  const aliveSet = new Set(aliveStats ? aliveStats.aliveIds : state.players.map((p) => p.id));

  let safeRound = null;
  if (state.phase === "round") {
    const slip = getCurrentSlip(state);
    const owner = slip?.playerId ? getPlayerById(state, slip.playerId) : null;
    const revealed =
      state.roundSubPhase === "reveal" ||
      state.roundSubPhase === "mrwhite_reveal" ||
      state.roundSubPhase === "showdown_reveal";
    const revealStage = state.roundSubPhase === "reveal" ? runtime.revealStage || "standings" : "standings";
    const revealVisible = revealed && !(state.roundSubPhase === "reveal" && revealStage === "suspense");
    const showSongs = revealVisible && (matchOver || !isClassicMrw);
    const latest = revealVisible ? state.roundHistory[state.roundHistory.length - 1] : null;
    const myEntry = latest?.voteBreakdown?.find((v) => v.voterId === playerId) || null;
    const accused = mrw.accusedId ? getPlayerById(state, mrw.accusedId) : null;
    const mrWhitePlayer = mrw.mrWhiteId ? getPlayerById(state, mrw.mrWhiteId) : null;
    const lastElimPlayer = mrw.lastEliminatedId ? getPlayerById(state, mrw.lastEliminatedId) : null;
    const pendingGuessPlayer = mrw.pendingMrWhiteGuessId ? getPlayerById(state, mrw.pendingMrWhiteGuessId) : null;
    const blind =
      state.hideTitleUntilReveal ||
      state.gameVariant === "audio_twist" ||
      (state.gameVariant === "hitster" && state.hitsterSource !== "players");

    safeRound = {
      roundNumber: isMrWhiteVariant ? mrw.roundNumber : state.roundIndex + 1,
      totalRounds: state.potOrder.length,
      listenIndex: mrw.listenIndex || 0,
      subPhase: state.roundSubPhase,
      revealStage,
      slipDrawn: true,
      revealed,
      isMySong: Boolean(revealVisible && slip?.playerId && slip.playerId === playerId),
      ownerId: slip?.playerId && (revealVisible || state.roundSubPhase === "mrwhite_listen") ? slip.playerId : null,
      ownerName: owner && (revealVisible || state.roundSubPhase === "mrwhite_listen") ? owner.name : null,
      releaseYear: revealVisible ? slip?.releaseYear || null : null,
      albumReleaseYear: revealVisible ? slip?.albumReleaseYear || null : null,
      originalYearFixed: revealVisible ? Boolean(slip?.originalYearFixed) : false,
      myGuessCorrect: Boolean(myEntry?.isCorrect),
      myTotalDelta: myEntry?.totalDelta ?? 0,
      myTimelinePlaced: Boolean(myEntry?.timelinePlaced),
      mySpeedBonus: Boolean(myEntry?.speedBonus),
      myArtistMatched: Boolean(myEntry?.artistMatched),
      myTitleMatched: Boolean(myEntry?.titleMatched),
      myBonusDelta: myEntry?.bonusDelta ?? 0,
      myEarnedChip: Boolean(myEntry?.earnedChip),
      sneakyBonusEarned: Boolean(revealVisible && slip?.playerId === playerId && latest?.sneakyAwarded),
      title: slip ? (revealVisible || !blind ? slip.title : "Mystery track") : "",
      artist: slip ? (revealVisible || !blind ? slip.artist : "Listen closely") : "",
      artwork: slip ? (revealVisible || !blind ? slip.artwork || "" : "") : "",
      accusedName: revealVisible ? accused?.name || "" : null,
      mrWhiteName: revealVisible ? mrWhitePlayer?.name || "" : null,
      caughtMrWhite: revealVisible ? Boolean(mrw.caughtMrWhite) : false,
      mrWhiteTheme: showSongs ? mrw.theme || "" : null,
      civilianSong: showSongs ? mrw.civilianSong : null,
      undercoverSong: showSongs ? mrw.undercoverSong || mrw.impostorSong : null,
      impostorSong: showSongs ? mrw.undercoverSong || mrw.impostorSong : null,
      speakingOrder: mrw.speakingOrder || [],
      // Classic 3-group Mr. White public state
      clueRound: mrw.clueRound || 1,
      aliveIds: [...aliveSet],
      eliminated: eliminatedList,
      tieCandidates: mrw.tieCandidates || [],
      revoteCount: mrw.revoteCount || 0,
      lastVoteTally: mrw.lastVoteTally || {},
      lastEliminatedId: mrw.lastEliminatedId || null,
      lastEliminatedName: lastElimPlayer?.name || null,
      lastEliminatedRole: mrw.lastEliminatedId ? mrw.lastEliminatedRole || null : null,
      lastEliminatedSkipped: Boolean(mrw.lastEliminatedSkipped),
      pendingMrWhiteGuessId: mrw.pendingMrWhiteGuessId || null,
      pendingMrWhiteGuessName: pendingGuessPlayer?.name || null,
      mrWhiteGuessText: mrw.mrWhiteGuessText || "",
      mrWhiteGuessAutoMatch: mrw.mrWhiteGuessAutoMatch ?? null,
      remainingUndercovers: aliveStats ? aliveStats.aliveUndercovers : 0,
      remainingMrWhites: aliveStats ? aliveStats.aliveMrWhites : 0,
      matchOver,
      winnerTeam: matchOver ? mrw.winnerTeam : null,
      winnerReason: matchOver ? mrw.winnerReason || "" : "",
      winnerIds: matchOver ? mrw.winnerIds || [] : [],
      allRoles: matchOver ? rolesMap : null,
    };
  }

  // Sanitized payloads for Prompt Showdown, Audio Twist, and Music Bingo
  let showdownView = null;
  if (state.gameVariant === "prompt_showdown") {
    const sd = state.showdown || {};
    const sdRevealed = state.roundSubPhase === "showdown_reveal";
    showdownView = {
      roundNumber: sd.roundNumber || 1,
      totalRounds: sd.totalRounds || state.showdownRoundCount || 5,
      currentPrompt: sd.currentPrompt || "",
      listenIndex: sd.listenIndex || 0,
      entries: (sd.entries || []).map((e) => ({
        id: e.id,
        title: e.title,
        artist: e.artist,
        artwork: e.artwork || "",
        isMine: e.playerId === playerId,
        ownerName: sdRevealed && state.showdownRevealOwners ? getPlayerById(state, e.playerId)?.name || "" : null,
      })),
      lastWinnerNames: sdRevealed
        ? (sd.lastWinnerIds || []).map((id) => getPlayerById(state, id)?.name).filter(Boolean)
        : [],
    };
  }

  let twistView = null;
  if (state.gameVariant === "audio_twist") {
    const twRound = getCurrentTwistRound(state);
    const twRevealed = state.roundSubPhase === "reveal";
    twistView = {
      twistStyle: state.twistStyle,
      deckLabel: state.twist?.deckLabel || getAudioTwistDeckLabel(state),
      twistType: twRound?.twistType || state.twistStyle,
      warpDirection: twRound?.warpDirection || "fast",
      trackB: twRevealed && twRound?.trackB ? { title: twRound.trackB.title, artist: twRound.trackB.artist } : null,
    };
  }

  let bingoView = null;
  if (state.gameVariant === "music_bingo") {
    const b = state.bingo || {};
    const curCall = b.callQueue?.[b.callIndex || 0] || null;
    const showCur = Boolean(b.currentRevealed || !state.bingoBlindMode);
    bingoView = {
      gridSize: state.bingoGridSize || 4,
      cardType: state.bingoCardType || "songs",
      winPattern: state.bingoWinPattern || "line",
      blindMode: Boolean(state.bingoBlindMode),
      callIndex: b.callIndex || 0,
      totalCalls: (b.callQueue || []).length,
      currentRevealed: Boolean(b.currentRevealed),
      currentCall: curCall && showCur ? { title: curCall.title, artist: curCall.artist } : null,
      winners: b.winners || [],
      myCard: b.cards?.[playerId] || [],
      myMarks: b.marks?.[playerId] || [],
      myLastFalseSquares: b.lastFalseSquares?.[playerId] || [],
      myHasPattern: hasPlayerCompletedBingoPattern(state, playerId),
      poolLabel: b.poolLabel || getBingoPoolLabel(state),
    };
  }

  return {
    code: state.roomCode,
    phase: state.phase,
    gameVariant: state.gameVariant,
    hitsterSource: state.hitsterSource,
    hitsterStyle: state.hitsterStyle,
    hitsterAlsoGuessOwner: state.hitsterAlsoGuessOwner,
    hitsterDeckLabel: getHitsterDeckLabel(state),
    hitsterBonusGuessEnabled: Boolean(state.hitsterBonusGuessEnabled),
    hitsterYearGrace: Number(state.hitsterYearGrace) || 0,
    hitsterAnchorYear: state.hitsterAnchorYear || 2000,
    hitsterYearMin: state.hitsterYearMin || 1960,
    hitsterYearMax: state.hitsterYearMax || 2026,
    mrWhiteStyle: state.mrWhiteStyle,
    mrWhiteLastChanceEnabled: Boolean(state.mrWhiteLastChanceEnabled),
    timerSeconds: state.timerSeconds,
    doubleDownEnabled: state.doubleDownEnabled,
    roundStartedAt: state.roundStartedAt,
    songsPerPlayer: getRequiredSlipsPerPlayer(state),
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players.map(({ clientId, ...rest }) => rest),
    coHostPlayerId: state.coHostPlayerId || null,
    isCoHost: Boolean(playerId && state.coHostPlayerId === playerId),
    submissionCounts: counts,
    mySlips,
    myTimeline: state.timelines[playerId] || createStarterTimeline(state.hitsterAnchorYear || 2000),
    myChips: state.doubleDownChips[playerId] ?? 2,
    isMrWhite: showImpostorBadge,
    myMrWhiteEliminated,
    myMrWhiteRole: myMrWhiteEliminated || matchOver || isRealMrWhite ? myRole : null,
    secretSong,
    secretTheme: isMrWhiteVariant && state.mrWhiteStyle === "theme_bring" && !isRealMrWhite ? mrw.theme || "" : null,
    showdown: showdownView,
    twist: twistView,
    bingo: bingoView,
    currentRound: safeRound,
    myVote: state.currentVotes[playerId] || null,
    myVoteMeta: state.currentVoteMeta[playerId] || {},
    voteCount: Object.keys(state.currentVotes).filter((vid) => !isClassicMrw || aliveSet.has(vid)).length,
    scores: state.scores,
  };
}

async function openKahootHostRoom({ preferredPin = "", keepPhase = false } = {}) {
  closeHostRoom();
  runtime.roomOpening = true;
  render();

  const host = new KahootRoomHost({
    buildPlayerView: (playerId) => buildSanitizedPlayerView(playerId),
    onPlayerJoin: ({ name, color, playerId, clientId }) => {
      const cleanName = String(name || "").trim().slice(0, 28);
      if (!cleanName) return null;

      const cleanClientId = String(clientId || "").trim().slice(0, 64);
      if (isPlayerBanned(state, { playerId, clientId: cleanClientId, name: cleanName })) {
        return {
          banned: true,
          message: "You are banned from this game by the host.",
        };
      }

      let existing =
        (playerId && state.players.find((p) => p.id === playerId)) ||
        state.players.find((p) => p.name.toLowerCase() === cleanName.toLowerCase());

      if (!existing) {
        existing = {
          id: uid("p"),
          name: cleanName,
          color: color || PLAYER_COLORS[state.players.length % PLAYER_COLORS.length],
          clientId: cleanClientId,
        };
        state.players.push(existing);
        ensurePlayerExtras(state, existing.id);
        if (state.gameVariant === "music_bingo" && state.phase === "round") {
          ensurePlayerBingoCard(state, existing.id);
        }
        playSlipDrop();
        showToast(`${cleanName} joined the Live Lobby!`, "success");
      } else if (cleanClientId) {
        existing.clientId = cleanClientId;
      }
      if (state.gameVariant === "mr_white" && state.mrWhiteStyle === "theme_bring" && state.phase === "collect" && state.players.length >= 3 && !state.mrWhite.mrWhiteId) {
        assignMrWhiteRoles(state);
      }
      saveGameState(state);
      render();
      const { clientId: _hiddenClientId, ...safePlayer } = existing;
      return { player: safePlayer };
    },
    onPlayerSubmit: (playerId, slips, playerName = "") => {
      const canSubmit =
        state.phase === "collect" ||
        (state.gameVariant === "prompt_showdown" && state.phase === "round" && state.roundSubPhase === "showdown_submit");
      if (!canSubmit) return 0;
      let targetPlayer = state.players.find((p) => p.id === playerId);
      if (!targetPlayer && playerName) {
        targetPlayer = state.players.find((p) => p.name.toLowerCase() === String(playerName).trim().toLowerCase());
      }
      const resolvedId = targetPlayer ? targetPlayer.id : playerId;
      const limit = getRequiredSlipsPerPlayer(state);
      state.slips = state.slips.filter((s) => s.playerId !== resolvedId);
      let added = 0;
      for (const s of slips.slice(0, limit)) {
        const res = addSlipToPot(state, resolvedId, s);
        if (res.ok) added += 1;
      }
      playSlipDrop();
      saveGameState(state);
      render();
      syncHostMirrorToLocal().catch(() => {});
      return added;
    },
    onPlayerVote: (voterId, payload) => {
      const votingOpen =
        state.phase === "round" &&
        (state.roundSubPhase === "playing" ||
          state.roundSubPhase === "mrwhite_vote" ||
          state.roundSubPhase === "showdown_vote");
      if (votingOpen) {
        castVote(state, voterId, payload);
        playVoteLock();
        saveGameState(state);
        render();
      }
    },
    onPlayerAction: (playerId, action, payload) => {
      handleIncomingPlayerAction(playerId, action, payload);
    },
    onMrWhiteGuess: (playerId, guessText) => {
      if (
        state.phase === "round" &&
        state.roundSubPhase === "mrwhite_eliminated" &&
        state.mrWhite?.pendingMrWhiteGuessId === playerId &&
        guessText
      ) {
        const res = submitMrWhiteLastChanceGuess(state, guessText);
        if (res.matched) {
          playRevealChord();
          showToast("Mr. White nailed the Civilians' song!", "success");
        } else {
          playVoteLock();
          showToast(`Mr. White submitted a guess: "${res.guessText}"`);
        }
        saveGameState(state);
        render();
        syncHostMirrorToLocal().catch(() => {});
      }
    },
    onPlayerSearch: async (query) => {
      const q = String(query || "").trim();
      if (!q) return [];
      // Only proxy over PeerJS when Host is connected to Spotify (gives phones real Spotify catalog!)
      if (!runtime.spotifyConnected) return null;
      try {
        return await searchTracksUnified(q, true);
      } catch {
        return null;
      }
    },
    onStatusChange: ({ transport, connected }) => {
      runtime.roomTransport = transport;
      runtime.roomSignalingConnected = connected !== false;
      const statusEl = document.getElementById("lobby-signal-status");
      if (statusEl) {
        statusEl.className = `lobby-signal-pill ${runtime.roomSignalingConnected ? "is-live" : "is-reconnecting"}`;
        statusEl.innerHTML = runtime.roomSignalingConnected
          ? `<span class="lobby-signal-dot" aria-hidden="true"></span>Lobby live`
          : `<span class="lobby-signal-dot" aria-hidden="true"></span>Reconnecting lobby... <button type="button" class="text-btn" id="btn-retry-lobby-signal" style="padding: 0 6px; font-size: 0.78rem;">Retry</button>`;
        document.getElementById("btn-retry-lobby-signal")?.addEventListener("click", () => {
          runtime.roomHost?.reconnectSignaling();
        });
      }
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
      if (state.gameVariant === "mr_white" && state.mrWhiteStyle === "theme_bring" && state.players.length >= 3) {
        assignMrWhiteRoles(state);
      }
    }
    saveGameState(state);
    startLocalHostMirrorPolling();
    syncHostMirrorToLocal().catch(() => {});
    showToast(
      keepPhase
        ? `Restored Live Lobby PIN ${formatPinDisplay(res.pin)}.`
        : `Live Lobby open! Game PIN: ${formatPinDisplay(res.pin)}.`,
      "success"
    );
  } catch (err) {
    host.close();
    showToast(err.message || "Could not open Live Lobby.", "error");
  } finally {
    runtime.roomOpening = false;
    render();
  }
}

function handleIncomingPlayerAction(playerId, action, payload = {}) {
  if (action === "cohost_cmd") {
    handleCoHostCommand(playerId, String(payload?.command || ""), payload?.payload || {});
    return;
  }
  if (state.gameVariant === "music_bingo" && state.phase === "round") {
    if (action === "bingo_daub") {
      toggleBingoMark(state, playerId, payload.cellIndex);
      playVoteLock();
      saveGameState(state);
      render();
      syncHostMirrorToLocal().catch(() => {});
      return;
    }
    if (action === "bingo_claim") {
      const res = claimMusicBingo(state, playerId);
      if (res.ok && res.valid) {
        playRevealChord();
        showToast(state.bingo.lastEvent?.message || "BINGO!", "success");
      } else if (res.ok && !res.valid) {
        playTimerEnd();
        showToast(state.bingo.lastEvent?.message || "False Bingo!", "error");
      }
      saveGameState(state);
      render();
      syncHostMirrorToLocal().catch(() => {});
    }
  }
}

function getNewModeHelpers() {
  const pinBadgeText = state.mode === "room" && state.roomCode ? ` · PIN ${formatPinDisplay(state.roomCode)}` : "";
  return {
    dom,
    esc,
    pinBadgeText,
    showToast,
    saveGameState,
    render,
    persistAndRender,
    openSpotifyModal,
    refreshSpotifyPlaylists,
    openScoreboardModal,
    stopPreviewAudio,
    autoPlayAndTrackSlip,
    renderBlitzBarHtml,
    renderVoteStatusBarHtml,
    wireVoteStatusBar,
    syncAutoRevealCountdown,
    clearAutoRevealCountdown,
    renderSearchResultsHtml,
    wireSongEntryListeners,
    wirePhoneReconnect,
    renderPhoneClient,
  };
}

async function handleCoHostCommand(playerId, command, payload = {}) {
  if (state.mode !== "room" || !playerId || state.coHostPlayerId !== playerId) {
    return { ok: false, error: "You are not the assigned co-host." };
  }
  const actorName = getPlayerById(state, playerId)?.name || "Co-host";

  switch (command) {
    case "start_game": {
      if (state.phase !== "lobby" && state.phase !== "collect") return { ok: false };
      if (state.gameVariant === "prompt_showdown") {
        const res = startPromptShowdownGame(state);
        if (!res.ok) {
          showToast(res.error, "error");
          return res;
        }
        playPaperDraw();
        persistAndRender({ clearVotes: true, clearSubmissions: true });
        showToast(`${actorName} started Prompt Showdown!`, "success");
        return { ok: true };
      }
      if (state.gameVariant === "audio_twist") {
        const deckRes = populateAudioTwistDeck(state);
        if (!deckRes.ok) {
          showToast(deckRes.error, "error");
          return deckRes;
        }
        finalizeAndShufflePot(state, { skipShuffle: true });
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        showToast(`${actorName} started Audio Twist!`, "success");
        return { ok: true };
      }
      if (state.gameVariant === "music_bingo") {
        const res = startMusicBingoGame(state);
        if (!res.ok) {
          showToast(res.error, "error");
          return res;
        }
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        autoPlayAndTrackSlip(getCurrentSlip(state));
        showToast(`${actorName} dealt Music Bingo cards!`, "success");
        return { ok: true };
      }
      if (state.gameVariant === "hitster" && state.hitsterSource !== "players") {
        const ok = await prepareAndLaunchHitsterDeck();
        if (!ok) return { ok: false };
        playPaperDraw();
        persistAndRender();
        showToast(`${actorName} started Hitster!`, "success");
        return { ok: true };
      }
      if (state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring") {
        const roleRes = assignMrWhiteRoles(state);
        if (!roleRes.ok) {
          showToast(roleRes.error, "error");
          return roleRes;
        }
        finalizeMrWhiteCardGame(state, { preserveScores: state.mrWhite.roundNumber > 1 });
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        showToast(`${actorName} dealt Mr. White cards!`, "success");
        return { ok: true };
      }
      const res = finalizeAndShufflePot(state, {
        preserveScores: state.gameVariant === "mr_white" && state.mrWhite.roundNumber > 1,
      });
      if (!res.ok) {
        showToast(res.error, "error");
        return res;
      }
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      showToast(`${actorName} sealed the pot and started the game!`, "success");
      return { ok: true };
    }
    case "reveal_round": {
      if (state.phase !== "round") return { ok: false };
      if (state.gameVariant === "prompt_showdown") {
        if (state.roundSubPhase !== "showdown_vote") return { ok: false };
        clearAutoRevealCountdown();
        revealCurrentRound(state);
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} revealed the showdown votes!`);
        return { ok: true };
      }
      if (state.gameVariant === "music_bingo") {
        if (!state.bingo) return { ok: false };
        state.bingo.currentRevealed = true;
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} revealed the current track.`);
        return { ok: true };
      }
      if (state.roundSubPhase !== "playing") return { ok: false };
      const slip = getCurrentSlip(state);
      if (!slip) return { ok: false };
      clearAutoRevealCountdown();
      revealCurrentRound(state);
      startRoundRevealSequence(slip);
      showToast(`${actorName} revealed the round!`);
      return { ok: true };
    }
    case "skip_to_standings": {
      if (state.phase !== "round" || state.roundSubPhase !== "reveal") return { ok: true };
      if (runtime.revealStage === "standings") return { ok: true };
      clearRevealTimers();
      runtime.revealStage = "standings";
      persistAndRender();
      return { ok: true };
    }
    case "next_round": {
      if (state.phase !== "round") return { ok: false };
      clearRevealTimers();
      clearAutoRevealCountdown();
      stopPreviewAudio();
      if (state.gameVariant === "music_bingo") {
        const b = state.bingo;
        if (!b || !Array.isArray(b.callQueue)) return { ok: false };
        if (b.callIndex + 1 < b.callQueue.length) {
          b.callIndex += 1;
          b.currentRevealed = false;
          state.roundIndex = b.callIndex;
          playPaperDraw();
          persistAndRender();
          autoPlayAndTrackSlip(getCurrentSlip(state));
          showToast(`${actorName} played the next Bingo track.`);
        } else {
          state.phase = "finished";
          playRevealChord();
          persistAndRender();
          showToast(`${actorName} finished Music Bingo!`);
        }
        return { ok: true };
      }
      const hasNext = advanceToNextRound(state);
      if (hasNext) {
        playPaperDraw();
        runtime.blitzEndBeepedFor = null;
        runtime.revealStage = "standings";
        persistAndRender({ clearVotes: true });
        autoPlayAndTrackSlip(getCurrentSlip(state));
        showToast(`${actorName} moved to the next round.`);
      } else {
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} opened the final podium!`);
      }
      return { ok: true };
    }
    case "skip_round": {
      if (state.phase !== "round") return { ok: false };
      clearRevealTimers();
      clearAutoRevealCountdown();
      stopPreviewAudio();
      const hasNext = advanceToNextRound(state);
      if (hasNext) {
        playPaperDraw();
        runtime.blitzEndBeepedFor = null;
        runtime.revealStage = "standings";
        persistAndRender({ clearVotes: true });
        autoPlayAndTrackSlip(getCurrentSlip(state));
        showToast(`${actorName} skipped to the next round.`);
      } else {
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} skipped to the final podium.`);
      }
      return { ok: true };
    }
    case "skip_to_podium": {
      if (state.phase !== "round") return { ok: false };
      clearRevealTimers();
      clearAutoRevealCountdown();
      stopPreviewAudio();
      state.phase = "finished";
      state.currentVotes = {};
      state.currentVoteMeta = {};
      state.roundStartedAt = null;
      playRevealChord();
      persistAndRender({ clearVotes: true });
      showToast(`${actorName} ended the game and opened the podium.`);
      return { ok: true };
    }
    case "mrwhite_start_vote": {
      if (state.phase !== "round" || state.gameVariant !== "mr_white") return { ok: false };
      if (state.roundSubPhase !== "mrwhite_discuss" && state.roundSubPhase !== "mrwhite_cards") return { ok: false };
      startMrWhiteVoting(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      showToast(`${actorName} opened the elimination vote!`);
      return { ok: true };
    }
    case "mrwhite_tally": {
      if (state.phase !== "round" || state.gameVariant !== "mr_white") return { ok: false };
      if (state.roundSubPhase !== "mrwhite_vote") return { ok: false };
      clearAutoRevealCountdown();
      if (state.mrWhiteStyle === "theme_bring") {
        revealMrWhiteVote(state);
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} revealed the Mr. White vote!`);
      } else {
        tallyMrWhiteEliminationVote(state);
        playRevealChord();
        persistAndRender();
        showToast(`${actorName} tallied the votes!`);
      }
      return { ok: true };
    }
    case "mrwhite_next_clue": {
      if (state.phase !== "round" || state.gameVariant !== "mr_white") return { ok: false };
      if (state.roundSubPhase === "mrwhite_tie") {
        skipMrWhiteTieElimination(state);
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        showToast(`${actorName} skipped elimination and started the next clue round.`);
        return { ok: true };
      }
      if (state.roundSubPhase === "mrwhite_eliminated") {
        advanceMrWhiteClueRound(state);
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        showToast(`${actorName} started the next clue round.`);
        return { ok: true };
      }
      return { ok: false };
    }
    case "mrwhite_rematch": {
      if (state.phase !== "round" || state.gameVariant !== "mr_white" || state.roundSubPhase !== "mrwhite_reveal") {
        return { ok: false };
      }
      startNextMrWhiteRound(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true, clearSubmissions: true });
      showToast(`${actorName} started the next Mr. White match!`, "success");
      return { ok: true };
    }
    case "showdown_start_listen": {
      if (state.phase !== "round" || state.gameVariant !== "prompt_showdown") return { ok: false };
      if (state.roundSubPhase !== "showdown_submit") return { ok: false };
      const entries = (state.slips || []).filter((s) => s.title);
      if (entries.length === 0) {
        showToast("Wait for at least 1 song before listening.", "error");
        return { ok: false };
      }
      state.showdown.entries = entries.sort(() => Math.random() - 0.5);
      state.showdown.listenIndex = 0;
      state.roundSubPhase = "showdown_listen";
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      autoPlayAndTrackSlip(state.showdown.entries[0]);
      showToast(`${actorName} started listening to the entries!`);
      return { ok: true };
    }
    case "showdown_next_song": {
      if (state.phase !== "round" || state.gameVariant !== "prompt_showdown") return { ok: false };
      if (state.roundSubPhase !== "showdown_listen") return { ok: false };
      const entries = state.showdown?.entries || [];
      if ((state.showdown?.listenIndex || 0) + 1 < entries.length) {
        state.showdown.listenIndex = (state.showdown.listenIndex || 0) + 1;
        stopPreviewAudio();
        playPaperDraw();
        persistAndRender();
        autoPlayAndTrackSlip(entries[state.showdown.listenIndex]);
      } else {
        stopPreviewAudio();
        state.roundSubPhase = "showdown_vote";
        state.roundStartedAt = Date.now();
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        showToast(`${actorName} opened voting!`);
      }
      return { ok: true };
    }
    case "showdown_start_vote": {
      if (state.phase !== "round" || state.gameVariant !== "prompt_showdown") return { ok: false };
      if (state.roundSubPhase !== "showdown_listen") return { ok: false };
      stopPreviewAudio();
      state.roundSubPhase = "showdown_vote";
      state.roundStartedAt = Date.now();
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      showToast(`${actorName} opened voting!`);
      return { ok: true };
    }
    case "play_again": {
      if (state.phase !== "finished") return { ok: false };
      resetForRematch(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true, clearSubmissions: true });
      showToast(`${actorName} started a rematch!`, "success");
      return { ok: true };
    }
    default:
      return { ok: false, error: "Unknown host command." };
  }
}

async function syncHostMirrorToLocal({ clearVotes = false, clearSubmissions = false } = {}) {
  if (!runtime.roomHost || !state.roomCode) return;
  const slip = state.phase === "round" ? getCurrentSlip(state) : null;
  const owner = slip?.playerId ? getPlayerById(state, slip.playerId) : null;
  const accused = state.mrWhite?.accusedId ? getPlayerById(state, state.mrWhite.accusedId) : null;
  const mrWhitePlayer = state.mrWhite?.mrWhiteId ? getPlayerById(state, state.mrWhite.mrWhiteId) : null;
  const revealed =
    state.roundSubPhase === "reveal" ||
    state.roundSubPhase === "mrwhite_reveal" ||
    state.roundSubPhase === "showdown_reveal";

  const bingoHasPattern = {};
  if (state.gameVariant === "music_bingo") {
    for (const p of state.players) {
      bingoHasPattern[p.id] = hasPlayerCompletedBingoPattern(state, p.id);
    }
  }
  const curBingoCall = state.bingo?.callQueue?.[state.bingo?.callIndex || 0] || null;
  const showBingoCur = Boolean(state.bingo?.currentRevealed || !state.bingoBlindMode);
  const twRound = state.gameVariant === "audio_twist" ? getCurrentTwistRound(state) : null;

  await runtime.roomHost.syncLocalMirror({
    phase: state.phase,
    gameVariant: state.gameVariant,
    hitsterSource: state.hitsterSource,
    hitsterStyle: state.hitsterStyle,
    hitsterAlsoGuessOwner: state.hitsterAlsoGuessOwner,
    hitsterDeckLabel: getHitsterDeckLabel(state),
    hitsterBonusGuessEnabled: Boolean(state.hitsterBonusGuessEnabled),
    hitsterYearGrace: Number(state.hitsterYearGrace) || 0,
    hitsterAnchorYear: state.hitsterAnchorYear || 2000,
    hitsterYearMin: state.hitsterYearMin || 1960,
    hitsterYearMax: state.hitsterYearMax || 2026,
    mrWhiteStyle: state.mrWhiteStyle,
    mrWhiteAutoRoles: Boolean(state.mrWhiteAutoRoles),
    mrWhiteUndercoverCount: Number(state.mrWhiteUndercoverCount) || 0,
    mrWhiteMrWhiteCount: Number(state.mrWhiteMrWhiteCount) || 0,
    mrWhiteLastChanceEnabled: Boolean(state.mrWhiteLastChanceEnabled),
    mrWhiteProtectFirstSpeaker: Boolean(state.mrWhiteProtectFirstSpeaker),
    mrWhiteTieRule: state.mrWhiteTieRule || "revote",
    timerSeconds: state.timerSeconds,
    doubleDownEnabled: state.doubleDownEnabled,
    roundStartedAt: state.roundStartedAt,
    songsPerPlayer: getRequiredSlipsPerPlayer(state),
    hideTitleUntilReveal: state.hideTitleUntilReveal,
    players: state.players,
    coHostPlayerId: state.coHostPlayerId || null,
    bannedPlayers: state.bannedPlayers || [],
    scores: state.scores,
    doubleDownChips: state.doubleDownChips,
    timelines: state.timelines,
    mrWhite: state.mrWhite,
    showdown:
      state.gameVariant === "prompt_showdown"
        ? {
            roundNumber: state.showdown?.roundNumber || 1,
            totalRounds: state.showdown?.totalRounds || state.showdownRoundCount || 5,
            currentPrompt: state.showdown?.currentPrompt || "",
            listenIndex: state.showdown?.listenIndex || 0,
            entries: (state.showdown?.entries || []).map((e) => ({
              id: e.id,
              title: e.title,
              artist: e.artist,
              artwork: e.artwork || "",
            })),
            lastWinnerNames:
              state.roundSubPhase === "showdown_reveal"
                ? (state.showdown?.lastWinnerIds || []).map((id) => getPlayerById(state, id)?.name).filter(Boolean)
                : [],
          }
        : null,
    twist:
      state.gameVariant === "audio_twist"
        ? {
            twistStyle: state.twistStyle,
            deckLabel: state.twist?.deckLabel || getAudioTwistDeckLabel(state),
            twistType: twRound?.twistType || state.twistStyle,
            warpDirection: twRound?.warpDirection || "fast",
            trackB:
              state.roundSubPhase === "reveal" && twRound?.trackB
                ? { title: twRound.trackB.title, artist: twRound.trackB.artist }
                : null,
          }
        : null,
    bingo:
      state.gameVariant === "music_bingo"
        ? {
            gridSize: state.bingoGridSize || 4,
            cardType: state.bingoCardType || "songs",
            winPattern: state.bingoWinPattern || "line",
            blindMode: Boolean(state.bingoBlindMode),
            callIndex: state.bingo?.callIndex || 0,
            totalCalls: (state.bingo?.callQueue || []).length,
            currentRevealed: Boolean(state.bingo?.currentRevealed),
            currentCall: curBingoCall && showBingoCur ? { title: curBingoCall.title, artist: curBingoCall.artist } : null,
            winners: state.bingo?.winners || [],
            cards: state.bingo?.cards || {},
            marks: state.bingo?.marks || {},
            lastFalseSquares: state.bingo?.lastFalseSquares || {},
            hasPattern: bingoHasPattern,
            poolLabel: state.bingo?.poolLabel || getBingoPoolLabel(state),
          }
        : null,
    clearVotes,
    clearSubmissions,
    currentRound:
      state.phase === "round"
        ? {
            roundNumber: state.gameVariant === "mr_white" ? state.mrWhite.roundNumber : state.roundIndex + 1,
            totalRounds: state.potOrder.length,
            subPhase: state.roundSubPhase,
            revealStage: state.roundSubPhase === "reveal" ? runtime.revealStage || "standings" : "standings",
            listenIndex: state.mrWhite?.listenIndex || 0,
            slipDrawn: true,
            revealed,
            showOwner: state.roundSubPhase === "mrwhite_listen",
            ownerId: slip?.playerId || null,
            ownerName: owner?.name || "",
            releaseYear: slip?.releaseYear || null,
            title: slip?.title || "",
            artist: slip?.artist || "",
            artwork: slip?.artwork || "",
            accusedName: accused?.name || "",
            mrWhiteName: mrWhitePlayer?.name || "",
            caughtMrWhite: Boolean(state.mrWhite?.caughtMrWhite),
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
      if (isPlayerBanned(state, { playerId: rp.id, clientId: rp.clientId || "", name: rp.name })) {
        continue;
      }
      const existing = state.players.find((p) => p.id === rp.id);
      if (!existing) {
        state.players.push({
          id: rp.id,
          name: rp.name,
          color: rp.color || PLAYER_COLORS[state.players.length % PLAYER_COLORS.length],
          clientId: rp.clientId || "",
        });
        ensurePlayerExtras(state, rp.id);
        changed = true;
      } else if (rp.clientId && !existing.clientId) {
        existing.clientId = rp.clientId;
      }
    }

    if (state.gameVariant === "mr_white" && state.mrWhiteStyle === "theme_bring" && state.phase === "collect" && state.players.length >= 3 && !state.mrWhite.mrWhiteId) {
      assignMrWhiteRoles(state);
      changed = true;
    }

    const canCollectSub =
      state.phase === "collect" ||
      (state.gameVariant === "prompt_showdown" && state.phase === "round" && state.roundSubPhase === "showdown_submit");
    if (canCollectSub && Array.isArray(room.submissions) && room.submissions.length > 0) {
      const localPids = new Set(room.submissions.map((s) => s.playerId));
      const kept = state.slips.filter((s) => !localPids.has(s.playerId));
      const merged = [...kept, ...room.submissions];
      if (JSON.stringify(merged) !== JSON.stringify(state.slips)) {
        state.slips = merged;
        changed = true;
      }
    }

    const votingOpen =
      state.phase === "round" &&
      (state.roundSubPhase === "playing" ||
        state.roundSubPhase === "mrwhite_vote" ||
        state.roundSubPhase === "showdown_vote");
    if (votingOpen && room.votes) {
      for (const [vid, rawVote] of Object.entries(room.votes)) {
        const payload = typeof rawVote === "string" ? { guessedPlayerId: rawVote } : rawVote;
        const prev = state.currentVoteMeta[vid] || {};
        if (
          prev.guessedPlayerId !== payload.guessedPlayerId ||
          prev.yearGuess !== payload.yearGuess ||
          prev.timelineSlot !== payload.timelineSlot ||
          (prev.artistGuess || "") !== (payload.artistGuess || "") ||
          (prev.titleGuess || "") !== (payload.titleGuess || "") ||
          (prev.guessA || "") !== (payload.guessA || "") ||
          (prev.guessB || "") !== (payload.guessB || "") ||
          (prev.entryId || "") !== (payload.entryId || "") ||
          Boolean(prev.doubleDown) !== Boolean(payload.doubleDown)
        ) {
          castVote(state, vid, payload);
          changed = true;
        }
      }
    }

    if (Array.isArray(room.actions) && room.actions.length > 0) {
      for (const act of room.actions) {
        if (!act?.id || runtime.handledLocalActionIds.has(act.id)) continue;
        runtime.handledLocalActionIds.add(act.id);
        handleIncomingPlayerAction(act.playerId, act.action, act.payload || {});
      }
    }

    if (
      state.phase === "round" &&
      state.roundSubPhase === "mrwhite_eliminated" &&
      state.mrWhite?.pendingMrWhiteGuessId &&
      room.mrWhiteGuessSubmission &&
      room.mrWhiteGuessSubmission.playerId === state.mrWhite.pendingMrWhiteGuessId &&
      room.mrWhiteGuessSubmission.submittedAt &&
      room.mrWhiteGuessSubmission.submittedAt !== runtime.lastHandledGuessStamp
    ) {
      runtime.lastHandledGuessStamp = room.mrWhiteGuessSubmission.submittedAt;
      const res = submitMrWhiteLastChanceGuess(state, room.mrWhiteGuessSubmission.guess);
      if (res.matched) playRevealChord();
      changed = true;
    }

    if (changed) {
      saveGameState(state);
      render();
      syncHostMirrorToLocal().catch(() => {});
    }
  }, 1600);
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
    clearAutoRevealCountdown();
    renderPhoneClient();
    return;
  }

  if (!getActiveVotingRoundKey()) {
    clearAutoRevealCountdown();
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
   Visual Helpers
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

function renderRoleBadgeHtml(role) {
  const cls = role === "mr_white" ? "is-mrwhite" : role === "undercover" ? "is-undercover" : "is-civilian";
  return `<span class="role-badge ${cls}">${esc(getMrWhiteRoleLabel(role))}</span>`;
}

function buildSongLookupLinksHtml(song) {
  if (!song || !song.title) return "";
  const query = `${song.title} ${song.artist || ""}`.trim();
  const spotifyUrl = buildSpotifyOpenUrl(song);
  const ytUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
  return `
    <div class="mrw-song-lookup-row">
      <a class="mrw-lookup-link" href="${esc(spotifyUrl)}" target="_blank" rel="noopener">Look up on Spotify ↗</a>
      <a class="mrw-lookup-link" href="${esc(ytUrl)}" target="_blank" rel="noopener">Search YouTube ↗</a>
    </div>
  `;
}

function renderMrWhiteRoleConfigHtml(playerCount, { showHeader = true } = {}) {
  const hasRealCount = playerCount >= 3;
  const previewN = hasRealCount ? playerCount : Math.max(5, (Number(state.mrWhiteUndercoverCount) || 0) + (Number(state.mrWhiteMrWhiteCount) || 0) + 3);
  const counts = computeMrWhiteRoleCounts(previewN, state);
  const auto = state.mrWhiteAutoRoles !== false;

  const canDecUc = !auto && counts.undercovers > 0 && (counts.undercovers - 1 + counts.mrWhites >= 1);
  const canIncUc = !auto && (hasRealCount ? counts.undercovers < counts.maxUndercovers : counts.undercovers < 6);
  const canDecMw = !auto && counts.mrWhites > 0 && (counts.undercovers + counts.mrWhites - 1 >= 1);
  const canIncMw = !auto && (hasRealCount ? counts.mrWhites < counts.maxMrWhites : counts.mrWhites < 4);

  return `
    <div class="mrw-role-box">
      ${showHeader ? `<label style="display:block; font-size: var(--text-sm); font-weight: 600; color: var(--text-muted); margin-bottom: 8px;">Group sizes (Civilians, Undercovers, Mr. White)</label>` : ""}
      <div class="segmented" role="radiogroup" aria-label="Role balance mode">
        <input type="radio" name="mrWhiteAutoRoles" id="mrw-roles-auto" value="auto" ${auto ? "checked" : ""} />
        <label for="mrw-roles-auto">Auto balance</label>
        <input type="radio" name="mrWhiteAutoRoles" id="mrw-roles-custom" value="custom" ${!auto ? "checked" : ""} />
        <label for="mrw-roles-custom">Custom counts</label>
      </div>

      <div class="mrw-role-grid">
        <div class="mrw-role-tile">
          ${renderRoleBadgeHtml("civilian")}
          <div class="mrw-role-count">${hasRealCount ? counts.civilians : auto ? "Auto" : "Rest"}</div>
          <span class="small-note">Same song (majority)</span>
        </div>

        <div class="mrw-role-tile">
          ${renderRoleBadgeHtml("undercover")}
          ${
            auto
              ? `<div class="mrw-role-count">${hasRealCount ? counts.undercovers : "Auto"}</div>`
              : `<div class="mrw-stepper">
                  <button type="button" class="mrw-step-btn" data-mrw-step="uc-dec" aria-label="Decrease Undercovers" ${canDecUc ? "" : "disabled"}>−</button>
                  <span class="mrw-role-count">${counts.undercovers}</span>
                  <button type="button" class="mrw-step-btn" data-mrw-step="uc-inc" aria-label="Increase Undercovers" ${canIncUc ? "" : "disabled"}>+</button>
                </div>`
          }
          <span class="small-note">Related twin song</span>
        </div>

        <div class="mrw-role-tile">
          ${renderRoleBadgeHtml("mr_white")}
          ${
            auto
              ? `<div class="mrw-role-count">${hasRealCount ? counts.mrWhites : "Auto"}</div>`
              : `<div class="mrw-stepper">
                  <button type="button" class="mrw-step-btn" data-mrw-step="mw-dec" aria-label="Decrease Mr. White" ${canDecMw ? "" : "disabled"}>−</button>
                  <span class="mrw-role-count">${counts.mrWhites}</span>
                  <button type="button" class="mrw-step-btn" data-mrw-step="mw-inc" aria-label="Increase Mr. White" ${canIncMw ? "" : "disabled"}>+</button>
                </div>`
          }
          <span class="small-note">No song (bluff!)</span>
        </div>
      </div>

      <p class="small-note" style="margin-top: 10px;">
        ${
          hasRealCount
            ? `With <strong>${playerCount} players</strong>: ${counts.civilians} Civilian${counts.civilians === 1 ? "" : "s"}, ${counts.undercovers} Undercover${counts.undercovers === 1 ? "" : "s"}, and ${counts.mrWhites} Mr. White. Undercovers are always fewer than Civilians.`
            : auto
              ? "Auto balance scales roles cleanly once players join (e.g., 4–6 players: 1 Undercover + 1 Mr. White; 7–9 players: 2 Undercovers + 1 Mr. White). You can also fine-tune counts in the Live Lobby!"
              : "Civilians always stay the majority (at least 2 and always more than Undercovers). Counts clamp automatically once everyone joins."
        }
      </p>
    </div>
  `;
}

function wireMrWhiteRoleConfigListeners() {
  dom.main.querySelectorAll('input[name="mrWhiteAutoRoles"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      const nextAuto = e.target.value === "auto";
      if (!nextAuto && state.mrWhiteAutoRoles) {
        const cur = computeMrWhiteRoleCounts(Math.max(4, state.players.length), state);
        state.mrWhiteUndercoverCount = cur.undercovers;
        state.mrWhiteMrWhiteCount = cur.mrWhites;
      }
      state.mrWhiteAutoRoles = nextAuto;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-mrw-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.mrwStep;
      const previewN = state.players.length >= 3 ? state.players.length : 5;
      const cur = computeMrWhiteRoleCounts(previewN, state);
      let nextUc = cur.undercovers;
      let nextMw = cur.mrWhites;
      if (action === "uc-dec") nextUc = Math.max(0, nextUc - 1);
      if (action === "uc-inc") nextUc = nextUc + 1;
      if (action === "mw-dec") nextMw = Math.max(0, nextMw - 1);
      if (action === "mw-inc") nextMw = nextMw + 1;
      setMrWhiteManualCounts(state, nextUc, nextMw);
      persistAndRender();
    });
  });
}

function renderMrWhiteEliminatedListHtml(eliminated, players) {
  if (!Array.isArray(eliminated) || eliminated.length === 0) return "";
  const byId = new Map((players || []).map((p) => [p.id, p]));
  return `
    <div class="section-block">
      <h3>Eliminated players (${eliminated.length})</h3>
      <ul class="leaderboard-list">
        ${eliminated
          .map((e) => {
            const p = byId.get(e.playerId);
            return `
              <li class="leaderboard-row mrw-elim-row">
                <div class="player-identity">
                  <span class="player-avatar" style="background-color: ${esc(p?.color || "#666")}">${esc(getInitials(p?.name || "?"))}</span>
                  <div>
                    <div class="player-name">${esc(p?.name || "Player")}</div>
                    <div class="small-note">Voted out in Round ${e.clueRound || 1}${e.votesReceived ? ` (${e.votesReceived} ${e.votesReceived === 1 ? "vote" : "votes"})` : ""}</div>
                  </div>
                </div>
                ${renderRoleBadgeHtml(e.role)}
              </li>`;
          })
          .join("")}
      </ul>
    </div>
  `;
}

/* ==========================================================================
   View 1: Kahoot-First Join Landing -> Host Mode Cards -> Dedicated Mode Setup
   ========================================================================== */

function renderLobby() {
  // 1) KAHOOT-STYLE PIN JOIN LANDING (Default Screen on Open!)
  if (runtime.lobbyScreen === "join") {
    dom.main.innerHTML = `
      <section class="kahoot-landing">
        <h1>Enter Game PIN</h1>
        <p>Join a live Guilty Tracker game right from your phone.</p>

        <div class="kahoot-join-card">
          <form id="lobby-pin-join-form" style="display: flex; flex-direction: column; gap: 14px;">
            <div class="field">
              <label for="join-pin-input">Game PIN</label>
              <input type="text" id="join-pin-input" class="text-input pin-input" inputmode="numeric" placeholder="482 917" maxlength="9" value="${esc(formatPinDisplay(runtime.phoneRoomPin))}" autocomplete="off" required />
            </div>

            <div class="field">
              <label for="join-name-input">Nickname</label>
              <input type="text" id="join-name-input" class="text-input" placeholder="e.g. Sanne" maxlength="28" value="${esc(runtime.phonePlayerName)}" autocomplete="off" required />
            </div>

            <button type="submit" class="btn-primary btn-block" id="btn-join-submit" ${runtime.phoneJoining ? "disabled" : ""}>
              ${runtime.phoneJoining ? esc(runtime.phoneJoinStatus || "Joining game...") : "Enter"}
            </button>
          </form>
        </div>
      </section>
    `;

    document.getElementById("lobby-pin-join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pin = normalizePin(document.getElementById("join-pin-input").value);
      const name = document.getElementById("join-name-input").value.trim();
      await connectAsPhonePlayer(pin, name);
    });
    return;
  }

  // 2) HOST MODE CARDS PICKER (Distinct Game Modes!)
  if (runtime.lobbyScreen === "host_modes") {
    dom.main.innerHTML = `
      <section>
        <div class="mode-picker-head">
          <h1>Choose a game mode</h1>
          <p>Pick a music game to host. Each mode opens its own Live Lobby with a 6-digit PIN and QR code.</p>
        </div>

        <div class="mode-cards-grid">
          <button type="button" class="mode-card" data-choose-mode="guilty_pot" style="--mode-accent: #1ED760;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <path d="M8 17C8 24.5 12.4 29 18 29C23.6 29 28 24.5 28 17H8Z" fill="#1ED760" />
                <rect x="11" y="7" width="9" height="10" rx="1.5" transform="rotate(-12 11 7)" fill="#F5F1E6" />
                <rect x="17" y="8" width="9" height="10" rx="1.5" transform="rotate(14 17 8)" fill="#E4DECB" />
              </svg>
            </span>
            <h2>Guilty Pot</h2>
            <p class="small-note">Everyone secretly drops their own songs into the pot. One host plays each track and players score points guessing who brought it.</p>
            <span class="mode-card-cta">Configure Guilty Pot →</span>
          </button>

          <button type="button" class="mode-card" data-choose-mode="hitster" style="--mode-accent: #4DA3FF;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <line x1="5" y1="24" x2="31" y2="24" stroke="#4DA3FF" stroke-width="2.2" stroke-linecap="round" />
                <rect x="6" y="10" width="7" height="10" rx="1.5" fill="#F5F1E6" />
                <rect x="14.5" y="7" width="7" height="13" rx="1.5" fill="#4DA3FF" />
                <rect x="23" y="11" width="7" height="9" rx="1.5" fill="#F5F1E6" />
              </svg>
            </span>
            <h2>Hitster Timeline</h2>
            <p class="small-note">Build a chronological timeline of hits by era &amp; genre (Rock, Hip-Hop, Pop, Dance, Dutch), import your own Spotify playlist, or use club picks.</p>
            <span class="mode-card-cta">Configure Hitster →</span>
          </button>

          <button type="button" class="mode-card" data-choose-mode="mr_white" style="--mode-accent: #FF6B4A;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <circle cx="14" cy="18" r="9" stroke="#F5F1E6" stroke-width="2" />
                <circle cx="14" cy="18" r="2.5" fill="#F5F1E6" />
                <circle cx="22" cy="18" r="9" stroke="#FF6B4A" stroke-width="2" />
                <circle cx="22" cy="18" r="2.5" fill="#FF6B4A" />
              </svg>
            </span>
            <h2>Music Mr. White</h2>
            <p class="small-note">Three secret groups: Civilians share a song, Undercovers get a close twin song, and Mr. White gets no song at all. Give clues, vote players out, and reveal roles each round.</p>
            <span class="mode-card-cta">Configure Mr. White →</span>
          </button>

          <button type="button" class="mode-card" data-choose-mode="prompt_showdown" style="--mode-accent: #F5B82E;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <path d="M6 10C6 8.34 7.34 7 9 7H27C28.66 7 30 8.34 30 10V22C30 23.66 28.66 25 27 25H16L10 30V25H9C7.34 25 6 23.66 6 22V10Z" stroke="#F5B82E" stroke-width="2.2" stroke-linejoin="round" />
                <path d="M13 14H23M13 18.5H19.5" stroke="#F5F1E6" stroke-width="2.2" stroke-linecap="round" />
              </svg>
            </span>
            <h2>Prompt Showdown</h2>
            <p class="small-note">Everyone gets a wild scenario prompt, submits a song anonymously, listens blind, and votes for the funniest or most iconic fit.</p>
            <span class="mode-card-cta">Configure Showdown →</span>
          </button>

          <button type="button" class="mode-card" data-choose-mode="audio_twist" style="--mode-accent: #9B7BFF;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <path d="M6 18H10L13 10L17.5 26L21.5 13L25 22L27.5 18H30" stroke="#9B7BFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
                <circle cx="13" cy="10" r="2" fill="#F5F1E6" />
                <circle cx="17.5" cy="26" r="2" fill="#F5F1E6" />
              </svg>
            </span>
            <h2>Audio Twist</h2>
            <p class="small-note">All 3 audio twist games in one: Reverse Track, Speed / Pitch Warp (chipmunk or slowed), Double Track mashups, or Chaos Mix.</p>
            <span class="mode-card-cta">Configure Audio Twist →</span>
          </button>

          <button type="button" class="mode-card" data-choose-mode="music_bingo" style="--mode-accent: #38D9C0;">
            <span class="mode-card-icon" aria-hidden="true">
              <svg viewBox="0 0 36 36" width="30" height="30" fill="none">
                <rect x="6" y="6" width="10" height="10" rx="2" stroke="#F5F1E6" stroke-width="2" />
                <rect x="20" y="6" width="10" height="10" rx="2" fill="#38D9C0" />
                <rect x="6" y="20" width="10" height="10" rx="2" fill="#38D9C0" />
                <rect x="20" y="20" width="10" height="10" rx="2" stroke="#F5F1E6" stroke-width="2" />
              </svg>
            </span>
            <h2>Music Bingo</h2>
            <p class="small-note">Mix anyone's Spotify playlists (or curated hits) into live 3×3, 4×4, or 5×5 interactive Bingo cards on every phone with instant verification.</p>
            <span class="mode-card-cta">Configure Music Bingo →</span>
          </button>
        </div>
      </section>
    `;

    dom.main.querySelectorAll("[data-choose-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.gameVariant = btn.dataset.chooseMode;
        if (!state.mode) state.mode = "room"; // Live Lobby default!
        runtime.lobbyScreen = "host_setup";
        saveGameState(state);
        render();
      });
    });
    return;
  }

  // 3) DEDICATED SETUP SCREEN FOR THE CHOSEN MODE
  renderDedicatedModeSetup();
}

function renderDedicatedModeSetup() {
  const variant = state.gameVariant;
  const isLiveLobby = state.mode === "room";
  const newModeMeta = getNewModeSetupMeta(state);
  const isInstantHitster = variant === "hitster" && state.hitsterSource !== "players";
  const hitsterPool = variant === "hitster" ? getFilteredHitsterPool(state) : [];
  const hitsterDeckReady = variant !== "hitster" || state.hitsterSource === "players" || hitsterPool.length >= 4;
  const deckReady = newModeMeta ? newModeMeta.deckReady : hitsterDeckReady;
  const minPlayers = newModeMeta ? newModeMeta.minPlayers : variant === "mr_white" ? 3 : isInstantHitster ? 1 : 2;
  const canStart =
    (isLiveLobby || state.players.length >= minPlayers) &&
    deckReady &&
    !runtime.hitsterPlaylistLoading &&
    !runtime.hitsterYearFixing &&
    !runtime.multiPlaylistLoading;

  const hitsterPreviewRange =
    variant === "hitster" && state.hitsterSource !== "players"
      ? computeHitsterRangeAndAnchor(hitsterPool, state.hitsterSource === "random" ? state.hitsterEras : [])
      : null;

  const titles =
    newModeMeta?.titles ||
    {
      guilty_pot: {
        h1: "Guilty Pot",
        sub: "Everyone secretly adds songs to the pot. Spin each track automatically and guess who brought it.",
        demoLabel: "Try 4-player Guilty Pot demo",
        startPass: "Start filling the pot",
      },
      hitster: {
        h1: "Hitster Timeline",
        sub:
          state.hitsterSource === "random"
            ? "Pick your favorite decades & genres (Rock, Hip-Hop, Pop, Dance, Dutch) and race to build a chronological timeline."
            : state.hitsterSource === "playlist"
              ? "Play Hitster with any of your own Spotify playlists or a custom song list — with automatic original-year cleanup for remasters."
              : "Players drop their own songs into the pot, then race to place every song on their timeline.",
        demoLabel: "Try instant Hitster Timeline demo",
        startPass:
          state.hitsterSource === "random"
            ? "Start Hitster now"
            : state.hitsterSource === "playlist"
              ? "Start Playlist Hitster"
              : "Start collecting songs",
      },
      mr_white: {
        h1: "Music Mr. White",
        sub:
          state.mrWhiteStyle === "theme_bring"
            ? "Everyone gets the same secret music theme except 1 Mr. White. Each player brings 1 song, then vote out who didn't know the theme."
            : "Three groups: Civilians share one song, Undercovers get a close twin song, and Mr. White gets no song. Give one clue per round, vote someone out, and unmask their role.",
        demoLabel: "Try 5-player Mr. White demo",
        startPass: state.mrWhiteStyle === "theme_bring" ? "Deal secret themes" : "Deal secret song cards",
      },
    }[variant];

  // Mode-specific configuration block
  const newModeSetup = renderNewModeSetupOptions(state, runtime, getNewModeHelpers());
  let modeOptionsHtml = newModeSetup ? newModeSetup.modeOptionsHtml : "";
  const extraNewModeSwitchesHtml = newModeSetup ? newModeSetup.extraSwitchesHtml : "";
  if (variant === "guilty_pot") {
    modeOptionsHtml = `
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
    `;
  } else if (variant === "hitster") {
    const selectedEras = Array.isArray(state.hitsterEras) ? state.hitsterEras : [];
    const selectedGenres = Array.isArray(state.hitsterGenres) ? state.hitsterGenres : [];
    const reissueCount =
      state.hitsterSource === "playlist"
        ? hitsterPool.filter((t) => !t.releaseYear || isLikelyReissueTrack(t)).length
        : 0;

    let hitsterSourceConfigHtml = "";
    if (state.hitsterSource === "random") {
      hitsterSourceConfigHtml = `
        <div class="hitster-filter-box">
          <div class="field">
            <label>Time periods / Decades</label>
            <div class="chip-grid" role="group" aria-label="Time periods">
              <button type="button" class="filter-chip ${selectedEras.length === 0 ? "is-active" : ""}" data-hitster-era="all">All eras</button>
              ${HITSTER_ERAS.map(
                (era) => `
                <button type="button" class="filter-chip ${selectedEras.includes(era.id) ? "is-active" : ""}" data-hitster-era="${esc(era.id)}">${esc(era.label)}</button>`
              ).join("")}
            </div>
          </div>

          <div class="field" style="margin-top: 14px;">
            <label>Genres</label>
            <div class="chip-grid" role="group" aria-label="Music genres">
              <button type="button" class="filter-chip ${selectedGenres.length === 0 ? "is-active" : ""}" data-hitster-genre="all">All genres</button>
              ${HITSTER_GENRES.map(
                (genre) => `
                <button type="button" class="filter-chip ${selectedGenres.includes(genre.id) ? "is-active" : ""}" data-hitster-genre="${esc(genre.id)}">${esc(genre.label)}</button>`
              ).join("")}
            </div>
          </div>

          <div class="deck-status-bar ${hitsterPool.length < 4 ? "is-warn" : ""}">
            <span>
              <strong>${hitsterPool.length}</strong> matching ${hitsterPool.length === 1 ? "song" : "songs"}
              ${hitsterPool.length >= 4 && hitsterPreviewRange ? ` · ${esc(getHitsterDeckLabel(state))} · Anchor ${hitsterPreviewRange.anchorYear}` : " — pick at least 4 songs to play"}
            </span>
            ${
              selectedEras.length > 0 || selectedGenres.length > 0
                ? `<button type="button" class="text-btn" id="btn-reset-hitster-filters" style="padding: 2px 8px;">Reset</button>`
                : ""
            }
          </div>
        </div>
      `;
    } else if (state.hitsterSource === "playlist") {
      const playlistOptionsHtml = runtime.spotifyPlaylists
        .map(
          (pl) =>
            `<option value="${esc(pl.id)}" ${pl.id === state.hitsterPlaylistId ? "selected" : ""}>${esc(pl.name)}${pl.trackCount ? ` (${pl.trackCount})` : ""}</option>`
        )
        .join("");

      hitsterSourceConfigHtml = `
        <div class="hitster-filter-box">
          ${
            runtime.spotifyConnected
              ? `
            <div class="field">
              <label for="hitster-spotify-playlist-select">Pick one of your Spotify playlists</label>
              <div class="input-row">
                <select class="select-input" id="hitster-spotify-playlist-select" ${runtime.hitsterPlaylistLoading ? "disabled" : ""}>
                  <option value="">Choose a playlist from your library...</option>
                  ${playlistOptionsHtml}
                </select>
                <button type="button" class="btn-secondary" id="btn-refresh-hitster-playlists" ${runtime.hitsterPlaylistLoading ? "disabled" : ""}>Refresh</button>
              </div>
              ${runtime.spotifyPlaylistsError ? `<p class="small-note" style="color: var(--coral);">${esc(runtime.spotifyPlaylistsError)}</p>` : ""}
            </div>

            <div class="field" style="margin-top: 12px;">
              <label for="hitster-playlist-url">Or paste any Spotify playlist link</label>
              <form class="input-row" id="hitster-playlist-url-form">
                <input type="text" id="hitster-playlist-url" class="text-input" placeholder="https://open.spotify.com/playlist/..." value="${esc(runtime.hitsterPlaylistInput)}" autocomplete="off" />
                <button type="submit" class="btn-secondary" ${runtime.hitsterPlaylistLoading ? "disabled" : ""}>${runtime.hitsterPlaylistLoading ? "Loading..." : "Load"}</button>
              </form>
            </div>`
              : `
            <div class="notice-banner" style="margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
              <span>Connect Spotify to pick directly from your own playlists or load any Spotify playlist link.</span>
              <button type="button" class="btn-primary" id="btn-hitster-connect-spotify" style="min-height: 38px; padding: 0 16px;">Connect Spotify</button>
            </div>`
          }

          ${
            hitsterPool.length > 0
              ? `
            <div class="deck-status-bar is-loaded">
              <div>
                <strong>${esc(state.hitsterPlaylistName || "Loaded playlist")}</strong>
                <div class="small-note">
                  ${hitsterPool.length} playable tracks${hitsterPreviewRange ? ` · ${hitsterPreviewRange.minYear}–${hitsterPreviewRange.maxYear} · Starter anchor ${hitsterPreviewRange.anchorYear}` : ""}${reissueCount > 0 && state.hitsterFixReissueYears ? ` · ${reissueCount} remaster${reissueCount === 1 ? "" : "s"} auto-checked on start` : ""}
                </div>
              </div>
              <button type="button" class="btn-danger-link" id="btn-clear-hitster-playlist">Clear</button>
            </div>`
              : `<p class="small-note" style="margin-top: 10px;">${runtime.hitsterPlaylistLoading ? "Fetching playlist tracks..." : "No playlist loaded yet (at least 4 tracks needed)."}</p>`
          }

          <details style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border);">
            <summary class="small-note" style="cursor: pointer; font-weight: 600; color: var(--text);">Or paste a custom song list (works without Spotify)</summary>
            <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 10px;">
              <textarea id="hitster-custom-tracklist" class="text-input" rows="4" style="padding: 10px 14px; min-height: 96px; resize: vertical;" placeholder="One song per line, e.g.&#10;Bohemian Rhapsody - Queen&#10;Lose Yourself - Eminem&#10;Smells Like Teen Spirit - Nirvana&#10;Blinding Lights - The Weeknd">${esc(runtime.hitsterCustomTextDraft)}</textarea>
              <button type="button" class="btn-secondary" id="btn-load-custom-tracklist" ${runtime.hitsterPlaylistLoading ? "disabled" : ""}>
                ${runtime.hitsterPlaylistLoading ? "Matching songs & years..." : "Build deck from pasted songs"}
              </button>
            </div>
          </details>
        </div>
      `;
    }

    modeOptionsHtml = `
      <div class="field">
        <label>Music source</label>
        <div class="segmented" role="radiogroup" aria-label="Hitster music source">
          <input type="radio" name="hitsterSource" id="hsrc-random" value="random" ${state.hitsterSource === "random" ? "checked" : ""} />
          <label for="hsrc-random">Curated Decks</label>
          <input type="radio" name="hitsterSource" id="hsrc-playlist" value="playlist" ${state.hitsterSource === "playlist" ? "checked" : ""} />
          <label for="hsrc-playlist">My Playlist</label>
          <input type="radio" name="hitsterSource" id="hsrc-players" value="players" ${state.hitsterSource === "players" ? "checked" : ""} />
          <label for="hsrc-players">Player Picks</label>
        </div>
      </div>

      ${hitsterSourceConfigHtml}

      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 16px; margin-top: 16px;">
        <div class="field">
          <label>Hitster challenge</label>
          <div class="segmented" role="radiogroup" aria-label="Hitster challenge">
            <input type="radio" name="hitsterStyle" id="hsty-tl" value="timeline" ${state.hitsterStyle === "timeline" ? "checked" : ""} />
            <label for="hsty-tl">Timeline</label>
            <input type="radio" name="hitsterStyle" id="hsty-yr" value="year" ${state.hitsterStyle === "year" ? "checked" : ""} />
            <label for="hsty-yr">Exact Year</label>
          </div>
        </div>

        ${
          state.hitsterSource !== "players"
            ? `<div class="field">
                <label>Number of rounds</label>
                <div class="segmented" role="radiogroup" aria-label="Number of rounds">
                  ${[8, 10, 15, 20]
                    .map(
                      (n) => `
                    <input type="radio" name="hitsterRoundCount" id="hrc-${n}" value="${n}" ${state.hitsterRoundCount === n ? "checked" : ""} />
                    <label for="hrc-${n}">${n}</label>`
                    )
                    .join("")}
                </div>
              </div>`
            : `<div class="field">
                <label>Songs per player</label>
                <div class="segmented" role="radiogroup" aria-label="Songs per player">
                  ${[1, 2, 3]
                    .map(
                      (n) => `
                    <input type="radio" name="songsPerPlayer" id="spp-${n}" value="${n}" ${state.songsPerPlayer === n ? "checked" : ""} />
                    <label for="spp-${n}">${n}</label>`
                    )
                    .join("")}
                </div>
              </div>`
        }
      </div>
    `;
  } else if (variant === "mr_white") {
    const isClassic = state.mrWhiteStyle !== "theme_bring";
    modeOptionsHtml = `
      <div class="field">
        <label>Mr. White game style</label>
        <div class="segmented" role="radiogroup" aria-label="Mr. White game style">
          <input type="radio" name="mrWhiteStyle" id="mrw-classic" value="classic" ${isClassic ? "checked" : ""} />
          <label for="mrw-classic">Classic 3-Group Cards</label>
          <input type="radio" name="mrWhiteStyle" id="mrw-theme" value="theme_bring" ${!isClassic ? "checked" : ""} />
          <label for="mrw-theme">Secret Theme (Bring Songs)</label>
        </div>
      </div>

      ${
        !isClassic
          ? `<div class="field" style="margin-top: 14px;">
              <label for="mrwhite-custom-theme">Custom secret theme (optional — leave blank for random)</label>
              <input type="text" id="mrwhite-custom-theme" class="text-input" placeholder="e.g. 90s Eurodance, Karaoke Ballads" value="${esc(state.mrWhiteCustomTheme || "")}" maxlength="80" />
            </div>`
          : `${renderMrWhiteRoleConfigHtml(isLiveLobby ? 0 : state.players.length)}
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin-top: 14px;">
              <div class="field">
                <label for="mrw-song-a">Custom Civilian Song (optional)</label>
                <input type="text" id="mrw-song-a" class="text-input" placeholder="Blank = random hit pair (Title - Artist)" value="${esc(state.mrWhiteCustomSongA || "")}" maxlength="90" />
              </div>
              <div class="field">
                <label for="mrw-song-b">Custom Undercover Song (optional)</label>
                <input type="text" id="mrw-song-b" class="text-input" placeholder="Blank = random twin hit (Title - Artist)" value="${esc(state.mrWhiteCustomSongB || "")}" maxlength="90" />
              </div>
            </div>
            <div class="field" style="margin-top: 14px;">
              <label>If votes are tied</label>
              <div class="segmented" role="radiogroup" aria-label="Voting tie rule">
                <input type="radio" name="mrWhiteTieRule" id="mrw-tie-revote" value="revote" ${state.mrWhiteTieRule !== "skip" ? "checked" : ""} />
                <label for="mrw-tie-revote">Revote tied players</label>
                <input type="radio" name="mrWhiteTieRule" id="mrw-tie-skip" value="skip" ${state.mrWhiteTieRule === "skip" ? "checked" : ""} />
                <label for="mrw-tie-skip">No elimination</label>
              </div>
            </div>`
      }
    `;
  }

  dom.main.innerHTML = `
    <div style="margin-bottom: 16px;">
      <button type="button" class="text-btn" id="btn-back-to-modes" style="padding-left: 0;">← All game modes</button>
    </div>

    <section class="workspace-grid">
      <div class="surface-panel">
        <div class="lobby-head">
          <h1>${esc(titles.h1)}</h1>
          <p>${esc(titles.sub)}</p>
        </div>

        <div class="section-block">
          <h2>Lobby style</h2>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 16px; margin-top: 12px;">
            <div class="field">
              <label>How players join</label>
              <div class="segmented" role="radiogroup" aria-label="Lobby style">
                <input type="radio" name="playMode" id="mode-room" value="room" ${isLiveLobby ? "checked" : ""} />
                <label for="mode-room">Live Lobby</label>
                <input type="radio" name="playMode" id="mode-pass" value="pass" ${!isLiveLobby ? "checked" : ""} />
                <label for="mode-pass">Pass &amp; Play</label>
              </div>
            </div>

            <div class="field">
              <label>Fast Finger Blitz timer</label>
              <div class="segmented" role="radiogroup" aria-label="Blitz timer">
                ${[
                  { v: 0, l: "Off" },
                  { v: 15, l: "15s" },
                  { v: 25, l: "25s" },
                  { v: 40, l: "40s" },
                ]
                  .map(
                    (o) => `
                  <input type="radio" name="timerSeconds" id="tmr-${o.v}" value="${o.v}" ${state.timerSeconds === o.v ? "checked" : ""} />
                  <label for="tmr-${o.v}">${o.l}</label>`
                  )
                  .join("")}
              </div>
            </div>
          </div>

          ${
            !isLiveLobby
              ? `<div style="margin-top: 18px;">
                  <h3>Players on this device</h3>
                  <form class="input-row" id="add-player-form" style="margin-top: 10px;">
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
                              <button type="button" class="btn-danger-link" data-remove-player="${esc(p.id)}">Remove</button>
                            </li>`
                            )
                            .join("")}
                        </ul>`
                      : `<p class="small-note" style="margin-top: 10px;">Add at least ${minPlayers} ${minPlayers === 1 ? "player" : "players"} to play Pass &amp; Play.</p>`
                  }
                </div>`
              : `<p class="small-note" style="margin-top: 12px;">Players join straight from their phones by entering your 6-digit Game PIN or scanning the QR code.</p>`
          }
        </div>

        <div class="section-block">
          <h2>Mode rules</h2>
          <div style="margin-top: 12px;">${modeOptionsHtml}</div>

          <div style="margin-top: 16px;">
            ${
              variant !== "music_bingo"
                ? `<div class="field" style="margin-bottom: 14px;">
                    <label>Auto-reveal countdown when everyone votes</label>
                    <div class="segmented" role="radiogroup" aria-label="Auto-reveal countdown">
                      ${[
                        { v: 0, l: "Off" },
                        { v: 3, l: "3s" },
                        { v: 5, l: "5s" },
                        { v: 8, l: "8s" },
                      ]
                        .map(
                          (o) => `
                        <input type="radio" name="autoRevealSeconds" id="autorev-${o.v}" value="${o.v}" ${(Number(state.autoRevealSeconds) || 0) === o.v ? "checked" : ""} />
                        <label for="autorev-${o.v}">${o.l}</label>`
                        )
                        .join("")}
                    </div>
                    <p class="small-note" style="margin-top: 6px;">Optional: starts an automatic countdown to reveal once every player locks in.</p>
                  </div>
                  <label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Show live guesses on main screen</span>
                      <span class="switch-desc">${isLiveLobby ? "Off by default so players only see who locked in, not what they guessed." : "In Pass & Play, keep on to enter votes on this screen, or turn off to hide them."}</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-setup-live-guesses" ${state.showLiveGuesses ? "checked" : ""} />
                  </label>`
                : ""
            }
            ${
              variant !== "music_bingo" && !(variant === "mr_white" && state.mrWhiteStyle !== "theme_bring")
                ? `<label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Double Down chips</span>
                      <span class="switch-desc">2 chips per player: bet for bonus points if right, or -1 pt if wrong.</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-doubledown" ${state.doubleDownEnabled ? "checked" : ""} />
                  </label>`
                : variant === "mr_white" && state.mrWhiteStyle !== "theme_bring"
                  ? `<label class="switch-row">
                      <span class="switch-copy">
                        <span class="switch-title">Last-chance song guess</span>
                        <span class="switch-desc">When Mr. White is voted out, they get one shot to guess the Civilians' song and steal the win.</span>
                      </span>
                      <input type="checkbox" class="switch-input" id="toggle-mrw-lastchance" ${state.mrWhiteLastChanceEnabled ? "checked" : ""} />
                    </label>
                    <label class="switch-row">
                      <span class="switch-copy">
                        <span class="switch-title">First-speaker protection</span>
                        <span class="switch-desc">Mr. White never has to speak first in Round 1 so they can hear at least one clue first.</span>
                      </span>
                      <input type="checkbox" class="switch-input" id="toggle-mrw-firstspeaker" ${state.mrWhiteProtectFirstSpeaker ? "checked" : ""} />
                    </label>`
                  : ""
            }
            ${extraNewModeSwitchesHtml}

            ${
              variant === "guilty_pot"
                ? `<label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Sneaky pick bonus</span>
                      <span class="switch-desc">Award +1 point to the song owner if nobody guesses them.</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-sneaky" ${state.sneakyBonus ? "checked" : ""} />
                  </label>
                  <label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Blind listening mode</span>
                      <span class="switch-desc">Hide song title and artwork while playing.</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-blind" ${state.hideTitleUntilReveal ? "checked" : ""} />
                  </label>`
                : ""
            }

            ${
              variant === "hitster"
                ? `<label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Artist &amp; Song Title bonus</span>
                      <span class="switch-desc">+1 pt for Artist, +1 pt for Title — nail both for +1 Double Down chip!</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-hitster-bonus" ${state.hitsterBonusGuessEnabled ? "checked" : ""} />
                  </label>
                  ${
                    state.hitsterStyle === "timeline"
                      ? `<label class="switch-row">
                          <span class="switch-copy">
                            <span class="switch-title">Tight-era grace (±1 year)</span>
                            <span class="switch-desc">Helpful when playing a single decade (e.g. 90s only) where cards sit close together.</span>
                          </span>
                          <input type="checkbox" class="switch-input" id="toggle-hitster-grace" ${state.hitsterYearGrace ? "checked" : ""} />
                        </label>`
                      : ""
                  }
                  ${
                    state.hitsterSource === "playlist"
                      ? `<label class="switch-row">
                          <span class="switch-copy">
                            <span class="switch-title">Fix remaster &amp; compilation years</span>
                            <span class="switch-desc">Automatically looks up original release years for Greatest Hits &amp; remasters.</span>
                          </span>
                          <input type="checkbox" class="switch-input" id="toggle-hitster-reissue" ${state.hitsterFixReissueYears ? "checked" : ""} />
                        </label>`
                      : ""
                  }`
                : ""
            }

            ${
              variant === "hitster" && state.hitsterSource === "players"
                ? `<label class="switch-row">
                    <span class="switch-copy">
                      <span class="switch-title">Also guess who picked each song</span>
                      <span class="switch-desc">Optional +1 bonus point for spotting which friend dropped the track.</span>
                    </span>
                    <input type="checkbox" class="switch-input" id="toggle-hitster-who" ${state.hitsterAlsoGuessOwner ? "checked" : ""} />
                  </label>`
                : ""
            }
          </div>
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        ${renderPotVisualHtml(newModeMeta ? newModeMeta.potCountVisual : isInstantHitster ? Math.min(state.hitsterRoundCount, Math.max(1, hitsterPool.length)) : Math.max(4, state.players.length * 2))}
        <div>
          <div class="pot-count-readout">
            ${
              !deckReady
                ? (variant === "hitster" && state.hitsterSource === "playlist") ||
                  (variant === "audio_twist" && state.twistSource === "playlist") ||
                  (variant === "music_bingo" && state.bingoSource === "playlist")
                  ? "Add playlist(s) to start"
                  : "Pick a broader filter"
                : isLiveLobby
                  ? "Ready to open Live Lobby"
                  : `${state.players.length} ${state.players.length === 1 ? "player" : "players"} ready`
            }
          </div>
          <p class="small-note" style="margin-top: 6px;">
            ${
              newModeMeta && deckReady
                ? `${esc(newModeMeta.summaryReadout)}${isLiveLobby ? " · Opens 6-digit PIN & QR lobby." : ""}`
                : variant === "hitster" && state.hitsterSource !== "players" && hitsterDeckReady
                  ? `${esc(getHitsterDeckLabel(state))} · ${Math.min(state.hitsterRoundCount, hitsterPool.length)} rounds`
                  : isLiveLobby
                    ? "Creates a 6-digit Kahoot Game PIN & QR code. One host controls the music on this screen."
                    : "All players share this single screen while one host controls the music."
            }
          </p>
        </div>

        <button type="button" class="btn-primary btn-block" id="btn-launch-mode" ${canStart && !runtime.roomOpening ? "" : "disabled"}>
          ${
            runtime.hitsterYearFixing
              ? "Checking original release years..."
              : runtime.roomOpening
                ? "Opening Live Lobby..."
                : isLiveLobby
                  ? "Open Live Lobby & get PIN"
                  : titles.startPass
          }
        </button>

        <button type="button" class="text-btn" id="btn-load-mode-demo">
          ${esc(titles.demoLabel)}
        </button>
      </aside>
    </section>
  `;

  document.getElementById("btn-back-to-modes").addEventListener("click", () => {
    runtime.lobbyScreen = "host_modes";
    render();
  });

  document.getElementById("add-player-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = document.getElementById("player-name-input");
    const res = addPlayer(state, inp.value);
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
      state.showLiveGuesses = state.mode !== "room";
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="timerSeconds"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.timerSeconds = Number(e.target.value);
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="autoRevealSeconds"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      const sec = Number(e.target.value) || 0;
      state.autoRevealSeconds = sec;
      if (sec > 0) runtime.lastAutoRevealSeconds = sec;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="songsPerPlayer"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.songsPerPlayer = Number(e.target.value);
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="hitsterSource"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.hitsterSource = e.target.value;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="hitsterStyle"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.hitsterStyle = e.target.value;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="hitsterRoundCount"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.hitsterRoundCount = Number(e.target.value);
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="mrWhiteStyle"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.mrWhiteStyle = e.target.value;
      persistAndRender();
    });
  });

  dom.main.querySelectorAll('input[name="mrWhiteTieRule"]').forEach((r) => {
    r.addEventListener("change", (e) => {
      state.mrWhiteTieRule = e.target.value;
      persistAndRender();
    });
  });

  document.getElementById("toggle-mrw-lastchance")?.addEventListener("change", (e) => {
    state.mrWhiteLastChanceEnabled = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-mrw-firstspeaker")?.addEventListener("change", (e) => {
    state.mrWhiteProtectFirstSpeaker = e.target.checked;
    persistAndRender();
  });

  if (variant === "mr_white" && state.mrWhiteStyle !== "theme_bring") {
    wireMrWhiteRoleConfigListeners();
  }

  document.getElementById("mrwhite-custom-theme")?.addEventListener("input", (e) => {
    state.mrWhiteCustomTheme = e.target.value;
    saveGameState(state);
  });

  document.getElementById("mrw-song-a")?.addEventListener("input", (e) => {
    state.mrWhiteCustomSongA = e.target.value;
    saveGameState(state);
  });

  document.getElementById("mrw-song-b")?.addEventListener("input", (e) => {
    state.mrWhiteCustomSongB = e.target.value;
    saveGameState(state);
  });

  document.getElementById("toggle-setup-live-guesses")?.addEventListener("change", (e) => {
    state.showLiveGuesses = Boolean(e.target.checked);
    persistAndRender();
  });

  document.getElementById("toggle-doubledown")?.addEventListener("change", (e) => {
    state.doubleDownEnabled = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-sneaky")?.addEventListener("change", (e) => {
    state.sneakyBonus = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-blind")?.addEventListener("change", (e) => {
    state.hideTitleUntilReveal = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-hitster-who")?.addEventListener("change", (e) => {
    state.hitsterAlsoGuessOwner = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-hitster-bonus")?.addEventListener("change", (e) => {
    state.hitsterBonusGuessEnabled = e.target.checked;
    persistAndRender();
  });

  document.getElementById("toggle-hitster-grace")?.addEventListener("change", (e) => {
    state.hitsterYearGrace = e.target.checked ? 1 : 0;
    persistAndRender();
  });

  document.getElementById("toggle-hitster-reissue")?.addEventListener("change", (e) => {
    state.hitsterFixReissueYears = e.target.checked;
    persistAndRender();
  });

  // Hitster Era & Genre filter chips
  dom.main.querySelectorAll("[data-hitster-era]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.hitsterEra;
      if (val === "all") {
        state.hitsterEras = [];
      } else {
        const cur = Array.isArray(state.hitsterEras) ? [...state.hitsterEras] : [];
        const idx = cur.indexOf(val);
        if (idx >= 0) cur.splice(idx, 1);
        else cur.push(val);
        state.hitsterEras = cur;
      }
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-hitster-genre]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.hitsterGenre;
      if (val === "all") {
        state.hitsterGenres = [];
      } else {
        const cur = Array.isArray(state.hitsterGenres) ? [...state.hitsterGenres] : [];
        const idx = cur.indexOf(val);
        if (idx >= 0) cur.splice(idx, 1);
        else cur.push(val);
        state.hitsterGenres = cur;
      }
      persistAndRender();
    });
  });

  document.getElementById("btn-reset-hitster-filters")?.addEventListener("click", () => {
    state.hitsterEras = [];
    state.hitsterGenres = [];
    persistAndRender();
  });

  // Hitster My Playlist listeners
  document.getElementById("btn-hitster-connect-spotify")?.addEventListener("click", openSpotifyModal);

  document.getElementById("btn-refresh-hitster-playlists")?.addEventListener("click", async () => {
    await refreshSpotifyPlaylists();
    render();
    showToast(`Found ${runtime.spotifyPlaylists.length} Spotify playlist(s).`);
  });

  document.getElementById("hitster-spotify-playlist-select")?.addEventListener("change", async (e) => {
    const id = e.target.value;
    if (!id) return;
    const pl = runtime.spotifyPlaylists.find((p) => p.id === id);
    await loadHitsterSpotifyPlaylist(id, { knownName: pl?.name || "", knownUrl: pl?.url || "" });
  });

  document.getElementById("hitster-playlist-url")?.addEventListener("input", (e) => {
    runtime.hitsterPlaylistInput = e.target.value;
  });

  document.getElementById("hitster-playlist-url-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = document.getElementById("hitster-playlist-url")?.value.trim() || "";
    runtime.hitsterPlaylistInput = url;
    await loadHitsterSpotifyPlaylist(url);
  });

  document.getElementById("btn-clear-hitster-playlist")?.addEventListener("click", () => {
    state.hitsterPlaylistId = "";
    state.hitsterPlaylistName = "";
    state.hitsterPlaylistUrl = "";
    state.hitsterPlaylistTracks = [];
    runtime.hitsterPlaylistInput = "";
    persistAndRender();
  });

  document.getElementById("hitster-custom-tracklist")?.addEventListener("input", (e) => {
    runtime.hitsterCustomTextDraft = e.target.value;
  });

  document.getElementById("btn-load-custom-tracklist")?.addEventListener("click", async () => {
    const text = document.getElementById("hitster-custom-tracklist")?.value || runtime.hitsterCustomTextDraft;
    runtime.hitsterCustomTextDraft = text;
    await loadHitsterCustomTextPlaylist(text);
  });

  wireNewModeSetupListeners(state, runtime, getNewModeHelpers());

  document.getElementById("btn-launch-mode").addEventListener("click", async () => {
    if (isLiveLobby) {
      await openKahootHostRoom();
      return;
    }
    if (isInstantHitster) {
      if (state.players.length < 1) {
        showToast("Add at least 1 player to start Hitster.", "error");
        return;
      }
      for (const p of state.players) ensurePlayerExtras(state, p.id);
      const ok = await prepareAndLaunchHitsterDeck();
      if (!ok) return;
      playPaperDraw();
      persistAndRender();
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
    if (state.gameVariant === "music_bingo" && state.phase === "round") {
      autoPlayAndTrackSlip(getCurrentSlip(state));
    }
  });

  document.getElementById("btn-load-mode-demo").addEventListener("click", () => {
    closeHostRoom();
    state = buildDemoForVariant(variant);
    playSlipDrop();
    saveGameState(state);
    render();
    if (variant === "music_bingo" || variant === "prompt_showdown") {
      autoPlayAndTrackSlip(getCurrentSlip(state));
    }
    showToast(`Loaded ${state.players.length}-player ${titles.h1} demo!`, "success");
  });
}

/* ==========================================================================
   View 2: Collect / Live Lobby Waiting Room
   ========================================================================== */

function renderCollect() {
  if (state.mode === "room") {
    renderCollectRoomHost();
    return;
  }

  // Pass & Play song submission (Guilty Pot, Hitster Player Picks, or Mr. White Secret Theme)
  const currentPlayer = state.players[state.collectPlayerIndex];
  if (!currentPlayer) {
    const res = finalizeAndShufflePot(state, { preserveScores: state.gameVariant === "mr_white" && state.mrWhite.roundNumber > 1 });
    if (!res.ok) {
      state.phase = "lobby";
      showToast(res.error, "error");
    }
    persistAndRender();
    return;
  }

  const requiredSlips = getRequiredSlipsPerPlayer(state);
  const isMrWhiteTheme = state.gameVariant === "mr_white" && state.mrWhiteStyle === "theme_bring";
  const isThisPlayerMrWhite = isMrWhiteTheme && state.mrWhite?.mrWhiteId === currentPlayer.id;

  if (!state.collectPrivacyOpen) {
    dom.main.innerHTML = `
      <section class="handoff-stage">
        <div class="handoff-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</div>
        <h1>${esc(currentPlayer.name)}'s secret turn</h1>
        <p>Player ${state.collectPlayerIndex + 1} of ${state.players.length}. Keep the screen hidden while you pick ${isMrWhiteTheme ? "your theme song" : `${requiredSlips} ${requiredSlips === 1 ? "song" : "songs"}`}.</p>
        <button type="button" class="btn-primary" id="btn-open-turn">I'm ${esc(currentPlayer.name)}, show my screen</button>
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
  const remaining = Math.max(0, requiredSlips - mySlips.length);
  const isLastPlayer = state.collectPlayerIndex >= state.players.length - 1;

  const mrWhiteCardHtml = isMrWhiteTheme
    ? isThisPlayerMrWhite
      ? `<div class="mrwhite-role-card is-impostor">
          <h3>You are MR. WHITE</h3>
          <p class="small-note" style="color: var(--text);">You do not know the secret music theme. Pick any bluff song and blend in!</p>
        </div>`
      : `<div class="mrwhite-role-card">
          <h3>Secret music theme: ${esc(state.mrWhite.theme)}</h3>
          <p class="small-note" style="color: var(--text);">Pick 1 song that fits this theme without making it too obvious for Mr. White.</p>
        </div>`
    : "";

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 14px;">
          <span class="player-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</span>
          <div>
            <h2>${esc(currentPlayer.name)}'s secret slip${requiredSlips === 1 ? "" : "s"}</h2>
            <p class="small-note">${remaining > 0 ? `Drop ${remaining} more ${remaining === 1 ? "song" : "songs"}.` : "All set! Hide your screen before continuing."}</p>
          </div>
        </div>

        ${mrWhiteCardHtml}

        ${
          remaining > 0
            ? `
          <form class="input-row" id="song-search-form" style="margin-top: 12px;">
            <label for="song-search-input" class="sr-only">Search song or paste Spotify link</label>
            <input type="text" id="song-search-input" class="text-input" placeholder="Search song, or paste a Spotify or YouTube link" value="${esc(runtime.searchQuery)}" autocomplete="off" />
            <button type="submit" class="btn-secondary" id="host-search-btn">${runtime.searchLoading ? "..." : "Search"}</button>
          </form>
          <div id="host-search-results">${renderSearchResultsHtml()}</div>
          <div style="margin-top: 14px;">
            <button type="button" class="text-btn" id="btn-toggle-manual" style="padding-left: 0;">
              ${runtime.manualEntryOpen ? "Hide manual paper slip" : "Or write song & artist manually"}
            </button>
          </div>
          ${
            runtime.manualEntryOpen
              ? `<form id="manual-slip-form" style="margin-top: 12px; display: grid; grid-template-columns: 1fr 1fr auto; gap: 10px;">
                  <input type="text" id="manual-title" class="text-input" placeholder="Song title" value="${esc(runtime.manualTitleDraft || "")}" required />
                  <input type="text" id="manual-artist" class="text-input" placeholder="Artist" value="${esc(runtime.manualArtistDraft || "")}" required />
                  <button type="submit" class="btn-secondary">Drop in pot</button>
                </form>`
              : ""
          }`
            : ""
        }

        <div class="section-block">
          <h3>Your folded slips (${mySlips.length} of ${requiredSlips})</h3>
          ${
            mySlips.length > 0
              ? `<ul class="my-slips-list">
                  ${mySlips
                    .map(
                      (s) => `
                    <li class="my-slip-row">
                      <div>
                        <strong>${esc(s.title)}</strong>
                        <span>${esc(s.artist)}${s.releaseYear ? ` (${s.releaseYear})` : ""}</span>
                      </div>
                      <button type="button" class="btn-danger-link" data-remove-slip="${esc(s.id)}">Remove</button>
                    </li>`
                    )
                    .join("")}
                </ul>`
              : `<p class="small-note" style="margin-top: 8px;">Nothing dropped yet.</p>`
          }
        </div>
      </div>

      <aside class="surface-panel pot-stage">
        ${renderPotVisualHtml(state.slips.length)}
        <div>
          <div class="pot-count-readout">${state.slips.length} ${state.slips.length === 1 ? "slip" : "slips"} in the pot</div>
        </div>
        <button type="button" class="btn-primary btn-block" id="btn-finish-player-slips" ${mySlips.length === 0 ? "disabled" : ""}>
          ${isLastPlayer ? "Seal & shuffle the pot" : `Next player: ${esc(state.players[state.collectPlayerIndex + 1].name)}`}
        </button>
      </aside>
    </section>
  `;

  wireSongEntryListeners(currentPlayer.id, () => persistAndRender());

  dom.main.querySelectorAll("[data-remove-slip]").forEach((btn) => {
    btn.addEventListener("click", () => {
      removeSlipFromPot(state, btn.dataset.removeSlip);
      persistAndRender();
    });
  });

  document.getElementById("btn-finish-player-slips").addEventListener("click", () => {
    runtime.searchResults = [];
    runtime.searchQuery = "";
    runtime.manualTitleDraft = "";
    runtime.manualArtistDraft = "";
    runtime.manualEntryOpen = false;
    if (isLastPlayer) {
      if (state.gameVariant === "audio_twist") {
        const twRes = populateAudioTwistDeck(state);
        if (!twRes.ok) {
          showToast(twRes.error, "error");
          return;
        }
        finalizeAndShufflePot(state, { skipShuffle: true });
        playPaperDraw();
      } else if (state.gameVariant === "music_bingo") {
        const bRes = startMusicBingoGame(state);
        if (!bRes.ok) {
          showToast(bRes.error, "error");
          return;
        }
        playPaperDraw();
        persistAndRender();
        autoPlayAndTrackSlip(getCurrentSlip(state));
        return;
      } else {
        finalizeAndShufflePot(state, { preserveScores: isMrWhiteTheme && state.mrWhite.roundNumber > 1 });
        playPaperDraw();
      }
    } else {
      state.collectPlayerIndex += 1;
      state.collectPrivacyOpen = false;
    }
    persistAndRender();
  });
}

function renderSearchResultsHtml() {
  if (runtime.searchLoading) return `<p class="small-note" style="margin-top: 10px;">Searching tracks...</p>`;
  if (runtime.searchError) return `<p class="small-note" style="margin-top: 10px; color: var(--coral);">${esc(runtime.searchError)}</p>`;
  if (runtime.searchDoneEmpty && runtime.searchQuery.trim()) {
    return `<p class="small-note" style="margin-top: 10px;">No songs matched "${esc(runtime.searchQuery.trim())}". Try Artist + Title, paste a Spotify/YouTube link, or add manually below.</p>`;
  }
  if (runtime.searchResults.length === 0) return "";
  return `
    <div class="search-results">
      ${runtime.searchResults
        .map(
          (t, idx) => `
        <button type="button" class="search-result-btn" data-pick-track="${idx}">
          ${t.artwork ? `<img class="search-thumb" src="${esc(t.artwork)}" alt="" />` : `<span class="search-thumb" aria-hidden="true"></span>`}
          <span class="search-info">
            <span class="search-title">${esc(t.title)}</span>
            <span class="search-artist">${esc(t.artist)}${t.source === "youtube" ? " · YouTube" : ""}${t.releaseYear ? ` · ${t.releaseYear}` : ""}</span>
          </span>
          <span class="search-action-text">Drop in pot</span>
        </button>`
        )
        .join("")}
    </div>
  `;
}

async function searchTracksForPhone(query) {
  const trimmed = String(query || "").trim();
  if (!trimmed) return [];
  // Direct pasted YouTube / Spotify links always resolve directly first
  if (parseYouTubeVideoId(trimmed) || trimmed.includes("open.spotify.com/track/") || trimmed.startsWith("spotify:track:")) {
    return searchTracksUnified(trimmed, false);
  }
  // If connected to a Host over PeerJS, ask Host first (uses Host's Spotify API when Host is connected!)
  if (runtime.phoneClient && typeof runtime.phoneClient.searchViaHost === "function") {
    try {
      const hostTracks = await runtime.phoneClient.searchViaHost(trimmed);
      if (Array.isArray(hostTracks) && hostTracks.length > 0) return hostTracks;
    } catch {
      // Fall back smoothly to catalog search
    }
  }
  return searchTracksUnified(trimmed, false);
}

function wireSongEntryListeners(playerId, onAdded) {
  const searchForm = document.getElementById("song-search-form");
  const searchInput = document.getElementById("song-search-input");

  const bindPickButtons = () => {
    const liveWrap = document.getElementById("host-search-results") || dom.main;
    liveWrap.querySelectorAll("[data-pick-track]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const track = runtime.searchResults[Number(btn.dataset.pickTrack)];
        if (!track) return;
        const res = addSlipToPot(state, playerId, track);
        if (!res.ok) {
          showToast(res.error, "error");
          return;
        }
        playSlipDrop();
        runtime.searchResults = [];
        runtime.searchDoneEmpty = false;
        runtime.searchError = "";
        runtime.searchQuery = "";
        onAdded();
      });
    });
  };

  const updateResultsInPlace = () => {
    const liveWrap = document.getElementById("host-search-results");
    const liveBtn = document.getElementById("host-search-btn");
    if (liveWrap) {
      liveWrap.innerHTML = renderSearchResultsHtml();
      bindPickButtons();
    }
    if (liveBtn) liveBtn.textContent = runtime.searchLoading ? "..." : "Search";
  };

  const runSearch = async (q) => {
    const trimmed = String(q || "").trim();
    if (!trimmed) {
      runtime.searchResults = [];
      runtime.searchDoneEmpty = false;
      runtime.searchError = "";
      runtime.searchLoading = false;
      updateResultsInPlace();
      return;
    }
    const seq = ++runtime.searchSeq;
    runtime.searchLoading = true;
    runtime.searchDoneEmpty = false;
    runtime.searchError = "";
    updateResultsInPlace();
    try {
      const results = await searchTracksUnified(trimmed, runtime.spotifyConnected);
      if (seq !== runtime.searchSeq) return;
      runtime.searchResults = results;
      runtime.searchDoneEmpty = results.length === 0;
    } catch {
      if (seq !== runtime.searchSeq) return;
      runtime.searchResults = [];
      runtime.searchError = "Search unavailable right now. You can add the song manually below.";
    } finally {
      if (seq !== runtime.searchSeq) return;
      runtime.searchLoading = false;
      updateResultsInPlace();
    }
  };

  searchForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
    await runSearch(searchInput.value);
  });

  searchInput?.addEventListener("input", () => {
    const val = searchInput.value;
    runtime.searchQuery = val;
    if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
    const trimmed = val.trim();
    if (!trimmed) {
      runtime.searchResults = [];
      runtime.searchDoneEmpty = false;
      runtime.searchError = "";
      runtime.searchLoading = false;
      updateResultsInPlace();
      return;
    }
    if (trimmed.length >= 2) {
      runtime.searchDebounceTimer = window.setTimeout(() => runSearch(trimmed), 320);
    }
  });

  searchInput?.addEventListener("paste", () => {
    window.setTimeout(() => {
      const val = searchInput.value.trim();
      if (parseYouTubeVideoId(val) || val.includes("open.spotify.com/track/") || val.startsWith("spotify:track:")) {
        if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
        runSearch(val);
      }
    }, 30);
  });

  bindPickButtons();

  document.getElementById("btn-toggle-manual")?.addEventListener("click", () => {
    runtime.manualEntryOpen = !runtime.manualEntryOpen;
    render();
    if (runtime.manualEntryOpen) document.getElementById("manual-title")?.focus();
  });

  document.getElementById("manual-title")?.addEventListener("input", (e) => {
    runtime.manualTitleDraft = e.target.value;
  });
  document.getElementById("manual-artist")?.addEventListener("input", (e) => {
    runtime.manualArtistDraft = e.target.value;
  });

  document.getElementById("manual-slip-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const res = addSlipToPot(state, playerId, {
      title: document.getElementById("manual-title").value.trim(),
      artist: document.getElementById("manual-artist").value.trim(),
    });
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    runtime.manualTitleDraft = "";
    runtime.manualArtistDraft = "";
    playSlipDrop();
    onAdded();
  });
}

function renderCollectRoomHost() {
  const pinFormatted = formatPinDisplay(state.roomCode);
  const joinUrl = buildJoinUrl(state.roomCode, runtime.serverInfo);
  if (runtime.cachedQrUrl !== joinUrl || !runtime.cachedQrSvg) {
    runtime.cachedQrUrl = joinUrl;
    runtime.cachedQrSvg = renderQRSvg(joinUrl, { ariaLabel: `Join Guilty Tracker PIN ${pinFormatted}` });
  }
  const qrSvg = runtime.cachedQrSvg;
  const submitSongs = needsSongSubmission(state);
  const required = getRequiredSlipsPerPlayer(state);
  const isInstantHitster = state.gameVariant === "hitster" && state.hitsterSource !== "players";
  const isInstantTwist = state.gameVariant === "audio_twist" && state.twistSource !== "players";
  const isInstantBingo = state.gameVariant === "music_bingo" && state.bingoSource !== "players";
  const isShowdown = state.gameVariant === "prompt_showdown";
  const minPlayers =
    state.gameVariant === "mr_white"
      ? 3
      : isInstantHitster || isInstantTwist || isInstantBingo
        ? 1
        : 2;
  const hitsterPoolCount = isInstantHitster ? getFilteredHitsterPool(state).length : 0;
  const hitsterDeckCount = isInstantHitster ? Math.min(state.hitsterRoundCount, hitsterPoolCount) : 0;
  const bingoRequiredItems = state.gameVariant === "music_bingo" ? getBingoRequiredItemCount(state.bingoGridSize) : 0;
  const bingoUniqueCount =
    state.gameVariant === "music_bingo"
      ? getBingoUniqueSquaresFromPool(getBingoPool(state), state.bingoCardType).length
      : 0;
  const bingoReady = state.gameVariant !== "music_bingo" || bingoUniqueCount >= bingoRequiredItems;
  const twistReady =
    state.gameVariant !== "audio_twist" ||
    getAudioTwistPool(state).length >= (state.twistStyle === "double" ? 4 : 3);
  const canLaunch =
    state.players.length >= minPlayers &&
    (!submitSongs || state.slips.length > 0) &&
    (!isInstantHitster || hitsterPoolCount >= 4) &&
    bingoReady &&
    twistReady &&
    !runtime.hitsterYearFixing;

  const headingByMode = {
    guilty_pot: "Guilty Pot Live Lobby",
    hitster:
      state.hitsterSource === "playlist"
        ? "Hitster Playlist Lobby"
        : state.hitsterSource === "random"
          ? "Hitster Curated Deck Lobby"
          : "Hitster Player Picks Lobby",
    mr_white: "Music Mr. White Live Lobby",
    prompt_showdown: "Prompt Showdown Live Lobby",
    audio_twist: `Audio Twist Lobby (${getAudioTwistStyleLabel(state.twistStyle)})`,
    music_bingo: `Music Bingo Lobby (${state.bingoGridSize}×${state.bingoGridSize})`,
  }[state.gameVariant];

  const instruction = submitSongs
    ? state.gameVariant === "music_bingo"
      ? `Players enter PIN <strong>${esc(pinFormatted)}</strong> and drop songs into the shared Bingo pool (<strong>${bingoUniqueCount} / ${bingoRequiredItems}</strong> needed for ${state.bingoGridSize}×${state.bingoGridSize}).`
      : `Players enter PIN <strong>${esc(pinFormatted)}</strong> (or scan the QR) and secretly drop ${required} ${required === 1 ? "song" : "songs"} from their phones.`
    : isShowdown
      ? `Players enter PIN <strong>${esc(pinFormatted)}</strong> to join! Once everyone is in, launch Prompt Round 1 and every phone receives the secret prompt.`
      : state.gameVariant === "audio_twist"
        ? `Players enter PIN <strong>${esc(pinFormatted)}</strong> to join! Mode: <strong>${esc(getAudioTwistStyleLabel(state.twistStyle))}</strong> · Deck: <strong>${esc(getAudioTwistDeckLabel(state))}</strong>.`
        : state.gameVariant === "music_bingo"
          ? `Players enter PIN <strong>${esc(pinFormatted)}</strong> to join! Pool: <strong>${esc(getBingoPoolLabel(state))}</strong> (${bingoUniqueCount} tracks) · Target: <strong>${esc(getBingoPatternLabel(state.bingoWinPattern))}</strong>.`
          : state.gameVariant === "hitster"
            ? `Players enter PIN <strong>${esc(pinFormatted)}</strong> to join! Active deck: <strong>${esc(getHitsterDeckLabel(state))}</strong> (${hitsterDeckCount} rounds).`
            : `Players enter PIN <strong>${esc(pinFormatted)}</strong> to join! Once ${minPlayers}+ players are in, hit Deal secret songs to send each player their hidden song card.`;

  const startBtnLabel =
    runtime.hitsterYearFixing
      ? "Checking original release years..."
      : isShowdown
        ? `Start Prompt Round 1 (${state.showdownRoundCount} rounds)`
        : state.gameVariant === "audio_twist"
          ? `Start ${getAudioTwistStyleLabel(state.twistStyle)}`
          : state.gameVariant === "music_bingo"
            ? `Deal ${state.bingoGridSize}×${state.bingoGridSize} Bingo Cards & Play!`
            : isInstantHitster
              ? `Start Hitster (${hitsterDeckCount} songs)`
              : state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring"
                ? "Deal secret songs to phones"
                : state.gameVariant === "mr_white"
                  ? "Start listening round"
                  : "Seal & shuffle the pot";

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <h1>${esc(headingByMode)}</h1>
        <p>${instruction}</p>

        <div class="section-block">
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
            <h2 style="margin: 0;">Connected players (${state.players.length})</h2>
            ${
              submitSongs && state.players.length > 0
                ? (() => {
                    const doneCount = state.players.filter((p) => getSlipsByPlayer(state, p.id).length >= required).length;
                    const allDone = doneCount === state.players.length;
                    return `<span class="vote-status-pill ${allDone ? "is-locked" : "is-waiting"}">${allDone ? `✓ All ${doneCount}/${state.players.length} ready` : `${doneCount} / ${state.players.length} ready`}</span>`;
                  })()
                : ""
            }
          </div>
          ${
            state.players.length > 0
              ? `<ul class="leaderboard-list">
                  ${state.players
                    .map((p) => {
                      const count = getSlipsByPlayer(state, p.id).length;
                      const rightText = submitSongs
                        ? `<span class="${count >= required ? "reveal-points" : "small-note"}">${count} / ${required} slips</span>`
                        : `<span class="reveal-points">Ready</span>`;
                      return `
                      <li class="leaderboard-row">
                        <div class="player-identity">
                          <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                          <span class="player-name">${esc(p.name)} ${renderCoHostBadgeHtml(p.id)}</span>
                        </div>
                        <div class="player-row-actions">
                          ${rightText}
                          ${renderCoHostToggleBtnHtml(p.id)}
                          <button type="button" class="btn-subtle-link" data-kick-player="${esc(p.id)}" title="Remove ${esc(p.name)} (they can rejoin)">Remove</button>
                          <button type="button" class="btn-danger-link" data-ban-player="${esc(p.id)}" title="Ban ${esc(p.name)} (blocks rejoining)">Ban</button>
                        </div>
                      </li>`;
                    })
                    .join("")}
                </ul>`
              : `<p class="small-note" style="margin-top: 8px;">Waiting for players to enter Game PIN ${esc(pinFormatted)}...</p>`
          }
        </div>

        ${renderBannedPlayersHtml()}

        ${
          isClassicMrWhite(state)
            ? `<div class="section-block">
                <h2>Group setup</h2>
                ${renderMrWhiteRoleConfigHtml(state.players.length, { showHeader: false })}
              </div>`
            : ""
        }
      </div>

      <aside class="surface-panel pot-stage">
        <div class="pin-hero-box">
          <div class="pin-label">Game PIN</div>
          <div class="pin-digits">${esc(pinFormatted)}</div>
          <div id="lobby-signal-status" class="lobby-signal-pill ${runtime.roomSignalingConnected ? "is-live" : "is-reconnecting"}" style="margin-top: 8px;">
            <span class="lobby-signal-dot" aria-hidden="true"></span>
            ${
              runtime.roomSignalingConnected
                ? "Lobby live"
                : `Reconnecting lobby... <button type="button" class="text-btn" id="btn-retry-lobby-signal" style="padding: 0 6px; font-size: 0.78rem;">Retry</button>`
            }
          </div>
          <button type="button" class="text-btn" id="btn-copy-pin" style="margin-top: 6px;">Copy PIN &amp; join link</button>
        </div>

        <div class="qr-large">${qrSvg}</div>
        <p class="small-note" style="word-break: break-all;">${esc(joinUrl)}</p>

        ${submitSongs ? `<p class="small-note">${state.slips.length} secret ${state.slips.length === 1 ? "slip" : "slips"} in the pot.</p>` : ""}

        <button type="button" class="btn-primary btn-block" id="btn-seal-room-pot" ${canLaunch ? "" : "disabled"}>
          ${esc(startBtnLabel)}
        </button>
      </aside>
    </section>
  `;

  if (isClassicMrWhite(state)) {
    wireMrWhiteRoleConfigListeners();
  }

  wirePlayerModerationListeners(dom.main);

  document.getElementById("btn-retry-lobby-signal")?.addEventListener("click", () => {
    runtime.roomHost?.reconnectSignaling();
  });

  document.getElementById("btn-copy-pin")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`Join Guilty Tracker! PIN: ${pinFormatted} - ${joinUrl}`);
      showToast("Game PIN and link copied.", "success");
    } catch {
      showToast(`Game PIN: ${pinFormatted}`);
    }
  });

  document.getElementById("btn-seal-room-pot")?.addEventListener("click", async () => {
    if (state.gameVariant === "prompt_showdown") {
      const res = startPromptShowdownGame(state);
      if (!res.ok) {
        showToast(res.error, "error");
        return;
      }
      playPaperDraw();
      persistAndRender({ clearVotes: true, clearSubmissions: true });
      return;
    }

    if (state.gameVariant === "audio_twist") {
      const deckRes = populateAudioTwistDeck(state);
      if (!deckRes.ok) {
        showToast(deckRes.error, "error");
        return;
      }
      finalizeAndShufflePot(state, { skipShuffle: true });
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      return;
    }

    if (state.gameVariant === "music_bingo") {
      const res = startMusicBingoGame(state);
      if (!res.ok) {
        showToast(res.error, "error");
        return;
      }
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      autoPlayAndTrackSlip(getCurrentSlip(state));
      return;
    }

    if (state.gameVariant === "hitster" && state.hitsterSource !== "players") {
      const ok = await prepareAndLaunchHitsterDeck();
      if (!ok) return;
      playPaperDraw();
      persistAndRender();
      return;
    }

    if (state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring") {
      const roleRes = assignMrWhiteRoles(state);
      if (!roleRes.ok) {
        showToast(roleRes.error, "error");
        return;
      }
      finalizeMrWhiteCardGame(state, { preserveScores: state.mrWhite.roundNumber > 1 });
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      return;
    }

    const res = finalizeAndShufflePot(state, { preserveScores: state.gameVariant === "mr_white" && state.mrWhite.roundNumber > 1 });
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    playPaperDraw();
    persistAndRender();
  });
}

/* ==========================================================================
   View 3: Pot Ready (Guilty Pot / Hitster / Mr. White Theme Bring)
   ========================================================================== */

function renderPotReady() {
  const isHitster = state.gameVariant === "hitster";
  const isMrWhite = state.gameVariant === "mr_white";
  const isTwist = state.gameVariant === "audio_twist";

  dom.main.innerHTML = `
    <section class="handoff-stage" style="max-width: 640px;">
      ${renderPotVisualHtml(state.potOrder.length)}
      <h1 style="margin-top: 12px;">${
        isTwist
          ? `${state.twist?.rounds?.length || state.potOrder.length} Audio Twist rounds ready`
          : isHitster
            ? `${state.potOrder.length} Hitster songs ready`
            : isMrWhite
              ? "Songs are in! Hunt Mr. White"
              : "The pot is shuffled"
      }</h1>
      <p>${
        isTwist
          ? `Mode: <strong>${esc(getAudioTwistStyleLabel(state.twistStyle))}</strong> · Deck: <strong>${esc(state.twist?.deckLabel || getAudioTwistDeckLabel(state))}</strong>. Turn up your speaker and race to recognize each twisted clip!`
          : isHitster
            ? `Deck: <strong>${esc(getHitsterDeckLabel(state))}</strong>. Every player starts with the <strong>${state.hitsterAnchorYear || 2000}</strong> anchor card.${state.hitsterBonusGuessEnabled ? " Name the Artist & Song Title for bonus points and extra chips!" : ""}`
            : `${state.potOrder.length} ${state.potOrder.length === 1 ? "song is" : "songs are"} ready for ${state.players.length} players.`
      }</p>

      ${
        runtime.spotifyConnected
          ? `<div style="text-align: left; margin: 0 auto 22px; max-width: 480px;">
              ${renderPlaylistSelectorHtml("pot-ready-playlist-select")}
              <label class="switch-row" style="margin-top: 10px;">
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
          runtime.spotifyConnected && getUnaddedSlipsCount() > 0 && !state.autoAddToPlaylist
            ? `<button type="button" class="btn-secondary btn-block" id="btn-pre-playlist" ${runtime.playlistBusy ? "disabled" : ""}>
                ${runtime.playlistBusy ? "Adding songs to Spotify..." : `Add ${getUnaddedSlipsCount()} songs to Spotify playlist`}
              </button>`
            : !runtime.spotifyConnected
              ? `<button type="button" class="text-btn" id="btn-connect-for-playlist">Connect Spotify for full speaker autoplay &amp; playlists</button>`
              : ""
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
    runtime.blitzEndBeepedFor = null;
    persistAndRender({ clearVotes: true });
    if (state.gameVariant === "audio_twist") {
      launchAudioTwistPlayback(getCurrentTwistRound(state), state, runtime, getNewModeHelpers());
    } else {
      autoPlayAndTrackSlip(getCurrentSlip(state));
    }
  });

  document.getElementById("btn-pre-playlist")?.addEventListener("click", handleCreatePlaylist);
  document.getElementById("btn-connect-for-playlist")?.addEventListener("click", openSpotifyModal);
}

/* ==========================================================================
   View 4: Round Loop Router
   ========================================================================== */

function renderRound() {
  if (state.gameVariant === "mr_white") {
    renderMrWhiteRound();
    return;
  }
  if (state.gameVariant === "prompt_showdown") {
    renderPromptShowdownRound(state, runtime, getNewModeHelpers());
    return;
  }
  if (state.gameVariant === "audio_twist") {
    renderAudioTwistRound(state, runtime, getNewModeHelpers());
    return;
  }
  if (state.gameVariant === "music_bingo") {
    renderMusicBingoRound(state, runtime, getNewModeHelpers());
    return;
  }

  const slip = getCurrentSlip(state);
  if (!slip) {
    stopPreviewAudio();
    state.phase = "finished";
    persistAndRender();
    return;
  }

  const pinBadgeText = state.mode === "room" && state.roomCode ? ` · PIN ${formatPinDisplay(state.roomCode)}` : "";
  if (state.roundSubPhase === "playing") {
    renderRoundPlaying(slip, pinBadgeText);
    return;
  }
  renderRoundReveal(slip);
}

/* ==========================================================================
   Music Mr. White Screens (Classic 3-Group Elimination + Secret Theme)
   ========================================================================== */

function renderMrWhiteVoteTallyHtml(tally, players) {
  const entries = Object.entries(tally || {}).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return "";
  const byId = new Map((players || []).map((p) => [p.id, p]));
  return `
    <div class="section-block">
      <h3>Vote tally</h3>
      <ul class="leaderboard-list">
        ${entries
          .map(([pid, count]) => {
            const p = byId.get(pid);
            return `
              <li class="leaderboard-row">
                <div class="player-identity">
                  <span class="player-avatar" style="background-color: ${esc(p?.color || "#666")}">${esc(getInitials(p?.name || "?"))}</span>
                  <span class="player-name">${esc(p?.name || "Player")}</span>
                </div>
                <span class="reveal-points">${count} ${count === 1 ? "vote" : "votes"}</span>
              </li>`;
          })
          .join("")}
      </ul>
    </div>
  `;
}

function renderMrWhiteRound() {
  const pinBadgeText = state.mode === "room" && state.roomCode ? ` · PIN ${formatPinDisplay(state.roomCode)}` : "";
  const isClassic = isClassicMrWhite(state);
  const mrw = state.mrWhite;

  // 1) Pass & Play: Secret Song Card Handoff (Classic 3-Group)
  if (state.roundSubPhase === "mrwhite_cards") {
    const player = state.players[state.collectPlayerIndex];
    if (!player) {
      startMrWhiteDiscussion(state);
      persistAndRender();
      return;
    }

    const role = mrw.roles?.[player.id] || "civilian";
    const isMrWhite = role === "mr_white";
    const mySong = role === "undercover" ? mrw.undercoverSong : mrw.civilianSong;
    const isLast = state.collectPlayerIndex >= state.players.length - 1;

    if (!state.collectPrivacyOpen) {
      dom.main.innerHTML = `
        <section class="handoff-stage">
          <p class="small-note">Music Mr. White · Match ${mrw.roundNumber}</p>
          <div class="handoff-avatar" style="background-color: ${esc(player.color)}">${esc(getInitials(player.name))}</div>
          <h1>Pass to ${esc(player.name)}</h1>
          <p>Player ${state.collectPlayerIndex + 1} of ${state.players.length}. Keep the screen hidden while you check your secret card.</p>
          <button type="button" class="btn-primary" id="btn-mrw-show-card">I'm ${esc(player.name)}, show my card</button>
        </section>
      `;
      document.getElementById("btn-mrw-show-card").addEventListener("click", () => {
        state.collectPrivacyOpen = true;
        persistAndRender();
      });
      return;
    }

    dom.main.innerHTML = `
      <section class="handoff-stage" style="max-width: 560px;">
        <p class="small-note">${esc(player.name)}'s secret card</p>
        ${
          isMrWhite
            ? `<div class="mrwhite-role-card is-impostor" style="margin: 16px 0; text-align: left;">
                <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">You are MR. WHITE</h1>
                <p class="small-note" style="color: var(--text);">You have NO song! Listen carefully to everyone else's clues, say something convincing, and try to figure out the Civilians' song.</p>
              </div>`
            : `<article class="paper-slip" style="margin: 18px 0; text-align: left;">
                <div class="paper-slip-top">
                  <div class="slip-vinyl-placeholder" aria-hidden="true"></div>
                  <div class="slip-meta">
                    <div class="slip-title">${esc(mySong?.title || "Secret Song")}</div>
                    <div class="slip-artist">${esc(mySong?.artist || "")}</div>
                  </div>
                </div>
                ${buildSongLookupLinksHtml(mySong)}
              </article>
              <p class="small-note" style="margin: 0 auto 20px;">Memorize this song — you could be a Civilian or an Undercover! Each round, say a word or short clue related to it without giving it away.</p>`
        }
        <button type="button" class="btn-primary btn-block" id="btn-mrw-hide-card">
          ${isLast ? "Hide & start Clue Round 1" : `Hide & pass to ${esc(state.players[state.collectPlayerIndex + 1].name)}`}
        </button>
      </section>
    `;

    document.getElementById("btn-mrw-hide-card").addEventListener("click", () => {
      state.collectPrivacyOpen = false;
      if (isLast) {
        startMrWhiteDiscussion(state);
      } else {
        state.collectPlayerIndex += 1;
      }
      persistAndRender();
    });
    return;
  }

  // 2) Discussion & Clue Speaking Order (Classic 3-Group — runs for Clue Round 1, 2, 3...)
  if (state.roundSubPhase === "mrwhite_discuss") {
    const stats = getMrWhiteAliveStats(state);
    const aliveSet = new Set(stats.aliveIds);
    const order = (mrw.speakingOrder || [])
      .filter((id) => aliveSet.has(id))
      .map((id) => getPlayerById(state, id))
      .filter(Boolean);
    const clueRound = mrw.clueRound || 1;
    const eliminated = mrw.eliminated || [];
    const threatsParts = [];
    if (stats.aliveUndercovers > 0) {
      threatsParts.push(`${stats.aliveUndercovers} Undercover${stats.aliveUndercovers === 1 ? "" : "s"}`);
    }
    if (stats.aliveMrWhites > 0) {
      threatsParts.push(`${stats.aliveMrWhites} Mr. White`);
    }

    // Optional private card re-check for Pass & Play
    let passPeekHtml = "";
    if (state.mode === "pass") {
      const peekPlayer = runtime.passPeekPlayerId ? getPlayerById(state, runtime.passPeekPlayerId) : null;
      const peekRole = peekPlayer ? mrw.roles?.[peekPlayer.id] || "civilian" : null;
      const peekSong = peekRole === "undercover" ? mrw.undercoverSong : mrw.civilianSong;
      passPeekHtml = `
        <div class="section-block">
          <h3>Forgot your song?</h3>
          ${
            peekPlayer && runtime.passPeekOpen
              ? `${
                  peekRole === "mr_white"
                    ? `<div class="mrwhite-role-card is-impostor" style="margin: 10px 0;">
                        <strong>${esc(peekPlayer.name)} — You are MR. WHITE</strong>
                        <p class="small-note" style="color: var(--text);">No song card! Listen to clues and bluff.</p>
                      </div>`
                    : `<article class="paper-slip" style="margin: 10px 0; text-align: left;">
                        <div class="paper-slip-top">
                          <div class="slip-vinyl-placeholder" aria-hidden="true"></div>
                          <div class="slip-meta">
                            <div class="slip-title">${esc(peekSong?.title || "")}</div>
                            <div class="slip-artist">${esc(peekSong?.artist || "")}</div>
                          </div>
                        </div>
                        ${buildSongLookupLinksHtml(peekSong)}
                      </article>`
                }
                <button type="button" class="btn-secondary btn-block" id="btn-mrw-close-peek">Hide card</button>`
              : `<div class="input-row" style="margin-top: 8px;">
                  <select class="select-input" id="mrw-peek-select" aria-label="Select player to peek at card">
                    <option value="">Choose player to peek privately...</option>
                    ${order.map((p) => `<option value="${esc(p.id)}" ${runtime.passPeekPlayerId === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
                  </select>
                  <button type="button" class="btn-secondary" id="btn-mrw-open-peek" ${runtime.passPeekPlayerId ? "" : "disabled"}>Show</button>
                </div>`
          }
        </div>
      `;
    }

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · Match ${mrw.roundNumber} · Clue Round ${clueRound}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel">
          <div class="mrw-status-strip">
            <span class="mrw-status-pill">${stats.totalAlive} alive</span>
            <span class="mrw-status-pill">Still hidden: ${esc(threatsParts.join(" & ") || "None")}</span>
            ${clueRound === 1 && state.mrWhiteProtectFirstSpeaker ? `<span class="mrw-status-pill">Round 1: Mr. White won't speak first</span>` : ""}
          </div>

          <h1>Clue Round ${clueRound}</h1>
          <p>${
            state.mode === "room"
              ? "Every alive player can see their secret song on their phone (Mr. White has no song). Go down the speaking order and say 1 word or clue related to your song!"
              : "Go down the speaking order below: each alive player says 1 word or clue related to their song without naming it!"
          }</p>

          <div class="section-block">
            <h2>Speaking order (${order.length} alive)</h2>
            <ol class="clue-order-list">
              ${order
                .map(
                  (p, i) => `
                <li class="leaderboard-row">
                  <div class="player-identity">
                    <span class="leaderboard-rank">${i + 1}</span>
                    <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                    <span class="player-name">${esc(p.name)}</span>
                  </div>
                  <span class="small-note">Say 1 clue</span>
                </li>`
                )
                .join("")}
            </ol>
          </div>

          ${renderMrWhiteEliminatedListHtml(eliminated, state.players)}
          ${passPeekHtml}
        </div>

        <aside class="surface-panel pot-stage">
          <div class="pot-count-readout">Ready to vote someone out?</div>
          <p class="small-note">Once every alive player has given their clue for Round ${clueRound}, open the vote. The player with the most votes is eliminated and their role is revealed!</p>
          <button type="button" class="btn-primary btn-block" id="btn-mrw-open-vote">
            Start Round ${clueRound} Vote
          </button>
          ${
            clueRound === 1 && eliminated.length === 0
              ? `<button type="button" class="text-btn" id="btn-mrw-redeem-pair">Deal a different song pair</button>`
              : ""
          }
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("mrw-peek-select")?.addEventListener("change", (e) => {
      runtime.passPeekPlayerId = e.target.value;
      runtime.passPeekOpen = false;
      render();
    });
    document.getElementById("btn-mrw-open-peek")?.addEventListener("click", () => {
      if (!runtime.passPeekPlayerId) return;
      runtime.passPeekOpen = true;
      render();
    });
    document.getElementById("btn-mrw-close-peek")?.addEventListener("click", () => {
      runtime.passPeekOpen = false;
      runtime.passPeekPlayerId = "";
      render();
    });
    document.getElementById("btn-mrw-open-vote").addEventListener("click", () => {
      runtime.passPeekOpen = false;
      runtime.passPeekPlayerId = "";
      startMrWhiteVoting(state);
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: true });
    });
    document.getElementById("btn-mrw-redeem-pair")?.addEventListener("click", () => {
      runtime.passPeekOpen = false;
      runtime.passPeekPlayerId = "";
      assignMrWhiteRoles(state);
      if (state.mode === "pass") {
        state.roundSubPhase = "mrwhite_cards";
        state.collectPlayerIndex = 0;
        state.collectPrivacyOpen = false;
      }
      persistAndRender({ clearVotes: true });
      showToast("Dealt a fresh secret song pair & roles!", "success");
    });
    return;
  }

  // 3) Theme-Bring Listening Stage (for Secret Theme sub-variant)
  if (state.roundSubPhase === "mrwhite_listen") {
    const slip = getCurrentSlip(state);
    const existingMrwListen = dom.main.querySelector("[data-mrw-listen-key]");
    const mrwListenKey = `${state.mrWhite.listenIndex}_${slip?.id || ""}`;
    if (existingMrwListen && existingMrwListen.dataset.mrwListenKey === mrwListenKey) {
      return;
    }
    const submitter = slip ? getPlayerById(state, slip.playerId) : null;
    const isLastTrack = state.mrWhite.listenIndex + 1 >= state.potOrder.length;
    const spotifyOpenUrl = slip ? buildSpotifyOpenUrl(slip) : "";
    const qrSvg = slip ? renderQRSvg(spotifyOpenUrl, { ariaLabel: `Open ${slip.title} on Spotify` }) : "";
    const showPreviewAudio = Boolean(
      slip?.previewUrl &&
      (!runtime.spotifyConnected || (runtime.spotifyPlaybackState === "fallback" && runtime.spotifyPlaybackSlipId === (slip.id || slip.title || "")))
    );

    dom.main.innerHTML = `
      <div data-mrw-listen-key="${esc(mrwListenKey)}">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 18px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · Track ${state.mrWhite.listenIndex + 1} of ${state.potOrder.length}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel playback-deck">
          <article class="paper-slip">
            <div class="paper-slip-top">
              ${slip?.artwork ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder is-spinning" aria-hidden="true"></div>`}
              <div class="slip-meta">
                <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(slip?.title || "Track")}</h1>
                <div class="slip-artist">${esc(slip?.artist || "")}</div>
              </div>
            </div>
            <div class="slip-owner-reveal">
              <span class="slip-owner-label">Brought by</span>
              <span class="slip-owner-name">
                <span class="player-avatar" style="background-color: ${esc(submitter?.color || "#1ED760")}">${esc(getInitials(submitter?.name || "?"))}</span>
                ${esc(submitter?.name || "Player")}
              </span>
            </div>
          </article>

          ${
            slip?.youtubeId
              ? `<div class="youtube-embed-wrap">
                  <iframe class="youtube-embed-frame" src="${esc(buildYouTubeEmbedUrl(slip.youtubeId, { autoplay: true }))}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen title="YouTube player"></iframe>
                </div>`
              : showPreviewAudio
                ? `<audio id="stage-preview-audio" class="preview-audio" controls autoplay src="${esc(slip.previewUrl)}"></audio>`
                : ""
          }

          <div class="hitster-qr-box">
            <div class="qr-frame">${qrSvg}</div>
            <div style="flex: 1; min-width: 0;">
              <h3>Does this match the secret theme?</h3>
              <p class="small-note" style="margin-bottom: 10px;">Listen closely to spot who is bluffing.</p>
              <div class="qr-actions">
                <a class="btn-secondary" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Open in Spotify</a>
              </div>
            </div>
          </div>
        </div>

        <aside class="surface-panel">
          <h2>Tracks played</h2>
          <ul class="reveal-list" style="margin-bottom: 20px;">
            ${state.potOrder
              .map((sid, idx) => {
                const s = state.slips.find((x) => x.id === sid);
                const owner = s ? getPlayerById(state, s.playerId) : null;
                return `
                <li class="reveal-row ${idx === state.mrWhite.listenIndex ? "is-correct" : ""}">
                  <div class="player-identity">
                    <span class="player-avatar" style="background-color: ${esc(owner?.color || "#666")}">${esc(getInitials(owner?.name || "?"))}</span>
                    <div>
                      <div class="player-name">${esc(owner?.name || "Player")}</div>
                      <div class="small-note">${idx <= state.mrWhite.listenIndex && s ? `${esc(s.title)} · ${esc(s.artist)}` : "Coming up..."}</div>
                    </div>
                  </div>
                </li>`;
              })
              .join("")}
          </ul>
          <button type="button" class="btn-primary btn-block" id="btn-mrwhite-next-track">
            ${isLastTrack ? "Start Mr. White vote" : `Play next song (${state.mrWhite.listenIndex + 2} of ${state.potOrder.length})`}
          </button>
          ${!isLastTrack ? `<button type="button" class="text-btn btn-block" id="btn-mrwhite-skip-to-vote" style="margin-top: 8px;">Skip ahead to vote</button>` : ""}
        </aside>
      </section>
      </div>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("btn-mrwhite-next-track").addEventListener("click", () => {
      stopPreviewAudio();
      const more = advanceMrWhiteListen(state);
      playPaperDraw();
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: !more });
      if (more) autoPlayAndTrackSlip(getCurrentSlip(state));
    });
    document.getElementById("btn-mrwhite-skip-to-vote")?.addEventListener("click", () => {
      stopPreviewAudio();
      startMrWhiteVoting(state);
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: true });
    });
    return;
  }

  // 4) Elimination Vote (Classic 3-Group & Secret Theme)
  if (state.roundSubPhase === "mrwhite_vote") {
    const aliveIds = isClassic ? mrw.aliveIds || [] : state.players.map((p) => p.id);
    const aliveSet = new Set(aliveIds);
    const alivePlayers = state.players.filter((p) => aliveSet.has(p.id));
    const eligibleTargets = isClassic ? getMrWhiteEligibleTargets(state) : state.players.map((p) => p.id);
    const isRevote = isClassic && (mrw.tieCandidates?.length || 0) > 0;
    const tiedNames = isRevote
      ? mrw.tieCandidates.map((id) => getPlayerById(state, id)?.name).filter(Boolean).join(" & ")
      : "";
    const votedCount = Object.keys(state.currentVotes).filter((vid) => aliveSet.has(vid)).length;
    const mrwRoundKey = getActiveVotingRoundKey();

    const triggerMrWhiteReveal = () => {
      clearAutoRevealCountdown();
      if (isClassic) {
        const res = tallyMrWhiteEliminationVote(state);
        if (!res.ok) {
          showToast(res.error || "Cast at least one vote first.", "error");
          return;
        }
        playRevealChord();
        persistAndRender({ clearVotes: true });
      } else {
        revealMrWhiteVote(state);
        playRevealChord();
        persistAndRender();
      }
    };

    const countdown = syncAutoRevealCountdown({
      roundKey: mrwRoundKey,
      votedCount,
      totalCount: alivePlayers.length,
      onTrigger: triggerMrWhiteReveal,
    });

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · ${isClassic ? `Match ${mrw.roundNumber} · Clue Round ${mrw.clueRound || 1}${isRevote ? " (Tie Revote)" : ""}` : `Round ${mrw.roundNumber} Vote`}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      ${renderBlitzBarHtml(state.timerSeconds, state.roundStartedAt)}

      <div id="round-vote-status-bar">
        ${renderVoteStatusBarHtml({
          voters: alivePlayers,
          revealLabel: isClassic ? "Tally votes" : "Unmask",
          canReveal: votedCount > 0,
          countdown,
        })}
      </div>

      <section class="surface-panel" style="max-width: 680px; margin: 0 auto;">
        ${
          isRevote
            ? `<div class="mrwhite-role-card is-tie">
                <h3>Tie-breaker revote</h3>
                <p class="small-note" style="color: var(--text);">Alive players vote ONLY between the tied players: <strong>${esc(tiedNames)}</strong>.</p>
              </div>`
            : ""
        }

        <div class="voting-header">
          <div>
            <h2>${isClassic ? (isRevote ? "Break the tie — who gets eliminated?" : "Vote someone out") : "Who is Mr. White?"}</h2>
            <p class="small-note">${votedCount} of ${aliveIds.length} ${isClassic ? "alive " : ""}votes locked in</p>
          </div>
          ${renderLiveGuessesToggleHtml()}
        </div>

        ${renderVotingAreaHtml(null, {
          forceWhoOnly: true,
          eligibleVoterIds: aliveIds,
          eligibleTargetIds: eligibleTargets,
          excludeSelf: isClassic,
          hideDoubleDown: isClassic,
        })}

        <div style="margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px;">
          <button type="button" class="btn-primary btn-block" id="btn-mrwhite-reveal" ${votedCount === 0 ? "disabled" : ""}>
            ${isClassic ? "Tally votes & eliminate" : "Unmask the accused player"}
          </button>
          ${
            isRevote
              ? `<button type="button" class="text-btn btn-block" id="btn-mrw-skip-revote">Skip elimination → Next clue round</button>`
              : ""
          }
        </div>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    wireVoteStatusBar({ roundKey: mrwRoundKey, onReveal: triggerMrWhiteReveal, onRerender: render });
    wireVotingListeners();
    document.getElementById("btn-mrwhite-reveal").addEventListener("click", triggerMrWhiteReveal);
    document.getElementById("btn-mrw-skip-revote")?.addEventListener("click", () => {
      clearAutoRevealCountdown();
      skipMrWhiteTieElimination(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true });
    });
    return;
  }

  // 4b) Tie Screen (Classic 3-Group when tieRule === "revote")
  if (state.roundSubPhase === "mrwhite_tie") {
    const tiedPlayers = (mrw.tieCandidates || []).map((id) => getPlayerById(state, id)).filter(Boolean);
    const tiedNames = tiedPlayers.map((p) => p.name).join(" & ");
    const clueRound = mrw.clueRound || 1;

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · Match ${mrw.roundNumber} · Clue Round ${clueRound} Tie${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="surface-panel" style="max-width: 660px; margin: 0 auto;">
        <div class="mrwhite-role-card is-tie">
          <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">It's a tie!</h1>
          <p class="small-note" style="color: var(--text);">
            <strong>${esc(tiedNames)}</strong> tied for the most votes. Run a quick revote between only them, or skip elimination and move to Clue Round ${clueRound + 1}.
          </p>
        </div>

        ${renderMrWhiteVoteTallyHtml(mrw.lastVoteTally, state.players)}

        <div style="margin-top: 22px; display: flex; flex-direction: column; gap: 10px;">
          <button type="button" class="btn-primary btn-block" id="btn-mrw-start-revote">
            Start tie-breaker revote (${esc(tiedNames)})
          </button>
          <button type="button" class="btn-secondary btn-block" id="btn-mrw-skip-tie">
            No elimination → Start Clue Round ${clueRound + 1}
          </button>
        </div>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("btn-mrw-start-revote").addEventListener("click", () => {
      startMrWhiteTieRevote(state);
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: true });
    });
    document.getElementById("btn-mrw-skip-tie").addEventListener("click", () => {
      skipMrWhiteTieElimination(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true });
    });
    return;
  }

  // 4c) Mid-Game Elimination Reveal + Role Reveal + Optional Mr. White Last-Chance Guess
  if (state.roundSubPhase === "mrwhite_eliminated") {
    const clueRound = mrw.clueRound || 1;
    const stats = getMrWhiteAliveStats(state);
    const victim = mrw.lastEliminatedId ? getPlayerById(state, mrw.lastEliminatedId) : null;
    const victimRole = mrw.lastEliminatedRole || "civilian";
    const pendingGuessPlayer = mrw.pendingMrWhiteGuessId ? getPlayerById(state, mrw.pendingMrWhiteGuessId) : null;
    const roleCardClass =
      victimRole === "mr_white" ? "is-impostor" : victimRole === "undercover" ? "is-undercover" : "";
    const threatsParts = [];
    if (stats.aliveUndercovers > 0) threatsParts.push(`${stats.aliveUndercovers} Undercover${stats.aliveUndercovers === 1 ? "" : "s"}`);
    if (stats.aliveMrWhites > 0) threatsParts.push(`${stats.aliveMrWhites} Mr. White`);

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · Match ${mrw.roundNumber} · End of Clue Round ${clueRound}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel">
          ${
            mrw.lastEliminatedSkipped
              ? `<div class="mrwhite-role-card is-tie">
                  <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">Vote tied — nobody was eliminated!</h1>
                  <p class="small-note" style="color: var(--text);">Everyone stays in the game. Head into Clue Round ${clueRound + 1} for more clues!</p>
                </div>`
              : `<div class="mrwhite-role-card ${roleCardClass}">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 8px;">
                    <span class="small-note" style="color: var(--text); font-weight: 600;">Eliminated in Round ${clueRound}</span>
                    ${renderRoleBadgeHtml(victimRole)}
                  </div>
                  <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">
                    ${esc(victim?.name || "Player")} was ${esc(getMrWhiteRoleLabel(victimRole))}!
                  </h1>
                  <p class="small-note" style="color: var(--text);">
                    ${
                      pendingGuessPlayer
                        ? `Last-chance rule: ${esc(pendingGuessPlayer.name)} gets ONE shot to guess the Civilians' secret song and steal the victory! (The song stays hidden on this screen until resolved.)`
                        : `${esc(victim?.name || "This player")} is now out and can no longer give clues or vote. Secret songs stay hidden until the match ends.`
                    }
                  </p>
                </div>`
          }

          ${
            pendingGuessPlayer
              ? `<div class="section-block">
                  <h3>${esc(pendingGuessPlayer.name)}'s last-chance song guess</h3>
                  <p class="small-note">
                    ${
                      state.mode === "room"
                        ? `${esc(pendingGuessPlayer.name)} can type their guess right on their phone — or type/judge it here.`
                        : `Type ${esc(pendingGuessPlayer.name)}'s guess below to check automatically without spoiling the song, or judge out loud.`
                    }
                  </p>

                  <form class="input-row" id="mrw-host-guess-form" style="margin-top: 12px;">
                    <input type="text" id="mrw-host-guess-input" class="text-input" placeholder="Guess the Civilians' song title..." value="${esc(mrw.mrWhiteGuessText || "")}" maxlength="120" autocomplete="off" />
                    <button type="submit" class="btn-secondary">Check guess</button>
                  </form>

                  ${
                    mrw.mrWhiteGuessText && mrw.mrWhiteGuessAutoMatch === false
                      ? `<div class="notice-banner" style="margin-top: 12px;">
                          Submitted guess: <strong>"${esc(mrw.mrWhiteGuessText)}"</strong> — did not auto-match the Civilians' song. Confirm wrong guess below, or override if it was close enough!
                        </div>`
                      : ""
                  }

                  <div style="display: flex; gap: 10px; flex-wrap: wrap; margin-top: 14px;">
                    <button type="button" class="btn-primary" id="btn-mrw-lc-wrong">Wrong guess — ${esc(pendingGuessPlayer.name)} is out</button>
                    <button type="button" class="btn-secondary" id="btn-mrw-lc-right">Correct! ${esc(pendingGuessPlayer.name)} steals the win</button>
                  </div>
                </div>`
              : ""
          }

          ${renderMrWhiteVoteTallyHtml(mrw.lastVoteTally, state.players)}
        </div>

        <aside class="surface-panel">
          <h2>Match status</h2>
          <div class="mrw-status-strip" style="margin-top: 10px;">
            <span class="mrw-status-pill">${stats.totalAlive} alive</span>
            <span class="mrw-status-pill">Still hidden: ${esc(threatsParts.join(" & ") || "None")}</span>
          </div>

          ${renderMrWhiteEliminatedListHtml(mrw.eliminated, state.players)}

          ${
            !pendingGuessPlayer
              ? `<div style="margin-top: 22px;">
                  <button type="button" class="btn-primary btn-block" id="btn-mrw-next-clue-round">
                    Start Clue Round ${clueRound + 1}
                  </button>
                </div>`
              : `<p class="small-note" style="margin-top: 14px;">Resolve ${esc(pendingGuessPlayer.name)}'s last-chance guess to continue.</p>`
          }
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("mrw-host-guess-form")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const val = document.getElementById("mrw-host-guess-input").value.trim();
      if (!val) return;
      const res = submitMrWhiteLastChanceGuess(state, val);
      if (res.matched) {
        playRevealChord();
        showToast(`${pendingGuessPlayer?.name || "Mr. White"} guessed the Civilians' song!`, "success");
      } else {
        playVoteLock();
      }
      persistAndRender();
    });
    document.getElementById("btn-mrw-lc-wrong")?.addEventListener("click", () => {
      resolveMrWhiteLastChanceGuess(state, false);
      playRevealChord();
      persistAndRender();
    });
    document.getElementById("btn-mrw-lc-right")?.addEventListener("click", () => {
      resolveMrWhiteLastChanceGuess(state, true);
      playRevealChord();
      persistAndRender();
    });
    document.getElementById("btn-mrw-next-clue-round")?.addEventListener("click", () => {
      advanceMrWhiteClueRound(state);
      playPaperDraw();
      persistAndRender({ clearVotes: true });
    });
    return;
  }

  // 5) Match Over / Full Reveal Screen!
  const board = getSortedLeaderboard(state);

  if (isClassic) {
    const civSong = mrw.civilianSong;
    const ucSong = mrw.undercoverSong || mrw.impostorSong;
    const winnerTeam = mrw.winnerTeam || "civilians";
    const winnerTitles = {
      civilians: "Civilians win!",
      undercovers: "Undercovers win!",
      mr_white: "Mr. White wins!",
      infiltrators: "Undercovers & Mr. White win!",
    };
    const bannerClass =
      winnerTeam === "civilians" ? "" : winnerTeam === "undercovers" ? "is-undercover" : "is-impostor";
    const latest = state.roundHistory[state.roundHistory.length - 1];
    const eliminatedById = new Map((mrw.eliminated || []).map((e) => [e.playerId, e]));

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Music Mr. White · Match ${mrw.roundNumber} Complete${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel">
          <div class="mrwhite-role-card ${bannerClass}">
            <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">${esc(winnerTitles[winnerTeam] || "Match over!")}</h1>
            <p class="small-note" style="color: var(--text);">${esc(mrw.winnerReason || "")}</p>
          </div>

          <div class="mrw-songs-pair-grid">
            ${
              civSong
                ? `<div class="mrw-song-reveal-card">
                    ${renderRoleBadgeHtml("civilian")}
                    <div>
                      <strong>${esc(civSong.title)}</strong>
                      <div class="small-note">${esc(civSong.artist)}</div>
                    </div>
                    <button type="button" class="btn-secondary" id="btn-play-civ-song" style="min-height: 36px; margin-top: auto;">Play Civilians' song</button>
                  </div>`
                : ""
            }
            ${
              ucSong
                ? `<div class="mrw-song-reveal-card">
                    ${renderRoleBadgeHtml("undercover")}
                    <div>
                      <strong>${esc(ucSong.title)}</strong>
                      <div class="small-note">${esc(ucSong.artist)}</div>
                    </div>
                    <button type="button" class="btn-secondary" id="btn-play-imp-song" style="min-height: 36px; margin-top: auto;">Play Undercovers' song</button>
                  </div>`
                : ""
            }
          </div>

          <div class="section-block">
            <h2>Full role reveal</h2>
            <ul class="reveal-list">
              ${state.players
                .map((p) => {
                  const role = mrw.roles?.[p.id] || "civilian";
                  const elim = eliminatedById.get(p.id);
                  const delta = latest?.pointDeltas?.[p.id] || 0;
                  return `
                    <li class="reveal-row ${delta > 0 ? "is-correct" : ""}">
                      <div class="player-identity">
                        <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                        <div>
                          <div class="player-name">${esc(p.name)}</div>
                          <div class="small-note">${elim ? `Eliminated Round ${elim.clueRound}` : "Survived"}</div>
                        </div>
                      </div>
                      <div style="display: flex; align-items: center; gap: 10px;">
                        ${renderRoleBadgeHtml(role)}
                        ${delta > 0 ? `<span class="reveal-points">+${delta} pts</span>` : `<span class="reveal-miss">0 pts</span>`}
                      </div>
                    </li>`;
                })
                .join("")}
            </ul>
          </div>
        </div>

        <aside class="surface-panel">
          <h2>Club standings</h2>
          <ul class="leaderboard-list">
            ${board
              .map(
                (p, i) => `
                <li class="leaderboard-row">
                  <div class="player-identity">
                    <span class="leaderboard-rank">${i + 1}</span>
                    <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                    <span class="player-name">${esc(p.name)}</span>
                  </div>
                  <span class="leaderboard-score">${p.score}</span>
                </li>`
              )
              .join("")}
          </ul>

          <div style="margin-top: 22px; display: flex; flex-direction: column; gap: 10px;">
            <button type="button" class="btn-primary btn-block" id="btn-mrwhite-next-round">Play another Mr. White match</button>
            <button type="button" class="btn-secondary btn-block" id="btn-mrwhite-finish">Finish &amp; see podium</button>
          </div>
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("btn-play-civ-song")?.addEventListener("click", () => autoPlayAndTrackSlip(civSong));
    document.getElementById("btn-play-imp-song")?.addEventListener("click", () => autoPlayAndTrackSlip(ucSong));
    document.getElementById("btn-mrwhite-next-round")?.addEventListener("click", () => {
      stopPreviewAudio();
      startNextMrWhiteRound(state);
      persistAndRender({ clearVotes: true, clearSubmissions: true });
    });
    document.getElementById("btn-mrwhite-finish")?.addEventListener("click", () => {
      stopPreviewAudio();
      state.phase = "finished";
      persistAndRender();
    });
    return;
  }

  // Legacy Secret Theme (theme_bring) Reveal Screen
  const accused = getPlayerById(state, state.mrWhite.accusedId);
  const mrWhitePlayer = getPlayerById(state, state.mrWhite.mrWhiteId);
  const caught = state.mrWhite.caughtMrWhite;
  const resolved = state.mrWhite.themeGuessResolved;

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <div class="mrwhite-role-card ${caught ? "" : "is-impostor"}">
          <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">
            ${
              caught
                ? `You caught Mr. White: ${esc(mrWhitePlayer?.name || "Unknown")}!`
                : `${esc(accused?.name || "No one")} was innocent! ${esc(mrWhitePlayer?.name || "")} was Mr. White!`
            }
          </h1>
          <p class="small-note" style="color: var(--text);">
            ${
              caught && !resolved
                ? `Last-chance rule: ask ${esc(mrWhitePlayer?.name)} to guess the club's secret theme out loud before revealing it!`
                : `Secret music theme: <strong>${esc(state.mrWhite.theme)}</strong>`
            }
          </p>
        </div>

        ${
          caught && !resolved
            ? `<div style="display: flex; gap: 10px; flex-wrap: wrap;">
                <button type="button" class="btn-primary" id="btn-mrwhite-missed">Mr. White missed it (+2 to club)</button>
                <button type="button" class="btn-secondary" id="btn-mrwhite-guessed">Mr. White guessed it! (+3 to Mr. White)</button>
              </div>`
            : `<div class="notice-banner ${!caught || state.mrWhite.mrWhiteGuessedTheme ? "" : "is-success"}">
                ${
                  !caught
                    ? `${esc(mrWhitePlayer?.name)} survived and earns +3 points!`
                    : state.mrWhite.mrWhiteGuessedTheme
                      ? `${esc(mrWhitePlayer?.name)} nailed the last-chance guess and steals +3 points!`
                      : `The club wins! Everyone who caught ${esc(mrWhitePlayer?.name)} earns +2 points.`
                }
              </div>`
        }
      </div>

      <aside class="surface-panel">
        <h2>Club standings</h2>
        <ul class="leaderboard-list">
          ${board
            .map(
              (p, i) => `
              <li class="leaderboard-row">
                <div class="player-identity">
                  <span class="leaderboard-rank">${i + 1}</span>
                  <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                  <span class="player-name">${esc(p.name)}</span>
                </div>
                <span class="leaderboard-score">${p.score}</span>
              </li>`
            )
            .join("")}
        </ul>

        ${
          resolved
            ? `<div style="margin-top: 22px; display: flex; flex-direction: column; gap: 10px;">
                <button type="button" class="btn-primary btn-block" id="btn-mrwhite-next-round">Play another Mr. White round</button>
                <button type="button" class="btn-secondary btn-block" id="btn-mrwhite-finish">Finish &amp; see podium</button>
              </div>`
            : ""
        }
      </aside>
    </section>
  `;

  document.getElementById("btn-mrwhite-missed")?.addEventListener("click", () => {
    finalizeMrWhiteScoring(state, false);
    playRevealChord();
    persistAndRender();
  });
  document.getElementById("btn-mrwhite-guessed")?.addEventListener("click", () => {
    finalizeMrWhiteScoring(state, true);
    playRevealChord();
    persistAndRender();
  });
  document.getElementById("btn-mrwhite-next-round")?.addEventListener("click", () => {
    stopPreviewAudio();
    startNextMrWhiteRound(state);
    persistAndRender({ clearVotes: true, clearSubmissions: true });
  });
  document.getElementById("btn-mrwhite-finish")?.addEventListener("click", () => {
    stopPreviewAudio();
    state.phase = "finished";
    persistAndRender();
  });
}

/* ==========================================================================
   Guilty Pot & Hitster Playing / Reveal Screens
   ========================================================================== */

function renderLiveGuessesToggleHtml() {
  return `
    <label class="live-guesses-toggle" title="Toggle whether individual player guesses are shown on the host screen while voting">
      <span>Show guesses</span>
      <input type="checkbox" class="switch-input switch-input-sm" id="toggle-live-guesses" ${state.showLiveGuesses ? "checked" : ""} />
    </label>
  `;
}

function renderRoundSpotifyToolbarHtml(slip, isInPlaylist) {
  if (!runtime.spotifyConnected) return "";
  const activeDevice = runtime.spotifyDevices.find((d) => d.id === runtime.selectedDeviceId);
  const slipKey = slip.id || slip.title || "";
  const isThisSlip = runtime.spotifyPlaybackSlipId === slipKey;
  const playState = isThisSlip ? runtime.spotifyPlaybackState : "idle";

  let statusHtml = "";
  if (playState === "starting") {
    statusHtml = `<div class="spotify-status-line is-starting">Starting full track on Spotify...</div>`;
  } else if (playState === "playing" && runtime.spotifyPlaying) {
    statusHtml = `<div class="spotify-status-line is-playing">Playing full track via Spotify Connect${activeDevice ? ` (${esc(activeDevice.name)})` : ""}</div>`;
  } else if (playState === "fallback" && runtime.spotifyPlaybackError) {
    statusHtml = `<div class="notice-banner" style="margin-top: 10px; margin-bottom: 0;">${esc(runtime.spotifyPlaybackError)}</div>`;
  }

  return `
    <div class="playback-toolbar">
      <button type="button" class="btn-primary" id="btn-spotify-play">${runtime.spotifyPlaying ? "Restart on Spotify" : "Play on Spotify"}</button>
      <button type="button" class="btn-secondary" id="btn-spotify-pause">Pause</button>
      ${
        runtime.spotifyDevices.length > 0
          ? `<select class="select-input" id="stage-device-select" style="width: auto; flex: 1; min-width: 170px;">
              ${runtime.spotifyDevices.map((d) => `<option value="${esc(d.id)}" ${d.id === runtime.selectedDeviceId ? "selected" : ""}>${esc(d.name)}</option>`).join("")}
            </select>`
          : `<button type="button" class="text-btn" id="btn-stage-refresh-devices">Find Spotify speaker</button>`
      }
    </div>
    ${statusHtml}
  `;
}

function getRoundMediaState(slip, isYouTube, blind, spotifyEmbedUrl) {
  const slipKey = slip.id || slip.title || "";
  const isThisSlip = runtime.spotifyPlaybackSlipId === slipKey;
  const spotifyActiveOrStarting =
    runtime.spotifyConnected &&
    isThisSlip &&
    (runtime.spotifyPlaybackState === "starting" || runtime.spotifyPlaybackState === "playing");

  const showPreviewAudio = Boolean(!isYouTube && slip.previewUrl && !spotifyActiveOrStarting);
  // Only show Spotify's 30s web embed when Spotify Connect isn't actively playing the full song
  const showSpotifyEmbed = Boolean(!isYouTube && spotifyEmbedUrl && !blind && !spotifyActiveOrStarting);

  const sig = isYouTube
    ? `yt:${slip.youtubeId}:${blind ? 1 : 0}`
    : `sp:${showPreviewAudio ? slip.previewUrl : ""}|emb:${showSpotifyEmbed ? spotifyEmbedUrl : ""}`;

  let html = "";
  if (isYouTube) {
    const youtubeEmbedUrl = buildYouTubeEmbedUrl(slip.youtubeId, { autoplay: true });
    html = `
      <div class="youtube-embed-wrap">
        <iframe class="youtube-embed-frame" src="${esc(youtubeEmbedUrl)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen title="YouTube player"></iframe>
        ${
          blind
            ? `<div class="youtube-blind-mask">
                <h3>Blind audio playing from YouTube</h3>
                <p class="small-note" style="margin: 0 auto;">Video and song title stay hidden until reveal.</p>
              </div>`
            : ""
        }
      </div>
    `;
  } else {
    if (showPreviewAudio) {
      html += `
        <div>
          <p class="small-note" style="margin-bottom: 6px;">${runtime.spotifyConnected ? "30s browser preview fallback" : "Now playing preview (auto-started)"}</p>
          <audio id="stage-preview-audio" class="preview-audio" controls autoplay src="${esc(slip.previewUrl)}"></audio>
        </div>
      `;
    }
    if (showSpotifyEmbed) {
      html += `<iframe class="spotify-embed-frame" src="${esc(spotifyEmbedUrl)}" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy" title="Spotify player"></iframe>`;
    }
  }
  return { sig, html };
}

function renderRoundVotingPanelHtml(slip, isHitster, voteTitle, votedCount) {
  return `
    <div class="voting-header">
      <div>
        <h2>${esc(voteTitle)}</h2>
        <p class="small-note">${votedCount} of ${state.players.length} answers locked in</p>
      </div>
      ${renderLiveGuessesToggleHtml()}
    </div>

    ${renderVotingAreaHtml(slip)}

    <div style="margin-top: 22px; padding-top: 18px; border-top: 1px solid var(--border);">
      <button type="button" class="btn-primary btn-block" id="btn-reveal-owner" ${votedCount === 0 ? "disabled" : ""}>
        ${isHitster ? "Reveal track & year" : "Reveal who chose this song"}
      </button>
    </div>
  `;
}

function wireRoundSpotifyToolbar(slip) {
  document.getElementById("stage-device-select")?.addEventListener("change", (e) => {
    runtime.selectedDeviceId = e.target.value;
  });
  document.getElementById("btn-stage-refresh-devices")?.addEventListener("click", async () => {
    await refreshSpotifyDevices();
    render();
  });
  document.getElementById("btn-spotify-play")?.addEventListener("click", async () => {
    const slipKey = slip.id || slip.title || "";
    runtime.spotifyPlaybackSlipId = slipKey;
    runtime.spotifyPlaybackState = "starting";
    runtime.spotifyPlaybackError = "";
    render();
    try {
      const resolved = await resolveSlipSpotifyTrack(slip);
      if (!resolved?.spotifyUri) {
        runtime.spotifyPlaybackState = "fallback";
        runtime.spotifyPlaybackError = "Could not find a Spotify track URI for this song.";
        showToast(runtime.spotifyPlaybackError, "error");
        render();
        return;
      }
      slip.spotifyUri = resolved.spotifyUri;
      if (resolved.spotifyId) slip.spotifyId = resolved.spotifyId;
      await refreshSpotifyDevices();
      const playRes = await playOnSpotifyDevice(resolved.spotifyUri, runtime.selectedDeviceId);
      if (playRes?.deviceId) runtime.selectedDeviceId = playRes.deviceId;
      stopPreviewAudio();
      runtime.spotifyPlaying = true;
      runtime.spotifyPlaybackState = "playing";
      runtime.spotifyPlaybackError = "";
      render();
    } catch (err) {
      runtime.spotifyPlaying = false;
      runtime.spotifyPlaybackState = "fallback";
      runtime.spotifyPlaybackError = err?.message || "Open Spotify on a device first.";
      showToast(runtime.spotifyPlaybackError, "error");
      render();
    }
  });
  document.getElementById("btn-spotify-pause")?.addEventListener("click", async () => {
    stopPreviewAudio();
    try {
      await pauseOnSpotifyDevice(runtime.selectedDeviceId);
      runtime.spotifyPlaying = false;
      render();
    } catch {}
  });
  document.getElementById("btn-instant-add-playlist")?.addEventListener("click", () => addSlipImmediatelyToPlaylist(slip));
}

function scheduleSpotlightToStandings(slipKey, delayMs = 4800) {
  if (runtime.revealAutoTimer) {
    window.clearTimeout(runtime.revealAutoTimer);
    runtime.revealAutoTimer = null;
  }
  runtime.revealAutoTimer = window.setTimeout(() => {
    runtime.revealAutoTimer = null;
    if (
      runtime.revealAutoPaused ||
      state.phase !== "round" ||
      state.roundSubPhase !== "reveal" ||
      runtime.revealRoundKey !== slipKey ||
      runtime.revealStage !== "spotlight"
    ) {
      return;
    }
    runtime.revealStage = "standings";
    persistAndRender();
  }, delayMs);
}

function startRoundRevealSequence(slip) {
  clearRevealTimers();
  const slipKey = slip?.id || String(state.roundIndex);
  runtime.revealRoundKey = slipKey;
  runtime.revealStage = "suspense";
  runtime.revealAutoPaused = false;
  playRevealSuspense();
  persistAndRender();

  runtime.revealSuspenseTimer = window.setTimeout(() => {
    runtime.revealSuspenseTimer = null;
    if (state.phase !== "round" || state.roundSubPhase !== "reveal" || runtime.revealRoundKey !== slipKey) return;
    runtime.revealStage = "spotlight";
    playRevealChord();
    persistAndRender();
    scheduleSpotlightToStandings(slipKey, 4800);
  }, 850);
}

function wireRoundVotingPanel(slip, onReveal) {
  wireVotingListeners();
  document.getElementById("btn-reveal-owner")?.addEventListener("click", () => {
    if (typeof onReveal === "function") {
      onReveal();
      return;
    }
    clearAutoRevealCountdown();
    revealCurrentRound(state);
    startRoundRevealSequence(slip);
  });
}

function renderRoundPlaying(slip, pinBadgeText) {
  const isHitster = state.gameVariant === "hitster";
  const blind = state.hideTitleUntilReveal || (isHitster && state.hitsterSource !== "players");
  const isYouTube = Boolean(slip.youtubeId);
  const spotifyOpenUrl = buildSpotifyOpenUrl(slip);
  const spotifyAppLink = buildSpotifyAppDeepLink(slip);
  const spotifyEmbedUrl = buildSpotifyEmbedUrl(slip);
  const youtubeWatchUrl = isYouTube ? buildYouTubeWatchUrl(slip.youtubeId) : buildYouTubeSearchUrl(slip);
  const qrTargetUrl = isYouTube ? youtubeWatchUrl : spotifyOpenUrl;
  const votedCount = state.players.filter((p) => Boolean(state.currentVotes[p.id])).length;
  const isInPlaylist = (state.addedToPlaylistSlipIds || []).includes(slip.id);
  const voteRoundKey = getActiveVotingRoundKey();

  const triggerReveal = () => {
    clearAutoRevealCountdown();
    revealCurrentRound(state);
    startRoundRevealSequence(slip);
  };

  const countdown = syncAutoRevealCountdown({
    roundKey: voteRoundKey,
    votedCount,
    totalCount: state.players.length,
    onTrigger: triggerReveal,
  });

  const voteTitle = isHitster
    ? state.hitsterStyle === "timeline"
      ? "Place this song on your timeline"
      : "Guess the release year"
    : "Who put this song in the pot?";

  const voteBarHtml = renderVoteStatusBarHtml({
    voters: state.players,
    revealLabel: isHitster ? "Reveal year" : "Reveal",
    canReveal: votedCount > 0,
    countdown,
  });

  const mediaState = getRoundMediaState(slip, isYouTube, blind, spotifyEmbedUrl);
  const stageKey = `${slip.id || state.roundIndex}_${blind ? 1 : 0}`;
  const existingStage = dom.main.querySelector("[data-playing-stage]");

  // Surgical in-place update when staying on the same playing track:
  // NEVER destroys/restarts <audio>, YouTube iframe, or Spotify embed when players vote or join!
  if (existingStage && existingStage.dataset.playingStage === stageKey) {
    const statusBar = document.getElementById("round-vote-status-bar");
    if (statusBar) {
      statusBar.innerHTML = voteBarHtml;
      wireVoteStatusBar({ roundKey: voteRoundKey, onReveal: triggerReveal, onRerender: () => renderRoundPlaying(slip, pinBadgeText) });
    }

    const votingPanel = document.getElementById("round-voting-panel");
    if (votingPanel) {
      votingPanel.innerHTML = renderRoundVotingPanelHtml(slip, isHitster, voteTitle, votedCount);
      wireRoundVotingPanel(slip, triggerReveal);
    }

    const toolbarWrap = document.getElementById("round-spotify-toolbar");
    if (toolbarWrap) {
      toolbarWrap.innerHTML = renderRoundSpotifyToolbarHtml(slip, isInPlaylist);
      wireRoundSpotifyToolbar(slip);
    }

    const slipPlaylistSlot = document.getElementById("round-slip-playlist-slot");
    if (slipPlaylistSlot) {
      slipPlaylistSlot.innerHTML = runtime.spotifyConnected
        ? state.autoAddToPlaylist || isInPlaylist
          ? `<span class="slip-playlist-status">${runtime.addingSlipToPlaylist ? "Saving..." : isInPlaylist ? "Saved ✓" : "Auto-add"}</span>`
          : `<button type="button" class="slip-playlist-btn" id="btn-instant-add-playlist" ${runtime.addingSlipToPlaylist ? "disabled" : ""}>${runtime.addingSlipToPlaylist ? "Adding..." : "+ Playlist"}</button>`
        : "";
      document.getElementById("btn-instant-add-playlist")?.addEventListener("click", () => addSlipImmediatelyToPlaylist(slip));
    }

    const mediaWrap = document.getElementById("round-media-container");
    if (mediaWrap && mediaWrap.dataset.mediaSig !== mediaState.sig) {
      mediaWrap.dataset.mediaSig = mediaState.sig;
      mediaWrap.innerHTML = mediaState.html;
      const stageAudio = document.getElementById("stage-preview-audio");
      if (stageAudio) runtime.previewAudioEl = stageAudio;
    }

    const hostLb = document.getElementById("host-live-leaderboard");
    if (hostLb) {
      hostLb.outerHTML = renderHostLiveLeaderboardHtml();
      wireHostLiveLeaderboard();
    }
    return;
  }

  const qrSvg = renderQRSvg(qrTargetUrl, { ariaLabel: `Open ${slip.title} on ${isYouTube ? "YouTube" : "Spotify"}` });

  dom.main.innerHTML = `
    <div data-playing-stage="${esc(stageKey)}">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">${isHitster ? `Hitster · ${esc(getHitsterDeckLabel(state))}` : "Guilty Pot"} · Round ${state.roundIndex + 1} of ${state.potOrder.length}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      ${renderBlitzBarHtml(state.timerSeconds, state.roundStartedAt)}

      <div id="round-vote-status-bar">${voteBarHtml}</div>

      <section class="workspace-grid">
        <div class="surface-panel playback-deck">
          <article class="paper-slip">
            <div class="paper-slip-top">
              ${!blind && slip.artwork ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder is-spinning" aria-hidden="true"></div>`}
              <div class="slip-meta">
                <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(blind ? "Mystery track" : slip.title)}</h1>
                <div class="slip-artist">${esc(blind ? "Listen closely — title & year reveal after votes" : slip.artist)}</div>
              </div>
              <span id="round-slip-playlist-slot">${
                runtime.spotifyConnected
                  ? state.autoAddToPlaylist || isInPlaylist
                    ? `<span class="slip-playlist-status">${runtime.addingSlipToPlaylist ? "Saving..." : isInPlaylist ? "Saved ✓" : "Auto-add"}</span>`
                    : `<button type="button" class="slip-playlist-btn" id="btn-instant-add-playlist" ${runtime.addingSlipToPlaylist ? "disabled" : ""}>${runtime.addingSlipToPlaylist ? "Adding..." : "+ Playlist"}</button>`
                  : ""
              }</span>
            </div>
          </article>

          <div id="round-spotify-toolbar">${renderRoundSpotifyToolbarHtml(slip, isInPlaylist)}</div>

          <div id="round-media-container" data-media-sig="${esc(mediaState.sig)}" style="display: flex; flex-direction: column; gap: 14px;">
            ${mediaState.html}
          </div>

          <div class="hitster-qr-box">
            <div class="qr-frame">${qrSvg}</div>
            <div style="flex: 1; min-width: 0;">
              <h3>${isYouTube ? "Scan or open on YouTube" : "Scan or open in Spotify"}</h3>
              <p class="small-note" style="margin-bottom: 12px;">${
                isYouTube
                  ? "Added via YouTube link. Scan with any phone or open directly in YouTube."
                  : "Scan with any phone camera just like Hitster, or launch Spotify or YouTube on this device."
              }</p>
              <div class="qr-actions">
                ${
                  isYouTube
                    ? `<a class="btn-secondary" href="${esc(youtubeWatchUrl)}" target="_blank" rel="noopener">Open on YouTube</a>
                       <a class="text-btn" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Find on Spotify</a>`
                    : `<a class="btn-secondary" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Open in Spotify</a>
                       <a class="text-btn" href="${esc(youtubeWatchUrl)}" target="_blank" rel="noopener">YouTube</a>
                       <a class="text-btn" href="${esc(spotifyAppLink)}">Desktop app</a>`
                }
              </div>
            </div>
          </div>
        </div>

        <div class="surface-panel" id="round-voting-panel">
          ${renderRoundVotingPanelHtml(slip, isHitster, voteTitle, votedCount)}
        </div>
      </section>

      ${renderHostLiveLeaderboardHtml()}
    </div>
  `;

  const stageAudio = document.getElementById("stage-preview-audio");
  if (stageAudio && runtime.previewPlayingSlipId === (slip.id || slip.title)) {
    runtime.previewAudioEl = stageAudio;
  }

  document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
  wireVoteStatusBar({ roundKey: voteRoundKey, onReveal: triggerReveal, onRerender: () => renderRoundPlaying(slip, pinBadgeText) });
  wireRoundSpotifyToolbar(slip);
  wireRoundVotingPanel(slip, triggerReveal);
  wireHostLiveLeaderboard();
}

function renderVotingAreaHtml(
  slip,
  {
    forceWhoOnly = false,
    eligibleVoterIds = null,
    eligibleTargetIds = null,
    excludeSelf = false,
    hideDoubleDown = false,
  } = {}
) {
  const isHitster = !forceWhoOnly && state.gameVariant === "hitster";
  const showWhoSelect = forceWhoOnly || !isHitsterOnlyRound(state);
  const showYearInput = isHitster && state.hitsterStyle === "year";
  const showTimelineSelect = isHitster && state.hitsterStyle === "timeline";
  const showBonusInputs = isHitster && state.hitsterBonusGuessEnabled && state.mode !== "room";
  const showDoubleDown = state.doubleDownEnabled && !hideDoubleDown;

  const voters = Array.isArray(eligibleVoterIds)
    ? state.players.filter((p) => eligibleVoterIds.includes(p.id))
    : state.players;
  const baseTargets = Array.isArray(eligibleTargetIds)
    ? state.players.filter((p) => eligibleTargetIds.includes(p.id))
    : state.players;

  // Hide individual guesses whenever showLiveGuesses is off (default OFF in Live Lobby!)
  const hideGuesses = !state.showLiveGuesses;

  if (hideGuesses) {
    return `
      <p class="small-note" style="margin-bottom: 12px;">Guesses stay hidden on the main screen until reveal. Toggle <strong>Show guesses</strong> above if you want to view or enter them manually.</p>
      <div class="voter-rows is-compact-grid">
        ${voters
          .map((voter) => {
            const locked = Boolean(state.currentVotes[voter.id]);
            return `
              <div class="voter-status-row ${locked ? "is-voted" : ""}">
                <div class="player-identity">
                  <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                  <span class="player-name">${esc(voter.name)}</span>
                </div>
                <span class="vote-status-pill ${locked ? "is-locked" : "is-waiting"}">
                  ${locked ? "✓ Locked in" : "Waiting..."}
                </span>
              </div>
            `;
          })
          .join("")}
      </div>
    `;
  }

  const intro =
    state.mode === "room"
      ? `<p class="small-note" style="margin-bottom: 12px;">Live guesses are visible. You can also enter or adjust a vote manually here.</p>`
      : "";

  return `
    ${intro}
    <div class="voter-rows">
      ${voters
        .map((voter) => {
          const meta = state.currentVoteMeta[voter.id] || {};
          const picked = meta.guessedPlayerId || (state.currentVotes[voter.id] !== "hitster_locked" ? state.currentVotes[voter.id] : "") || "";
          const locked = Boolean(state.currentVotes[voter.id]);
          const chipsLeft = state.doubleDownChips[voter.id] ?? 0;
          const tl = state.timelines[voter.id] || createStarterTimeline(state.hitsterAnchorYear || 2000);
          const slots = getTimelineSlots(tl);
          const targets = excludeSelf
            ? baseTargets.filter((t) => t.id !== voter.id)
            : baseTargets;
          const targetOptions = targets.length > 0 ? targets : baseTargets;

          return `
          <div class="voter-row-stack ${locked ? "is-voted" : ""}">
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;">
              <div class="player-identity">
                <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                <span class="player-name">${esc(voter.name)}</span>
              </div>
              ${
                showDoubleDown
                  ? `<button type="button" class="double-down-btn ${meta.doubleDown ? "is-armed" : ""}" data-table-dd="${esc(voter.id)}" ${chipsLeft <= 0 ? "disabled" : ""}>
                      ${meta.doubleDown ? "2x ARMED" : `2x (${chipsLeft})`}
                    </button>`
                  : ""
              }
            </div>

            <div class="voter-controls-inline">
              ${
                showWhoSelect
                  ? `<select class="select-input" data-table-voter="${esc(voter.id)}" aria-label="${esc(voter.name)}'s guess">
                      <option value="">${state.mode === "room" ? (picked ? "Voted on phone" : "Waiting for phone...") : "Choose player..."}</option>
                      ${targetOptions
                        .map((suspect) => `<option value="${esc(suspect.id)}" ${picked === suspect.id ? "selected" : ""}>${esc(suspect.name)}</option>`)
                        .join("")}
                    </select>`
                  : ""
              }

              ${
                showYearInput
                  ? `<input type="number" class="text-input" data-table-year="${esc(voter.id)}" min="${state.hitsterYearMin || 1950}" max="${state.hitsterYearMax || 2026}" placeholder="Release year" value="${meta.yearGuess ?? ""}" style="width: 120px; min-height: 38px;" aria-label="${esc(voter.name)}'s year guess" />`
                  : ""
              }

              ${
                showTimelineSelect
                  ? `<select class="select-input" data-table-slot="${esc(voter.id)}" aria-label="${esc(voter.name)}'s timeline slot">
                      <option value="">Place on timeline (${tl.length} ${tl.length === 1 ? "card" : "cards"})...</option>
                      ${slots
                        .map((slot) => `<option value="${slot.index}" ${meta.timelineSlot === slot.index ? "selected" : ""}>${esc(slot.label)}</option>`)
                        .join("")}
                    </select>`
                  : ""
              }
            </div>
            ${
              showBonusInputs
                ? `<div class="voter-bonus-row">
                    <input type="text" class="text-input" data-table-artist="${esc(voter.id)}" placeholder="Bonus: Artist (+1)" value="${esc(meta.artistGuess || "")}" autocomplete="off" />
                    <input type="text" class="text-input" data-table-title="${esc(voter.id)}" placeholder="Bonus: Song title (+1)" value="${esc(meta.titleGuess || "")}" autocomplete="off" />
                  </div>`
                : ""
            }
          </div>`;
        })
        .join("")}
    </div>
  `;
}

function wireVotingListeners() {
  document.getElementById("toggle-live-guesses")?.addEventListener("change", (e) => {
    state.showLiveGuesses = Boolean(e.target.checked);
    saveGameState(state);
    render();
  });

  dom.main.querySelectorAll("[data-table-voter]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const voterId = sel.dataset.tableVoter;
      if (e.target.value) {
        castVote(state, voterId, { guessedPlayerId: e.target.value });
        playVoteLock();
      } else {
        clearVote(state, voterId);
      }
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-table-dd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const voterId = btn.dataset.tableDd;
      const cur = state.currentVoteMeta[voterId] || {};
      castVote(state, voterId, { doubleDown: !cur.doubleDown });
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-table-year]").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const voterId = inp.dataset.tableYear;
      const val = e.target.value.trim();
      castVote(state, voterId, { yearGuess: val ? Number(val) : null });
      playVoteLock();
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-table-slot]").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      const voterId = sel.dataset.tableSlot;
      const val = e.target.value;
      castVote(state, voterId, { timelineSlot: val !== "" ? Number(val) : null });
      playVoteLock();
      persistAndRender();
    });
  });

  dom.main.querySelectorAll("[data-table-artist]").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const voterId = inp.dataset.tableArtist;
      castVote(state, voterId, { artistGuess: e.target.value.trim() });
      saveGameState(state);
    });
  });

  dom.main.querySelectorAll("[data-table-title]").forEach((inp) => {
    inp.addEventListener("change", (e) => {
      const voterId = inp.dataset.tableTitle;
      castVote(state, voterId, { titleGuess: e.target.value.trim() });
      saveGameState(state);
    });
  });
}

function renderRoundReveal(slip) {
  const latest = state.roundHistory[state.roundHistory.length - 1];
  const isHitster = state.gameVariant === "hitster";
  const owner = slip.playerId ? getPlayerById(state, slip.playerId) : null;
  const board = getSortedLeaderboard(state);
  const hasMoreRounds = state.roundIndex + 1 < state.potOrder.length;
  const isInPlaylist = (state.addedToPlaylistSlipIds || []).includes(slip.id);
  const slipKey = slip.id || String(state.roundIndex);

  if (runtime.revealRoundKey !== slipKey) {
    runtime.revealRoundKey = slipKey;
    runtime.revealStage = "standings";
  }

  const stage = runtime.revealStage || "standings";
  const nonOwnerCount = (latest?.voteBreakdown || []).filter((v) => !v.isOwner).length;
  const correctCount = latest?.correctGuessers || 0;

  // STAGE 1A: Brief Suspense Beat (0.85s) before popping the owner!
  if (stage === "suspense") {
    dom.main.innerHTML = `
      <section class="reveal-stage-wrap">
        <div class="reveal-stage-card is-suspense">
          <p class="reveal-eyebrow">Round ${state.roundIndex + 1} of ${state.potOrder.length}</p>
          <div class="reveal-song-chip">
            ${slip.artwork ? `<img class="reveal-song-thumb" src="${esc(slip.artwork)}" alt="" />` : `<span class="slip-vinyl-placeholder is-spinning" style="width: 48px; height: 48px;" aria-hidden="true"></span>`}
            <div style="min-width: 0; text-align: left;">
              <div class="reveal-song-title">${esc(slip.title)}</div>
              <div class="small-note">${esc(slip.artist)}</div>
            </div>
          </div>

          <div class="reveal-mystery-orb" aria-hidden="true">?</div>
          <h1 class="reveal-suspense-title">${isHitster ? "Checking the release year..." : "This song was put in the pot by..."}</h1>

          <div style="margin-top: 22px;">
            <button type="button" class="text-btn" id="btn-skip-suspense">Reveal now →</button>
          </div>
        </div>
      </section>
    `;

    document.getElementById("btn-skip-suspense")?.addEventListener("click", () => {
      clearRevealTimers();
      runtime.revealStage = "spotlight";
      runtime.revealAutoPaused = false;
      playRevealChord();
      persistAndRender();
      scheduleSpotlightToStandings(slipKey, 4800);
    });
    return;
  }

  // STAGE 1B: Big Spotlight Reveal of Whose Song It Was (smoothly transitions into Guesses & Standings!)
  if (stage === "spotlight") {
    const ownerColor = owner?.color || "#1ED760";
    let calloutText = "";
    if (isHitster) {
      calloutText =
        correctCount === 0
          ? "Tricky era! Nobody nailed it this round."
          : correctCount === state.players.length
            ? `Clean sweep! All ${correctCount} players nailed it!`
            : `${correctCount} of ${state.players.length} players got it right!`;
    } else if (latest?.sneakyAwarded) {
      calloutText = `Sneaky pick! Nobody guessed ${owner?.name || "them"} — +1 bonus point!`;
    } else if (correctCount === 0) {
      calloutText = `Total plot twist! Nobody guessed ${owner?.name || "the owner"}!`;
    } else if (nonOwnerCount > 0 && correctCount >= nonOwnerCount) {
      calloutText = `Busted! Everyone saw right through ${owner?.name || "them"} (${correctCount}/${nonOwnerCount})!`;
    } else {
      calloutText = `${correctCount} of ${nonOwnerCount} ${nonOwnerCount === 1 ? "player" : "players"} guessed ${owner?.name || "the owner"}!`;
    }

    dom.main.innerHTML = `
      <section class="reveal-stage-wrap">
        <div class="reveal-stage-card is-spotlight" style="--reveal-accent: ${esc(ownerColor)};">
          <div class="reveal-burst-dots" aria-hidden="true">
            <span></span><span></span><span></span><span></span><span></span><span></span>
          </div>

          <p class="reveal-eyebrow">${isHitster ? `Round ${state.roundIndex + 1} · Release Year` : `Round ${state.roundIndex + 1} · Put in the pot by`}</p>

          ${
            isHitster
              ? `<div class="reveal-year-hero">${esc(slip.releaseYear || "Unknown")}</div>
                 ${owner ? `<div class="reveal-owner-sub">Picked by <span class="player-avatar" style="background-color: ${esc(ownerColor)}; width: 24px; height: 24px; font-size: 0.72rem;">${esc(getInitials(owner.name))}</span> <strong>${esc(owner.name)}</strong></div>` : ""}`
              : `<div class="reveal-owner-avatar" style="background-color: ${esc(ownerColor)};">${esc(getInitials(owner?.name || "?"))}</div>
                 <h1 class="reveal-owner-hero">${esc(owner?.name || "Unknown")}</h1>`
          }

          <div class="reveal-song-chip is-revealed">
            ${slip.artwork ? `<img class="reveal-song-thumb" src="${esc(slip.artwork)}" alt="" />` : `<span class="slip-vinyl-placeholder" style="width: 48px; height: 48px;" aria-hidden="true"></span>`}
            <div style="min-width: 0; text-align: left;">
              <div class="reveal-song-title">${esc(slip.title)}</div>
              <div class="small-note">${esc(slip.artist)}${slip.releaseYear ? ` · ${slip.releaseYear}` : ""}</div>
            </div>
          </div>

          <div class="reveal-callout-pill ${latest?.sneakyAwarded || correctCount > 0 ? "is-highlight" : ""}">
            ${esc(calloutText)}
          </div>

          <div class="reveal-stage-actions">
            <button type="button" class="btn-primary" id="btn-to-standings">
              See guesses &amp; standings →
            </button>
            <button type="button" class="btn-secondary" id="btn-toggle-reveal-pause">
              ${runtime.revealAutoPaused ? "Resume auto-continue" : "Pause here"}
            </button>
          </div>

          ${
            !runtime.revealAutoPaused
              ? `<div class="reveal-auto-bar" aria-hidden="true"><div class="reveal-auto-fill"></div></div>`
              : `<p class="small-note" style="margin-top: 12px;">Paused — tap <strong>See guesses &amp; standings</strong> whenever everyone is ready.</p>`
          }
        </div>
      </section>
    `;

    document.getElementById("btn-to-standings")?.addEventListener("click", () => {
      clearRevealTimers();
      runtime.revealStage = "standings";
      persistAndRender();
    });

    document.getElementById("btn-toggle-reveal-pause")?.addEventListener("click", () => {
      runtime.revealAutoPaused = !runtime.revealAutoPaused;
      if (runtime.revealAutoPaused) {
        clearRevealTimers();
      } else {
        clearRevealTimers();
        runtime.revealAutoTimer = window.setTimeout(() => {
          runtime.revealAutoTimer = null;
          if (!runtime.revealAutoPaused && state.phase === "round" && state.roundSubPhase === "reveal" && runtime.revealStage === "spotlight") {
            runtime.revealStage = "standings";
            persistAndRender();
          }
        }, 4200);
      }
      render();
    });
    return;
  }

  // STAGE 2: Guesses Breakdown & Updated Standings
  const prevRankMap = latest?.prevRankMap || {};

  dom.main.innerHTML = `
    <section class="workspace-grid reveal-standings-enter">
      <div class="surface-panel">
        <article class="paper-slip">
          <div class="paper-slip-top">
            ${slip.artwork ? `<img class="slip-artwork" src="${esc(slip.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder" aria-hidden="true"></div>`}
            <div class="slip-meta">
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(slip.title)}</h1>
              <div class="slip-artist">${esc(slip.artist)}</div>
            </div>
          </div>

          <div class="slip-owner-reveal">
            <span class="slip-owner-label">${isHitster ? "Release year" : "Put in the pot by"}</span>
            <span class="slip-owner-name">
              ${
                isHitster
                  ? `${esc(slip.releaseYear || "Unknown")}${owner ? ` · by ${esc(owner.name)}` : ""}`
                  : `<span class="player-avatar" style="background-color: ${esc(owner?.color || "#1ED760")}">${esc(getInitials(owner?.name || "?"))}</span>${esc(owner?.name || "Unknown")}`
              }
            </span>
          </div>
          ${
            isHitster && slip.originalYearFixed && slip.albumReleaseYear
              ? `<p class="small-note" style="margin-top: 8px; color: var(--paper-muted);">Original release ${slip.releaseYear} (auto-corrected from ${slip.albumReleaseYear} reissue/compilation)</p>`
              : ""
          }
        </article>

        ${
          runtime.spotifyConnected
            ? isInPlaylist || state.autoAddToPlaylist
              ? `<div class="reveal-playlist-line">
                  <span class="small-note">${isInPlaylist ? `Saved to <strong>${esc(state.activePlaylistName || "Spotify playlist")}</strong> ✓` : "Auto-adding to Spotify playlist"}</span>
                </div>`
              : `<div class="reveal-playlist-line">
                  <span class="small-note">Save to ${esc(state.activePlaylistName || "Spotify playlist")}?</span>
                  <button type="button" class="btn-secondary" id="btn-reveal-add-playlist" style="min-height: 34px; padding: 0 12px;" ${runtime.addingSlipToPlaylist ? "disabled" : ""}>
                    ${runtime.addingSlipToPlaylist ? "Adding..." : "+ Playlist"}
                  </button>
                </div>`
            : ""
        }

        ${
          latest?.sneakyAwarded
            ? `<div class="notice-banner is-success" style="margin-top: 16px; margin-bottom: 0;">Sneaky pick! Nobody guessed ${esc(owner?.name)}, so they earn +1 bonus point.</div>`
            : ""
        }

        <div class="section-block">
          <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap;">
            <h2>What everyone guessed</h2>
            <button type="button" class="text-btn" id="btn-replay-spotlight" style="padding: 2px 8px;">← Replay reveal</button>
          </div>
          <ul class="reveal-list">
            ${(latest?.voteBreakdown || [])
              .map((entry) => {
                const voter = getPlayerById(state, entry.voterId);
                const guessed = entry.guessedId ? getPlayerById(state, entry.guessedId) : null;
                const notes = [];
                let guessPillHtml = "";

                if (isHitster) {
                  if (state.hitsterStyle === "timeline") {
                    notes.push(entry.timelinePlaced ? "Placed on timeline (+2)" : entry.timelineSlot !== null ? "Wrong timeline slot" : "No answer");
                  } else if (entry.yearOutcome) {
                    notes.push(entry.yearOutcome);
                  } else {
                    notes.push("No year guessed");
                  }
                  if (entry.artistMatched && entry.titleMatched) {
                    notes.push(`Artist & Title (+2${entry.earnedChip ? " & +1 chip!" : ""})`);
                  } else if (entry.artistMatched) {
                    notes.push("Artist (+1)");
                  } else if (entry.titleMatched) {
                    notes.push("Title (+1)");
                  }
                  if (entry.usedDoubleDown) notes.push(entry.isCorrect ? "2x bonus" : "2x miss (-1)");
                  if (entry.speedBonus) notes.push("Fast (+1)");
                } else {
                  if (entry.isOwner) {
                    guessPillHtml = `<span class="guess-chip is-owner">Song owner</span>`;
                    if (latest.sneakyAwarded) notes.push("+1 sneaky bonus");
                  } else if (guessed) {
                    guessPillHtml = `<span class="guess-chip ${entry.isCorrect ? "is-hit" : "is-miss"}"><span class="guess-chip-dot" style="background-color: ${esc(guessed.color)}"></span>Guessed ${esc(guessed.name)}${entry.isCorrect ? " ✓" : ""}</span>`;
                    if (entry.usedDoubleDown) notes.push(entry.isCorrect ? "2x Double Down hit!" : "2x Double Down miss");
                    if (entry.speedBonus) notes.push("Fast (+1)");
                  } else {
                    guessPillHtml = `<span class="guess-chip is-miss">No vote</span>`;
                  }
                }

                const delta = entry.totalDelta ?? 0;
                const deltaHtml =
                  delta > 0
                    ? `<span class="reveal-points">+${delta} pt${delta === 1 ? "" : "s"}</span>`
                    : delta < 0
                      ? `<span class="reveal-delta-neg">${delta} pt</span>`
                      : `<span class="reveal-miss">0 pts</span>`;

                return `
                <li class="reveal-row ${delta > 0 ? "is-correct" : ""}">
                  <div class="player-identity">
                    <span class="player-avatar" style="background-color: ${esc(voter?.color || "#888")}">${esc(getInitials(voter?.name || "?"))}</span>
                    <div style="min-width: 0;">
                      <div class="player-name">${esc(voter?.name || "Player")}</div>
                      <div class="reveal-guess-meta">
                        ${guessPillHtml}
                        ${notes.length > 0 ? `<span class="small-note">${esc(notes.join(" · "))}</span>` : ""}
                      </div>
                    </div>
                  </div>
                  ${deltaHtml}
                </li>`;
              })
              .join("")}
          </ul>
        </div>
      </div>

      <aside class="surface-panel">
        <h2>New club standings</h2>
        <p class="small-note">After round ${state.roundIndex + 1} of ${state.potOrder.length}</p>
        <ul class="leaderboard-list">
          ${board
            .map((p, i) => {
              const delta = latest?.pointDeltas?.[p.id] || 0;
              const newRank = i + 1;
              const oldRank = prevRankMap[p.id];
              const rankDiff = oldRank ? oldRank - newRank : 0;
              const rankMoveHtml =
                rankDiff > 0
                  ? `<span class="rank-move is-up" title="Moved up ${rankDiff}">▲${rankDiff}</span>`
                  : rankDiff < 0
                    ? `<span class="rank-move is-down" title="Moved down ${Math.abs(rankDiff)}">▼${Math.abs(rankDiff)}</span>`
                    : "";
              return `
              <li class="leaderboard-row ${delta > 0 ? "is-scored" : ""}">
                <div class="player-identity">
                  <span class="leaderboard-rank">${newRank}</span>
                  <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                  <div style="min-width: 0;">
                    <div class="player-name" style="display: flex; align-items: center; gap: 6px;">
                      <span>${esc(p.name)}</span>
                      ${rankMoveHtml}
                    </div>
                    <div class="small-note">${isHitster && state.hitsterStyle === "timeline" ? `${p.timelineCount} timeline ${p.timelineCount === 1 ? "card" : "cards"}` : `${p.correctCount} right`}${state.doubleDownEnabled ? ` · ${p.chipsLeft} ${p.chipsLeft === 1 ? "chip" : "chips"}` : ""}</div>
                  </div>
                </div>
                <div style="display: flex; align-items: baseline; gap: 10px;">
                  ${delta > 0 ? `<span class="reveal-points">+${delta}</span>` : delta < 0 ? `<span class="reveal-delta-neg">${delta}</span>` : ""}
                  <span class="leaderboard-score">${p.score}</span>
                </div>
              </li>`;
            })
            .join("")}
        </ul>
        <div style="margin-top: 22px;">
          <button type="button" class="btn-primary btn-block" id="btn-next-round">
            ${hasMoreRounds ? `Play next song (Round ${state.roundIndex + 2} of ${state.potOrder.length})` : "See final podium"}
          </button>
        </div>
      </aside>
    </section>
  `;

  document.getElementById("btn-reveal-add-playlist")?.addEventListener("click", () => addSlipImmediatelyToPlaylist(slip));
  document.getElementById("btn-replay-spotlight")?.addEventListener("click", () => {
    clearRevealTimers();
    runtime.revealStage = "spotlight";
    runtime.revealAutoPaused = true;
    playRevealChord();
    render();
  });

  document.getElementById("btn-next-round").addEventListener("click", () => {
    clearRevealTimers();
    stopPreviewAudio();
    const hasNext = advanceToNextRound(state);
    if (hasNext) {
      playPaperDraw();
      runtime.blitzEndBeepedFor = null;
      runtime.revealStage = "standings";
      persistAndRender({ clearVotes: true });
      autoPlayAndTrackSlip(getCurrentSlip(state));
    } else {
      persistAndRender();
    }
  });
}

/* ==========================================================================
   View 5: Final Podium
   ========================================================================== */

function renderRoundRecapListHtml() {
  const history = Array.isArray(state.roundHistory) ? state.roundHistory : [];
  if (history.length === 0) {
    return `<p class="small-note" style="margin-top: 12px;">No round history recorded for this session.</p>`;
  }

  return `
    <div class="recap-list">
      ${history
        .map((r, idx) => {
          const roundNum = r.roundNumber || idx + 1;
          const owner = r.ownerId ? getPlayerById(state, r.ownerId) : null;
          const entries = Object.entries(r.pointDeltas || {})
            .map(([pid, delta]) => ({ player: getPlayerById(state, pid), delta }))
            .filter((x) => x.player && x.delta > 0)
            .sort((a, b) => b.delta - a.delta);
          const topScorer = entries[0] || null;
          const eligible = (r.voteBreakdown || []).filter((v) => !v.isOwner).length;
          const hits = r.correctGuessers || 0;

          let title = r.title || `Round ${roundNum}`;
          let subtitle = r.artist || "";
          let outcomeText = "";

          if (r.type === "prompt_showdown") {
            title = r.prompt || `Prompt ${roundNum}`;
            const winnerNames = (r.winnerIds || [])
              .map((id) => getPlayerById(state, id)?.name)
              .filter(Boolean)
              .join(", ");
            subtitle = `${(r.entries || []).length} songs submitted`;
            outcomeText = winnerNames ? `Winner: ${winnerNames}` : "Tie round";
          } else if (r.type === "mr_white") {
            title = r.civilianSong?.title ? `${r.civilianSong.title} (Match ${roundNum})` : `Match ${roundNum}`;
            subtitle = r.winningTeam ? `${r.winningTeam} victory` : "Match completed";
            outcomeText = r.mrWhiteGuessedTheme ? "Mr. White guessed the song" : `${hits} players scored`;
          } else if (r.type === "audio_twist") {
            title = r.trackB ? `${r.trackA?.title || r.title} + ${r.trackB.title}` : r.title || "Twisted track";
            subtitle = r.twistType === "reverse" ? "Reverse Track" : r.twistType === "warp" ? "Speed Warp" : "Double Track";
            outcomeText = eligible > 0 ? `${hits}/${eligible} guessed right` : `${hits} right`;
          } else if (r.type === "hitster") {
            subtitle = `${r.artist || ""}${r.releaseYear ? ` · ${r.releaseYear}` : ""}`;
            outcomeText = eligible > 0 ? `${hits}/${eligible} guessed right` : `${hits} right`;
          } else {
            subtitle = `${r.artist || ""}${owner ? ` · Picked by ${owner.name}` : ""}`;
            outcomeText = r.sneakyAwarded
              ? `Sneaky pick! Nobody spotted ${owner?.name || "them"}`
              : eligible > 0
                ? `${hits}/${eligible} spotted ${owner?.name || "owner"}`
                : `${hits} right`;
          }

          return `
            <article class="recap-item">
              <div class="recap-index">${roundNum}</div>
              <div class="recap-body">
                <div class="recap-title">${esc(title)}</div>
                <div class="small-note">${esc(subtitle)}</div>
                <div class="recap-meta-line">
                  <span>${esc(outcomeText)}</span>
                  ${
                    topScorer
                      ? `<span class="recap-top-scorer">Top: ${esc(topScorer.player.name)} (+${topScorer.delta})</span>`
                      : ""
                  }
                </div>
              </div>
            </article>`;
        })
        .join("")}
    </div>
  `;
}

function renderFinished() {
  stopPreviewAudio();
  syncHostMatchStatsIfSignedIn();
  const board = getDetailedLeaderboard(state);
  const winner = board[0];
  const awards = computeClubAwards(state);
  const highlights = computeGameHighlights(state);
  const podiumSlots = [
    board[1] ? { rank: "2nd place", player: board[1], placeClass: "is-second" } : null,
    board[0] ? { rank: "Club champion", player: board[0], placeClass: "is-first" } : null,
    board[2] ? { rank: "3rd place", player: board[2], placeClass: "is-third" } : null,
  ].filter(Boolean);

  const playedTracks =
    state.gameVariant === "mr_white"
      ? state.roundHistory.flatMap((r) => r.slips || [])
      : state.gameVariant === "prompt_showdown"
        ? state.roundHistory.flatMap((r) => r.entries || [])
        : state.gameVariant === "audio_twist"
          ? state.roundHistory.flatMap((r) => [r.trackA, r.trackB].filter(Boolean))
          : state.roundHistory;

  const activeTab =
    runtime.finishedTab === "tracks" || state.roundHistory.length === 0 ? "tracks" : "recap";

  const hasHighlights = Boolean(highlights.biggestRound || highlights.hardestRound || highlights.easiestRound);

  dom.main.innerHTML = `
    <section class="finished-screen">
      <div class="finished-hero">
        <h1>${esc(winner ? `${winner.name} wins ${getGameModeDisplayName()}` : "Game complete!")}</h1>
        <p>${
          winner
            ? `${winner.score} ${winner.score === 1 ? "point" : "points"}${winner.voteAttempts > 0 ? ` with ${winner.accuracyPct}% guessing accuracy` : ""}. Review the full standings, round recap, and save tonight's tracks.`
            : "Save tonight's tracks to Spotify or pick another game mode for Round 2."
        }</p>
      </div>

      <div class="summary-stats-strip">
        <div class="summary-stat">
          <div class="summary-stat-value">${highlights.totalRounds}</div>
          <div class="summary-stat-label">${highlights.totalRounds === 1 ? "Round played" : "Rounds played"}</div>
        </div>
        <div class="summary-stat">
          <div class="summary-stat-value">${highlights.totalPlayers}</div>
          <div class="summary-stat-label">${highlights.totalPlayers === 1 ? "Player" : "Players"}</div>
        </div>
        <div class="summary-stat">
          <div class="summary-stat-value">${highlights.totalAttempts > 0 ? `${highlights.roomAccuracyPct}%` : highlights.totalTracks}</div>
          <div class="summary-stat-label">${highlights.totalAttempts > 0 ? "Room accuracy" : "Tracks played"}</div>
        </div>
        <div class="summary-stat">
          <div class="summary-stat-value">${highlights.biggestRound ? `+${highlights.biggestRound.delta}` : highlights.totalTracks}</div>
          <div class="summary-stat-label">${highlights.biggestRound?.player ? `Best round (${esc(highlights.biggestRound.player.name)})` : "Tracks played"}</div>
        </div>
      </div>

      <div class="podium-grid">
        ${podiumSlots
          .map(
            (slot) => `
          <div class="podium-place ${slot.placeClass}">
            <div class="podium-place-num">${esc(slot.rank)}</div>
            <div class="handoff-avatar" style="background-color: ${esc(slot.player.color)}; width: 60px; height: 60px; margin: 0 auto 12px;">
              ${esc(getInitials(slot.player.name))}
            </div>
            <h2>${esc(slot.player.name)}</h2>
            <div class="podium-score">${slot.player.score} <span class="small-note">${slot.player.score === 1 ? "pt" : "pts"}</span></div>
            <p class="small-note" style="margin: 6px auto 0;">
              ${
                state.gameVariant === "hitster" && state.hitsterStyle === "timeline"
                  ? `${slot.player.timelineCount} timeline cards`
                  : slot.player.voteAttempts > 0
                    ? `${slot.player.accuracyPct}% accurate`
                    : `${slot.player.correctCount} right`
              }${slot.player.bestStreak >= 2 ? ` · ${slot.player.bestStreak}× streak` : ""}
            </p>
          </div>`
          )
          .join("")}
      </div>

      <div class="surface-panel finished-leaderboard-panel">
        <div class="host-lb-head">
          <div>
            <h2>Full final leaderboard</h2>
            <p class="small-note" style="margin: 2px 0 0;">Every player ranked with score trend, accuracy, and streak</p>
          </div>
          <button type="button" class="text-btn" id="btn-copy-standings">Copy standings</button>
        </div>
        ${renderFullLeaderboardHtml(board, {
          showSparkline: state.roundHistory.length >= 2,
          showLastDelta: false,
        })}
      </div>

      ${
        awards.length > 0
          ? `<div class="awards-row">
              ${awards
                .map(
                  (a) => `
                <div class="award-item">
                  <h3>${esc(a.title)}</h3>
                  <div class="player-identity" style="margin-top: 10px;">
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

      ${
        hasHighlights
          ? `<div class="highlights-strip">
              ${
                highlights.hardestRound
                  ? `<div class="highlight-item">
                      <h3>Toughest track</h3>
                      <div class="highlight-main">${esc(highlights.hardestRound.title)}</div>
                      <div class="small-note">Round ${highlights.hardestRound.roundNumber} · ${highlights.hardestRound.hits}/${highlights.hardestRound.eligible} guessed right</div>
                    </div>`
                  : ""
              }
              ${
                highlights.easiestRound && (!highlights.hardestRound || highlights.easiestRound.roundNumber !== highlights.hardestRound.roundNumber)
                  ? `<div class="highlight-item">
                      <h3>Crowd gimme</h3>
                      <div class="highlight-main">${esc(highlights.easiestRound.title)}</div>
                      <div class="small-note">Round ${highlights.easiestRound.roundNumber} · ${highlights.easiestRound.hits}/${highlights.easiestRound.eligible} guessed right</div>
                    </div>`
                  : ""
              }
              ${
                highlights.biggestRound?.player
                  ? `<div class="highlight-item">
                      <h3>Biggest single round</h3>
                      <div class="highlight-main">${esc(highlights.biggestRound.player.name)} (+${highlights.biggestRound.delta} pts)</div>
                      <div class="small-note">Round ${highlights.biggestRound.roundNumber} · ${esc(highlights.biggestRound.title)}</div>
                    </div>`
                  : ""
              }
            </div>`
          : ""
      }

      ${
        state.gameVariant === "hitster" && state.hitsterStyle === "timeline" && winner && (state.timelines[winner.id]?.length || 0) > 1
          ? `<div class="surface-panel" style="margin-top: 24px;">
              <h2>${esc(winner.name)}'s winning timeline</h2>
              <p class="small-note">${esc(getHitsterDeckLabel(state))} · ${winner.timelineCount} ${winner.timelineCount === 1 ? "song" : "songs"} placed in chronological order</p>
              <div class="timeline-strip" style="margin-top: 14px;">
                ${(state.timelines[winner.id] || [])
                  .map(
                    (card) => `
                  <div class="timeline-card ${card.isAnchor ? "is-anchor" : ""}">
                    <span class="timeline-card-year">${card.year}</span>
                    <span class="timeline-card-title">${esc(card.title)}</span>
                    <span class="timeline-card-artist">${esc(card.artist)}</span>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="workspace-grid" style="margin-top: 24px;">
        <div class="surface-panel">
          <div class="finished-tabs-head">
            <div class="segmented-control" role="tablist" aria-label="End of game details">
              <button type="button" role="tab" class="seg-tab ${activeTab === "recap" ? "is-active" : ""}" aria-selected="${activeTab === "recap" ? "true" : "false"}" data-finished-tab="recap">Round recap (${state.roundHistory.length})</button>
              <button type="button" role="tab" class="seg-tab ${activeTab === "tracks" ? "is-active" : ""}" aria-selected="${activeTab === "tracks" ? "true" : "false"}" data-finished-tab="tracks">Tonight's tracks (${playedTracks.length})</button>
            </div>
          </div>

          ${
            activeTab === "recap"
              ? renderRoundRecapListHtml()
              : `<div class="leaderboard-table-wrap">
                  <table class="tracklist-table">
                    <thead>
                      <tr>
                        <th>Song</th>
                        <th>Details</th>
                        <th>Listen</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${playedTracks
                        .map((r) => {
                          const owner = r.ownerId || r.playerId ? getPlayerById(state, r.ownerId || r.playerId) : null;
                          const url = r.youtubeId ? buildYouTubeWatchUrl(r.youtubeId) : buildSpotifyOpenUrl(r);
                          const linkLabel = r.youtubeId ? "YouTube" : "Spotify";
                          return `
                          <tr>
                            <td><strong>${esc(r.title)}</strong><br /><span class="small-note">${esc(r.artist)}</span></td>
                            <td>${esc(owner ? owner.name : r.releaseYear ? String(r.releaseYear) : "Club track")}</td>
                            <td><a href="${esc(url)}" target="_blank" rel="noopener">${linkLabel}</a></td>
                          </tr>`;
                        })
                        .join("")}
                    </tbody>
                  </table>
                </div>`
          }
        </div>

        <aside class="surface-panel" style="display: flex; flex-direction: column; gap: 14px;">
          <h2>Keep tonight's playlist</h2>
          ${runtime.spotifyConnected ? renderPlaylistSelectorHtml("final-playlist-select") : ""}
          ${
            runtime.spotifyConnected
              ? `<button type="button" class="btn-primary btn-block" id="btn-final-export-playlist" ${runtime.playlistBusy ? "disabled" : ""}>${runtime.playlistBusy ? "Adding to Spotify..." : "Save to Spotify playlist"}</button>`
              : `<button type="button" class="btn-primary btn-block" id="btn-final-connect-spotify">Connect Spotify &amp; save playlist</button>`
          }
          <button type="button" class="btn-secondary btn-block" id="btn-copy-tracklist">Copy tracklist text</button>
          <div style="padding-top: 14px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px;">
            <button type="button" class="btn-secondary btn-block" id="btn-play-rematch">Play same mode again</button>
            <button type="button" class="text-btn btn-block" id="btn-pick-new-mode">Switch to another game mode</button>
          </div>
        </aside>
      </div>
    </section>
  `;

  dom.main.querySelectorAll("[data-finished-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      runtime.finishedTab = btn.dataset.finishedTab;
      renderFinished();
    });
  });

  if (runtime.spotifyConnected) wirePlaylistSelector(dom.main, "final-playlist-select");
  document.getElementById("btn-final-export-playlist")?.addEventListener("click", handleCreatePlaylist);
  document.getElementById("btn-final-connect-spotify")?.addEventListener("click", openSpotifyModal);
  document.getElementById("btn-copy-standings")?.addEventListener("click", async () => {
    const lines = [
      `Guilty Tracker — ${getGameModeDisplayName()} Final Standings`,
      ...board.map(
        (p) =>
          `${p.rank}. ${p.name} — ${p.score} pts${p.voteAttempts > 0 ? ` (${p.correctCount}/${p.voteAttempts}, ${p.accuracyPct}%)` : ""}${p.bestStreak >= 2 ? ` | Best streak: ${p.bestStreak}` : ""}`
      ),
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showToast("Final standings copied.", "success");
    } catch {}
  });
  document.getElementById("btn-copy-tracklist")?.addEventListener("click", async () => {
    const lines = playedTracks.map((r, i) => `${i + 1}. ${r.title} - ${r.artist} ${buildSpotifyOpenUrl(r)}`);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showToast("Tracklist copied.", "success");
    } catch {}
  });
  document.getElementById("btn-play-rematch")?.addEventListener("click", () => {
    resetForRematch(state);
    runtime.lobbyScreen = "host_setup";
    if (state.mode === "room" && runtime.roomHost) state.phase = "collect";
    persistAndRender({ clearVotes: true, clearSubmissions: true });
  });
  document.getElementById("btn-pick-new-mode")?.addEventListener("click", () => {
    closeHostRoom();
    resetForRematch(state);
    state.roomCode = null;
    runtime.lobbyScreen = "host_modes";
    persistAndRender();
  });
}

/* ==========================================================================
   Phone Client View (Kahoot PIN Player: Guilty Pot, Hitster, Mr. White!)
   ========================================================================== */

function getPhoneScreenSignature(room) {
  if (!room) return "none";
  const r = room.currentRound || {};
  const isRound = room.phase === "round";
  // Deliberately EXCLUDE room.mySlips.length and other players' lobby counts during "collect"
  // so phone inputs & search results are NEVER wiped by background player joins or echo broadcasts!
  return [
    room.phase || "",
    room.gameVariant || "",
    room.songsPerPlayer || 0,
    room.isMrWhite ? "1" : "0",
    room.secretTheme || "",
    room.myMrWhiteEliminated ? "1" : "0",
    room.isCoHost ? "1" : "0",
    room.coHostPlayerId || "",
    isRound ? (room.players ? room.players.length : 0) : "",
    room.myMrWhiteEliminated ? (room.voteCount || 0) : "",
    isRound ? (room.myVote || "") : "",
    r.subPhase || "",
    r.roundNumber || 0,
    r.clueRound || 0,
    r.revoteCount || 0,
    r.listenIndex || 0,
    r.revealed ? "1" : "0",
    r.revealStage || "",
    r.pendingMrWhiteGuessId || "",
    r.mrWhiteGuessText || "",
    room.showdown?.currentPrompt || "",
    room.showdown?.roundNumber || 0,
    room.showdown?.listenIndex || 0,
    room.showdown?.entries ? room.showdown.entries.length : 0,
    room.twist?.twistType || "",
    room.bingo?.callIndex ?? "",
    room.bingo?.currentRevealed ? "1" : "0",
    room.bingo?.myMarks ? room.bingo.myMarks.length : "",
    room.bingo?.winners ? room.bingo.winners.length : "",
    room.bingo?.myHasPattern ? "1" : "0",
  ].join("|");
}

function isUserTypingInForm() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = el.tagName;
  return (tag === "INPUT" || tag === "TEXTAREA") && el.type !== "radio" && el.type !== "checkbox";
}

async function connectAsPhonePlayer(pin, name, { silent = false } = {}) {
  if (runtime.phoneJoining) return;
  const cleanPin = normalizePin(pin);
  const cleanName = String(name || "").trim().slice(0, 28);
  if (!cleanPin) {
    if (!silent) showToast("Enter the 6-digit Game PIN.", "error");
    return;
  }
  if (!cleanName) {
    if (!silent) showToast("Enter your nickname.", "error");
    return;
  }

  runtime.phoneJoining = true;
  runtime.phoneJoinStatus = "Connecting to lobby...";
  runtime.phoneRoomPin = cleanPin;
  runtime.phonePlayerName = cleanName;
  render();

  if (runtime.phoneClient) runtime.phoneClient.close();

  const client = new KahootRoomPlayer({
    onProgress: (statusText) => {
      runtime.phoneJoinStatus = statusText || "Joining...";
      const btn = document.getElementById("btn-join-submit") || document.getElementById("btn-phone-join-submit");
      if (btn) btn.textContent = runtime.phoneJoinStatus;
    },
    onStateUpdate: (roomView) => {
      const prevRoom = runtime.phoneRoomView;
      const prevSig = getPhoneScreenSignature(prevRoom);
      const nextSig = getPhoneScreenSignature(roomView);
      const wasDisconnected = runtime.phoneDisconnected;
      const wasCoHost = Boolean(runtime.phoneWasCoHost);
      const nowCoHost = Boolean(
        roomView?.isCoHost ||
          (roomView?.coHostPlayerId && runtime.phonePlayerId && roomView.coHostPlayerId === runtime.phonePlayerId)
      );
      runtime.phoneWasCoHost = nowCoHost;
      if (prevRoom && wasCoHost !== nowCoHost) {
        showToast(
          nowCoHost
            ? "You're now a co-host! Use the gold Host controls bar to run the game."
            : "The host removed your co-host controls.",
          nowCoHost ? "success" : "default"
        );
      }
      runtime.phoneRoomView = roomView;
      runtime.phoneDisconnected = false;
      savePhoneSession({
        pin: cleanPin,
        playerId: runtime.phonePlayerId,
        playerName: runtime.phonePlayerName,
        draftSlips: runtime.phoneDraftSlips,
      });
      // Update lightweight sync indicator in-place during collect without rebuilding inputs!
      const syncStatusEl = document.getElementById("phone-sync-status");
      if (syncStatusEl) {
        const synced = Array.isArray(roomView?.mySlips) ? roomView.mySlips.length : 0;
        const localLen = runtime.phoneDraftSlips.length;
        if (localLen > 0) {
          syncStatusEl.className = `phone-sync-line ${synced >= localLen ? "is-synced" : "is-pending"}`;
          syncStatusEl.innerHTML =
            synced >= localLen
              ? `Synced with host (${synced}/${roomView.songsPerPlayer || localLen}) ✓`
              : `Host has ${synced} of your ${localLen} songs — <button type="button" class="text-btn" id="btn-phone-resync-slips" style="padding: 0 6px;">Re-sync now</button>`;
          document.getElementById("btn-phone-resync-slips")?.addEventListener("click", () => resyncPhoneSlipsToHost());
        }
      }
      // Skip full DOM rebuild whenever nothing visible on this phone screen changed!
      // Prevents wiping text inputs, search results, or mobile keyboards on background broadcasts.
      if (!wasDisconnected && prevSig === nextSig) {
        return;
      }
      // Also protect active text entry on the same phase/subphase if only a background count shifted
      const sameScreenPhase =
        prevRoom?.phase === roomView.phase &&
        prevRoom?.currentRound?.subPhase === roomView.currentRound?.subPhase;
      if (
        !wasDisconnected &&
        sameScreenPhase &&
        isUserTypingInForm() &&
        (roomView.phase === "collect" || roomView.currentRound?.subPhase === "showdown_submit")
      ) {
        return;
      }
      render();
    },
    onDisconnect: () => {
      runtime.phoneDisconnected = true;
      render();
    },
    onReconnected: async (res) => {
      runtime.phoneDisconnected = false;
      if (res?.player?.id) runtime.phonePlayerId = res.player.id;
      if (res?.room) runtime.phoneRoomView = res.room;
      showToast("Reconnected to game!", "success");
      // Automatically re-push any locally drafted songs that the host hasn't received yet!
      const hostCount = Array.isArray(res?.room?.mySlips) ? res.room.mySlips.length : 0;
      const inCollect = res?.room?.phase === "collect" || res?.room?.currentRound?.subPhase === "showdown_submit";
      if (inCollect && runtime.phoneDraftSlips.length > 0 && hostCount !== runtime.phoneDraftSlips.length) {
        await resyncPhoneSlipsToHost({ quiet: true });
      }
      render();
    },
    onKicked: (msg, { banned = false } = {}) => {
      leavePhoneRoom();
      showToast(
        msg ||
          (banned
            ? "You were banned from this game by the host."
            : "You were removed from this game by the host. You can rejoin with the Game PIN."),
        "error"
      );
    },
    onError: (msg) => showToast(msg, "error"),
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
    if (Array.isArray(res.room?.mySlips) && res.room.mySlips.length > 0 && runtime.phoneDraftSlips.length === 0) {
      runtime.phoneDraftSlips = [...res.room.mySlips];
    }
    savePhoneSession({
      pin: cleanPin,
      playerId: res.player.id,
      playerName: res.player.name,
      draftSlips: runtime.phoneDraftSlips,
    });
    sessionStorage.setItem("guilty_tracker_tab_role", "player");
    // If phone already had drafted songs from before a refresh/reconnect and host shows fewer, push them immediately!
    const hostCount = Array.isArray(res.room?.mySlips) ? res.room.mySlips.length : 0;
    const inCollect = res.room?.phase === "collect" || res.room?.currentRound?.subPhase === "showdown_submit";
    if (inCollect && runtime.phoneDraftSlips.length > 0 && hostCount !== runtime.phoneDraftSlips.length) {
      resyncPhoneSlipsToHost({ quiet: true });
    }
    if (!silent) showToast(`Joined game ${formatPinDisplay(cleanPin)}!`, "success");
  } catch (err) {
    client.close();
    if (silent) {
      clearPhoneSession();
      runtime.isPhoneClient = false;
      runtime.phoneRoomView = null;
      runtime.lobbyScreen = "join";
      showToast("Previous room ended. Enter a new Game PIN.", "error");
    } else {
      showToast(err.message || "Could not join room.", "error");
    }
  } finally {
    runtime.phoneJoining = false;
    runtime.phoneJoinStatus = "";
    render();
  }
}

function updatePhoneSyncStatusInPlace(roomView) {
  const syncStatusEl = document.getElementById("phone-sync-status");
  if (!syncStatusEl) return;
  const localLen = runtime.phoneDraftSlips.length;
  if (localLen === 0) {
    syncStatusEl.className = "";
    syncStatusEl.innerHTML = "";
    return;
  }
  const synced = Array.isArray(roomView?.mySlips) ? roomView.mySlips.length : 0;
  const needed = roomView?.songsPerPlayer || localLen;
  if (runtime.phoneSyncingSlips) {
    syncStatusEl.className = "phone-sync-line is-pending";
    syncStatusEl.textContent = "Syncing songs with host...";
  } else if (synced >= localLen) {
    syncStatusEl.className = "phone-sync-line is-synced";
    syncStatusEl.textContent = `Synced with host (${synced}/${needed}) ✓`;
  } else {
    syncStatusEl.className = "phone-sync-line is-pending";
    syncStatusEl.innerHTML = `Host has ${synced} of your ${localLen} songs — <button type="button" class="text-btn" id="btn-phone-resync-slips" style="padding: 0 6px;">Re-sync now</button>`;
    document.getElementById("btn-phone-resync-slips")?.addEventListener("click", () => resyncPhoneSlipsToHost());
  }
}

async function resyncPhoneSlipsToHost({ quiet = false } = {}) {
  if (!runtime.phoneClient) return false;
  runtime.phoneSyncingSlips = true;
  updatePhoneSyncStatusInPlace(runtime.phoneRoomView);
  try {
    savePhoneSession({
      pin: runtime.phoneRoomPin,
      playerId: runtime.phonePlayerId,
      playerName: runtime.phonePlayerName,
      draftSlips: runtime.phoneDraftSlips,
    });
    const ack = await runtime.phoneClient.submitSlips(runtime.phoneDraftSlips);
    if (ack?.room) {
      runtime.phoneRoomView = ack.room;
    }
    runtime.phoneDisconnected = false;
    if (!quiet) showToast("Songs synced with host!", "success");
    return true;
  } catch (err) {
    if (!quiet) showToast(err.message || "Could not sync songs with host.", "error");
    return false;
  } finally {
    runtime.phoneSyncingSlips = false;
    if (isUserTypingInForm()) {
      updatePhoneSyncStatusInPlace(runtime.phoneRoomView);
    } else {
      renderPhoneClient();
    }
  }
}

function leavePhoneRoom() {
  if (runtime.phoneClient) {
    runtime.phoneClient.close();
    runtime.phoneClient = null;
  }
  clearPhoneSession();
  sessionStorage.removeItem("guilty_tracker_tab_role");
  runtime.isPhoneClient = false;
  runtime.phonePlayerId = "";
  runtime.phoneRoomView = null;
  runtime.phoneDisconnected = false;
  runtime.phoneDraftSlips = [];
  runtime.lobbyScreen = "join";

  const cleanUrl = new URL(window.location.href);
  cleanUrl.searchParams.delete("pin");
  cleanUrl.searchParams.delete("join");
  window.history.replaceState({}, "", cleanUrl.pathname + cleanUrl.search);
  render();
}

function renderPhoneCoHostPanelHtml(room) {
  if (!isPhoneCoHost(room)) return "";
  const busy = runtime.phoneHostCmdBusy;
  const players = Array.isArray(room.players) ? room.players : [];
  let statusText = "";
  let buttonsHtml = "";

  if (room.phase === "lobby" || room.phase === "collect") {
    const required = room.songsPerPlayer || 0;
    const doneCount =
      required > 0 ? players.filter((p) => (room.submissionCounts?.[p.id] || 0) >= required).length : players.length;
    const canStart =
      room.gameVariant === "mr_white" || room.gameVariant === "prompt_showdown"
        ? players.length >= 3
        : players.length >= 1;
    statusText =
      required > 0
        ? `${doneCount}/${players.length} players finished dropping songs`
        : `${players.length} player${players.length === 1 ? "" : "s"} in lobby`;
    buttonsHtml = `
      <button type="button" class="btn-primary" data-phone-host-cmd="start_game" ${canStart && !busy ? "" : "disabled"}>
        ${busy ? "Starting..." : required > 0 ? "Seal pot & start →" : "Start game →"}
      </button>
    `;
  } else if (room.phase === "round") {
    const r = room.currentRound || {};
    const sub = r.subPhase || "playing";
    const isLast = r.roundNumber && r.totalRounds ? r.roundNumber >= r.totalRounds : false;

    if (room.gameVariant === "mr_white") {
      if (sub === "mrwhite_discuss" || sub === "mrwhite_cards") {
        statusText = `Mr. White · Match ${r.roundNumber || 1} · Clue Round ${r.clueRound || 1}`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="mrwhite_start_vote" ${busy ? "disabled" : ""}>Open vote →</button>
          <button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_podium" ${busy ? "disabled" : ""}>End → Podium</button>
        `;
      } else if (sub === "mrwhite_vote") {
        statusText = `Voting · ${room.voteCount || 0} votes locked`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="mrwhite_tally" ${busy ? "disabled" : ""}>Tally / reveal vote →</button>
        `;
      } else if (sub === "mrwhite_tie" || sub === "mrwhite_eliminated") {
        statusText = sub === "mrwhite_tie" ? "Vote tied" : "Elimination revealed";
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="mrwhite_next_clue" ${busy ? "disabled" : ""}>${sub === "mrwhite_tie" ? "Skip elim & continue →" : "Next clue round →"}</button>
        `;
      } else if (sub === "mrwhite_reveal") {
        statusText = "Match complete";
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="mrwhite_rematch" ${busy ? "disabled" : ""}>Next match →</button>
          <button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_podium" ${busy ? "disabled" : ""}>End → Podium</button>
        `;
      }
    } else if (room.gameVariant === "prompt_showdown") {
      const sd = room.showdown || {};
      if (sub === "showdown_submit") {
        statusText = `Round ${sd.roundNumber || 1}/${sd.totalRounds || 5} · Waiting for songs`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="showdown_start_listen" ${busy ? "disabled" : ""}>Start listening →</button>
        `;
      } else if (sub === "showdown_listen") {
        const idx = (sd.listenIndex || 0) + 1;
        const total = (sd.entries || []).length;
        statusText = `Listening ${idx}/${Math.max(1, total)}`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="showdown_next_song" ${busy ? "disabled" : ""}>${idx < total ? "Next song →" : "Open voting →"}</button>
          <button type="button" class="btn-secondary" data-phone-host-cmd="showdown_start_vote" ${busy ? "disabled" : ""}>Vote now</button>
        `;
      } else if (sub === "showdown_vote") {
        statusText = `Voting · ${room.voteCount || 0}/${players.length} locked`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="reveal_round" ${busy ? "disabled" : ""}>Reveal winner →</button>
        `;
      } else if (sub === "showdown_reveal") {
        statusText = `Prompt ${sd.roundNumber || 1}/${sd.totalRounds || 5} revealed`;
        buttonsHtml = `
          <button type="button" class="btn-primary" data-phone-host-cmd="next_round" ${busy ? "disabled" : ""}>${sd.roundNumber >= sd.totalRounds ? "Final podium →" : "Next prompt →"}</button>
        `;
      }
    } else if (room.gameVariant === "music_bingo") {
      const b = room.bingo || {};
      statusText = `Track ${(b.callIndex || 0) + 1}/${b.totalCalls || 0}`;
      buttonsHtml = `
        ${!b.currentRevealed ? `<button type="button" class="btn-secondary" data-phone-host-cmd="reveal_round" ${busy ? "disabled" : ""}>Reveal track</button>` : ""}
        <button type="button" class="btn-primary" data-phone-host-cmd="next_round" ${busy ? "disabled" : ""}>Next track →</button>
        <button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_podium" ${busy ? "disabled" : ""}>End → Podium</button>
      `;
    } else if (!r.revealed) {
      statusText = `Round ${r.roundNumber || 1}/${r.totalRounds || 1} · ${room.voteCount || 0}/${players.length} locked`;
      buttonsHtml = `
        <button type="button" class="btn-primary" data-phone-host-cmd="reveal_round" ${busy ? "disabled" : ""}>Reveal round</button>
        <button type="button" class="btn-secondary" data-phone-host-cmd="skip_round" ${busy ? "disabled" : ""}>Skip →</button>
        <button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_podium" ${busy ? "disabled" : ""}>End → Podium</button>
      `;
    } else if (r.revealStage === "suspense" || r.revealStage === "spotlight") {
      statusText = `Revealing Round ${r.roundNumber || 1}/${r.totalRounds || 1}`;
      buttonsHtml = `
        <button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_standings" ${busy ? "disabled" : ""}>Skip to standings</button>
        <button type="button" class="btn-primary" data-phone-host-cmd="next_round" ${busy ? "disabled" : ""}>${isLast ? "Final podium →" : "Next round →"}</button>
      `;
    } else {
      statusText = `Round ${r.roundNumber || 1}/${r.totalRounds || 1} revealed`;
      buttonsHtml = `
        <button type="button" class="btn-primary" data-phone-host-cmd="next_round" ${busy ? "disabled" : ""}>${isLast ? "See final podium →" : "Next round →"}</button>
        ${!isLast ? `<button type="button" class="btn-secondary" data-phone-host-cmd="skip_to_podium" ${busy ? "disabled" : ""}>End → Podium</button>` : ""}
      `;
    }
  } else if (room.phase === "finished") {
    statusText = "Game complete";
    buttonsHtml = `
      <button type="button" class="btn-primary" data-phone-host-cmd="play_again" ${busy ? "disabled" : ""}>Play again (same group)</button>
    `;
  }

  if (!buttonsHtml) return "";

  return `
    <div class="cohost-controls-card" id="phone-cohost-controls">
      <div class="cohost-controls-head">
        <span class="cohost-badge">★ Host controls</span>
        <span class="small-note">${esc(statusText)}</span>
      </div>
      <div class="cohost-controls-actions">${buttonsHtml}</div>
    </div>
  `;
}

function mountAndWirePhoneCoHostControls(room) {
  document.getElementById("phone-cohost-controls")?.remove();
  if (!room || !isPhoneCoHost(room)) return;
  const html = renderPhoneCoHostPanelHtml(room);
  if (!html) return;

  const wrapper = document.createElement("div");
  wrapper.innerHTML = html.trim();
  const card = wrapper.firstElementChild;
  if (!card) return;

  const hostContainer = dom.main.firstElementChild;
  if (hostContainer) {
    hostContainer.prepend(card);
  } else {
    dom.main.prepend(card);
  }

  card.querySelectorAll("[data-phone-host-cmd]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (runtime.phoneHostCmdBusy || !runtime.phoneClient) return;
      const command = btn.dataset.phoneHostCmd;

      if (command === "skip_round" && !window.confirm("Skip directly to the next round without revealing this one?")) {
        return;
      }
      if (command === "skip_to_podium" && !window.confirm("End the game now and jump to the final podium?")) {
        return;
      }

      runtime.phoneHostCmdBusy = true;
      renderPhoneClient();
      try {
        await runtime.phoneClient.sendAction("cohost_cmd", { command });
      } catch (err) {
        showToast(err.message || "Could not run host control.", "error");
      } finally {
        runtime.phoneHostCmdBusy = false;
        renderPhoneClient();
      }
    });
  });
}

function renderPhoneClient() {
  renderPhoneClientBody();
  if (runtime.phoneRoomView) {
    mountAndWirePhoneCoHostControls(runtime.phoneRoomView);
  }
}

function renderPhoneClientBody() {
  if (!runtime.phoneRoomView) {
    dom.main.innerHTML = `
      <section class="kahoot-landing">
        <div class="pin-hero-box" style="max-width: 340px; margin-bottom: 18px;">
          <div class="pin-label">Game PIN</div>
          <div class="pin-digits">${esc(formatPinDisplay(runtime.phoneRoomPin))}</div>
        </div>
        <h1>${runtime.phoneJoining ? "Joining..." : "Enter your nickname"}</h1>
        <div class="kahoot-join-card">
          <form id="phone-join-form" style="display: flex; flex-direction: column; gap: 12px;">
            <input type="text" id="phone-name-input" class="text-input" placeholder="Your nickname" maxlength="28" value="${esc(runtime.phonePlayerName)}" required autocomplete="off" />
            <button type="submit" class="btn-primary btn-block" id="btn-phone-join-submit" ${runtime.phoneJoining ? "disabled" : ""}>${runtime.phoneJoining ? esc(runtime.phoneJoinStatus || "Joining...") : "Enter"}</button>
            <button type="button" class="text-btn" id="btn-cancel-pin-join">Back to PIN screen</button>
          </form>
        </div>
      </section>
    `;
    document.getElementById("phone-join-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      await connectAsPhonePlayer(runtime.phoneRoomPin, document.getElementById("phone-name-input").value.trim());
    });
    document.getElementById("btn-cancel-pin-join")?.addEventListener("click", leavePhoneRoom);
    return;
  }

  const room = runtime.phoneRoomView;
  const reconnectBanner = runtime.phoneDisconnected
    ? `<div class="notice-banner" style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">
        <span>Connection paused.</span>
        <button type="button" class="btn-secondary" id="btn-phone-reconnect" style="min-height: 34px; padding: 0 12px;">Reconnect</button>
      </div>`
    : "";

  // Phone: Lobby / Collect phase
  if (room.phase === "lobby" || room.phase === "collect") {
    const needed = room.songsPerPlayer || 0;
    const isMrWhiteTheme = room.gameVariant === "mr_white" && room.mrWhiteStyle === "theme_bring";

    if (needed === 0) {
      // Instant modes & Prompt Showdown lobby: wait cleanly for host to start!
      const waitMsg =
        room.gameVariant === "hitster"
          ? `Hitster (${esc(room.hitsterDeckLabel || "Curated Deck")}) is about to start!`
          : room.gameVariant === "prompt_showdown"
            ? "Prompt Showdown is about to begin — get ready to pick your funniest track!"
            : room.gameVariant === "audio_twist"
              ? `Audio Twist (${esc(getAudioTwistStyleLabel(room.twist?.twistStyle || "mix"))}) is about to begin!`
              : room.gameVariant === "music_bingo"
                ? `Your unique ${room.bingo?.gridSize || 4}×${room.bingo?.gridSize || 4} Music Bingo card will appear here as soon as the host deals!`
                : "your secret Mr. White song card will appear here as soon as the host deals!";
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Game PIN ${esc(formatPinDisplay(runtime.phoneRoomPin))}</p>
          <h1>You're in, ${esc(runtime.phonePlayerName)}!</h1>
          <p>Watch the host screen — ${waitMsg}</p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    const mySlips = runtime.phoneDraftSlips;
    const hostSyncedCount = Array.isArray(room.mySlips) ? room.mySlips.length : 0;
    const isSynced = mySlips.length === 0 || hostSyncedCount >= mySlips.length;
    const remaining = Math.max(0, needed - mySlips.length);
    let roleBanner = "";
    if (isMrWhiteTheme) {
      if (room.isMrWhite) {
        roleBanner = `<div class="mrwhite-role-card is-impostor"><h3>You are MR. WHITE</h3><p class="small-note" style="color: var(--text);">Drop 1 bluff song and blend in!</p></div>`;
      } else if (room.secretTheme) {
        roleBanner = `<div class="mrwhite-role-card"><h3>Secret theme: ${esc(room.secretTheme)}</h3><p class="small-note" style="color: var(--text);">Drop 1 song matching this theme.</p></div>`;
      } else {
        roleBanner = `<div class="notice-banner">Waiting for 3+ players before dealing Mr. White themes...</div>`;
      }
    }

    const syncLineHtml =
      mySlips.length > 0
        ? `<div id="phone-sync-status" class="phone-sync-line ${runtime.phoneSyncingSlips || !isSynced ? "is-pending" : "is-synced"}">
            ${
              runtime.phoneSyncingSlips
                ? "Syncing songs with host..."
                : isSynced
                  ? `Synced with host (${hostSyncedCount}/${needed}) ✓`
                  : `Host has ${hostSyncedCount} of your ${mySlips.length} songs — <button type="button" class="text-btn" id="btn-phone-resync-slips" style="padding: 0 6px;">Re-sync now</button>`
            }
          </div>`
        : `<div id="phone-sync-status"></div>`;

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        <p class="small-note" style="margin-bottom: 4px;">Game PIN ${esc(formatPinDisplay(runtime.phoneRoomPin))}</p>
        <h2>Hi ${esc(runtime.phonePlayerName)}, drop your songs</h2>
        ${roleBanner}
        <p class="small-note">${remaining > 0 ? `Drop ${remaining} more ${remaining === 1 ? "song" : "songs"} secretly.` : "You're all set! Watch the host screen."}</p>
        ${syncLineHtml}

        ${
          remaining > 0 && (!isMrWhiteTheme || room.isMrWhite || room.secretTheme)
            ? `<form class="input-row" id="phone-search-form" style="margin-top: 14px;">
                <input type="text" id="phone-search-input" class="text-input" placeholder="Search song, or paste a Spotify or YouTube link" value="${esc(runtime.searchQuery)}" autocomplete="off" />
                <button type="submit" class="btn-secondary" id="phone-search-btn">${runtime.searchLoading ? "..." : "Search"}</button>
              </form>
              <div id="phone-search-results">${renderSearchResultsHtml()}</div>
              <form id="phone-manual-form" style="margin-top: 14px; display: flex; flex-direction: column; gap: 10px;">
                <input type="text" id="phone-manual-title" class="text-input" placeholder="Or type song title" value="${esc(runtime.manualTitleDraft)}" autocomplete="off" />
                <input type="text" id="phone-manual-artist" class="text-input" placeholder="Artist name" value="${esc(runtime.manualArtistDraft)}" autocomplete="off" />
                <button type="submit" class="btn-secondary">Drop manual slip</button>
              </form>`
            : ""
        }

        <ul class="my-slips-list" style="margin-top: 18px;">
          ${mySlips
            .map(
              (s, i) => `
            <li class="my-slip-row">
              <div><strong>${esc(s.title)}</strong><span>${esc(s.artist)}${s.releaseYear ? ` (${s.releaseYear})` : ""}</span></div>
              <button type="button" class="btn-danger-link" data-phone-remove="${i}">Remove</button>
            </li>`
            )
            .join("")}
        </ul>
      </section>
    `;

    wirePhoneReconnect();
    document.getElementById("btn-phone-resync-slips")?.addEventListener("click", () => resyncPhoneSlipsToHost());
    const syncDraft = async () => {
      runtime.phoneSyncingSlips = true;
      savePhoneSession({ pin: runtime.phoneRoomPin, playerId: runtime.phonePlayerId, playerName: runtime.phonePlayerName, draftSlips: runtime.phoneDraftSlips });
      renderPhoneClient();
      try {
        const ack = await runtime.phoneClient.submitSlips(runtime.phoneDraftSlips);
        if (ack?.room) runtime.phoneRoomView = ack.room;
        runtime.phoneDisconnected = false;
        playSlipDrop();
      } catch (err) {
        showToast(err.message || "Could not sync slip with host — tap Re-sync.", "error");
      } finally {
        runtime.phoneSyncingSlips = false;
        if (isUserTypingInForm()) {
          updatePhoneSyncStatusInPlace(runtime.phoneRoomView);
        } else {
          renderPhoneClient();
        }
      }
    };

    const phoneSearchInp = document.getElementById("phone-search-input");

    const bindPhonePickButtons = () => {
      const liveWrap = document.getElementById("phone-search-results") || dom.main;
      liveWrap.querySelectorAll("[data-pick-track]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const t = runtime.searchResults[Number(btn.dataset.pickTrack)];
          if (!t) return;
          runtime.phoneDraftSlips.push(t);
          runtime.searchResults = [];
          runtime.searchDoneEmpty = false;
          runtime.searchError = "";
          runtime.searchQuery = "";
          await syncDraft();
        });
      });
    };

    const updatePhoneResultsInPlace = () => {
      const liveWrap = document.getElementById("phone-search-results");
      const liveBtn = document.getElementById("phone-search-btn");
      if (liveWrap) {
        liveWrap.innerHTML = renderSearchResultsHtml();
        bindPhonePickButtons();
      }
      if (liveBtn) liveBtn.textContent = runtime.searchLoading ? "..." : "Search";
    };

    const runPhoneSearch = async (q) => {
      const trimmed = String(q || "").trim();
      if (!trimmed) {
        runtime.searchResults = [];
        runtime.searchDoneEmpty = false;
        runtime.searchError = "";
        runtime.searchLoading = false;
        updatePhoneResultsInPlace();
        return;
      }
      const seq = ++runtime.searchSeq;
      runtime.searchLoading = true;
      runtime.searchDoneEmpty = false;
      runtime.searchError = "";
      updatePhoneResultsInPlace();
      try {
        const results = await searchTracksForPhone(trimmed);
        if (seq !== runtime.searchSeq) return;
        runtime.searchResults = results;
        runtime.searchDoneEmpty = results.length === 0;
      } catch {
        if (seq !== runtime.searchSeq) return;
        runtime.searchResults = [];
        runtime.searchError = "Search failed right now. Try again or type the song manually below.";
      } finally {
        if (seq !== runtime.searchSeq) return;
        runtime.searchLoading = false;
        updatePhoneResultsInPlace();
      }
    };

    document.getElementById("phone-search-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
      await runPhoneSearch(phoneSearchInp?.value || "");
    });

    phoneSearchInp?.addEventListener("input", () => {
      const val = phoneSearchInp.value;
      runtime.searchQuery = val;
      if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
      const trimmed = val.trim();
      if (!trimmed) {
        runtime.searchResults = [];
        runtime.searchDoneEmpty = false;
        runtime.searchError = "";
        runtime.searchLoading = false;
        updatePhoneResultsInPlace();
        return;
      }
      if (trimmed.length >= 2) {
        runtime.searchDebounceTimer = window.setTimeout(() => runPhoneSearch(trimmed), 320);
      }
    });

    phoneSearchInp?.addEventListener("paste", () => {
      window.setTimeout(() => {
        const val = phoneSearchInp.value.trim();
        if (parseYouTubeVideoId(val) || val.includes("open.spotify.com/track/") || val.startsWith("spotify:track:")) {
          if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
          runPhoneSearch(val);
        }
      }, 30);
    });

    bindPhonePickButtons();

    document.getElementById("phone-manual-title")?.addEventListener("input", (e) => {
      runtime.manualTitleDraft = e.target.value;
    });
    document.getElementById("phone-manual-artist")?.addEventListener("input", (e) => {
      runtime.manualArtistDraft = e.target.value;
    });
    document.getElementById("phone-manual-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = document.getElementById("phone-manual-title").value.trim();
      const artist = document.getElementById("phone-manual-artist").value.trim();
      if (!title || !artist) return;
      runtime.phoneDraftSlips.push({ title, artist });
      runtime.manualTitleDraft = "";
      runtime.manualArtistDraft = "";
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

  // Phone: Round Phase
  const round = room.currentRound;
  if (room.phase === "round" && round) {
    if (
      room.gameVariant === "prompt_showdown" ||
      room.gameVariant === "audio_twist" ||
      room.gameVariant === "music_bingo"
    ) {
      const handled = renderPhoneNewModeRound(room, runtime, {
        ...getNewModeHelpers(),
        reconnectBanner,
      });
      if (handled) return;
    }
    const isClassicMrwPhone = room.gameVariant === "mr_white" && room.mrWhiteStyle !== "theme_bring";
    const isPhoneEliminated = Boolean(isClassicMrwPhone && room.myMrWhiteEliminated);

    // 1) Mr. White Secret Song Card Discussion View (Classic 3-Group)
    if (round.subPhase === "mrwhite_discuss" || round.subPhase === "mrwhite_cards") {
      const clueRound = round.clueRound || 1;
      const aliveIds = Array.isArray(round.aliveIds) ? round.aliveIds : room.players.map((p) => p.id);
      const speakingOrder = Array.isArray(round.speakingOrder) ? round.speakingOrder : [];
      const mySpeakPos = speakingOrder.indexOf(runtime.phonePlayerId);
      const eliminatedList = Array.isArray(round.eliminated) ? round.eliminated : [];
      const threatsParts = [];
      if (round.remainingUndercovers > 0) threatsParts.push(`${round.remainingUndercovers} Undercover${round.remainingUndercovers === 1 ? "" : "s"}`);
      if (round.remainingMrWhites > 0) threatsParts.push(`${round.remainingMrWhites} Mr. White`);

      if (isPhoneEliminated) {
        dom.main.innerHTML = `
          <section class="surface-panel" style="max-width: 520px; margin: 0 auto;">
            ${reconnectBanner}
            <p class="small-note">Music Mr. White · Match ${round.roundNumber} · Clue Round ${clueRound}</p>
            <div class="mrwhite-role-card ${room.myMrWhiteRole === "mr_white" ? "is-impostor" : room.myMrWhiteRole === "undercover" ? "is-undercover" : ""}" style="margin-top: 12px;">
              <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:6px;">
                <span class="small-note" style="color: var(--text); font-weight: 600;">Eliminated</span>
                ${renderRoleBadgeHtml(room.myMrWhiteRole || "civilian")}
              </div>
              <h2 style="margin-bottom: 6px;">You're out of this match</h2>
              <p class="small-note" style="color: var(--text);">Stay quiet and don't give away any hints! Watch the remaining ${aliveIds.length} players battle it out.</p>
            </div>
            ${renderMrWhiteEliminatedListHtml(eliminatedList, room.players)}
          </section>
        `;
        wirePhoneReconnect();
        return;
      }

      const song = room.secretSong;
      const isBlank = Boolean(room.isMrWhite || !song);
      dom.main.innerHTML = `
        <section class="surface-panel" style="max-width: 520px; margin: 0 auto; text-align: center;">
          ${reconnectBanner}
          <p class="small-note">Music Mr. White · Match ${round.roundNumber} · Clue Round ${clueRound}</p>
          <h2>Your secret card</h2>

          <div class="mrw-status-strip" style="justify-content: center; margin-top: 10px;">
            ${mySpeakPos >= 0 ? `<span class="mrw-status-pill">You speak #${mySpeakPos + 1}</span>` : ""}
            <span class="mrw-status-pill">${aliveIds.length} alive</span>
            ${threatsParts.length > 0 ? `<span class="mrw-status-pill">Hidden: ${esc(threatsParts.join(" & "))}</span>` : ""}
          </div>

          ${
            runtime.phoneCardHidden
              ? `<div class="secret-song-cover" style="margin: 18px 0;">
                  <p class="small-note">Card hidden so nobody can peek.</p>
                </div>`
              : isBlank
                ? `<div class="mrwhite-role-card is-impostor" style="margin: 18px 0; text-align: left;">
                    <h3>You are MR. WHITE</h3>
                    <p class="small-note" style="color: var(--text);">You have NO song! Listen carefully to everyone's clues, say something convincing, and figure out the Civilians' song.</p>
                  </div>`
                : `<article class="paper-slip" style="margin: 18px 0; text-align: left;">
                    <div class="paper-slip-top">
                      <div class="slip-vinyl-placeholder" aria-hidden="true"></div>
                      <div class="slip-meta">
                        <div class="slip-title">${esc(song?.title || "Secret Song")}</div>
                        <div class="slip-artist">${esc(song?.artist || "")}</div>
                      </div>
                    </div>
                    ${buildSongLookupLinksHtml(song)}
                  </article>`
          }

          <button type="button" class="btn-secondary btn-block" id="btn-toggle-hide-card">
            ${runtime.phoneCardHidden ? "Show my secret card" : "Hide card from neighbors"}
          </button>
          <p class="small-note" style="margin-top: 14px;">Say one word or short clue about your song without naming it. Voting opens here as soon as Clue Round ${clueRound} ends.</p>
          ${eliminatedList.length > 0 ? `<div style="text-align: left;">${renderMrWhiteEliminatedListHtml(eliminatedList, room.players)}</div>` : ""}
        </section>
      `;
      wirePhoneReconnect();
      document.getElementById("btn-toggle-hide-card").addEventListener("click", () => {
        runtime.phoneCardHidden = !runtime.phoneCardHidden;
        renderPhoneClient();
      });
      return;
    }

    // 1b) Mr. White Tie Screen
    if (round.subPhase === "mrwhite_tie") {
      const tiedNames = (round.tieCandidates || [])
        .map((id) => room.players.find((p) => p.id === id)?.name)
        .filter(Boolean)
        .join(" & ");
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Music Mr. White · Clue Round ${round.clueRound || 1}</p>
          <h1>It's a tie!</h1>
          <p><strong>${esc(tiedNames || "Players")}</strong> tied for the most votes. Watch the host screen for the tie-breaker revote!</p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    // 1c) Mr. White Elimination & Role Reveal (+ Last-Chance Guess on Mr. White's phone!)
    if (round.subPhase === "mrwhite_eliminated") {
      const clueRound = round.clueRound || 1;
      const isPendingMe = Boolean(round.pendingMrWhiteGuessId && round.pendingMrWhiteGuessId === runtime.phonePlayerId);
      const roleClass =
        round.lastEliminatedRole === "mr_white"
          ? "is-impostor"
          : round.lastEliminatedRole === "undercover"
            ? "is-undercover"
            : "";

      dom.main.innerHTML = `
        <section class="surface-panel" style="max-width: 540px; margin: 0 auto;">
          ${reconnectBanner}
          <p class="small-note">Music Mr. White · End of Clue Round ${clueRound}</p>
          ${
            round.lastEliminatedSkipped
              ? `<div class="mrwhite-role-card is-tie" style="margin-top: 12px;">
                  <h2>Tie vote — nobody was eliminated!</h2>
                  <p class="small-note" style="color: var(--text);">Everyone stays alive. Get ready for Clue Round ${clueRound + 1}!</p>
                </div>`
              : `<div class="mrwhite-role-card ${roleClass}" style="margin-top: 12px;">
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:6px;">
                    <span class="small-note" style="color: var(--text); font-weight: 600;">Eliminated</span>
                    ${renderRoleBadgeHtml(round.lastEliminatedRole || "civilian")}
                  </div>
                  <h2 style="margin-bottom: 6px;">${esc(round.lastEliminatedName || "Player")} was ${esc(getMrWhiteRoleLabel(round.lastEliminatedRole || "civilian"))}!</h2>
                  <p class="small-note" style="color: var(--text);">
                    ${
                      isPendingMe
                        ? "You still have ONE last chance! Guess the Civilians' song title below to steal the win!"
                        : round.pendingMrWhiteGuessId
                          ? `${esc(round.pendingMrWhiteGuessName || "Mr. White")} is taking their last-chance guess at the Civilians' song...`
                          : `Get ready for Clue Round ${clueRound + 1}!`
                    }
                  </p>
                </div>`
          }

          ${
            isPendingMe
              ? `<form id="phone-mrw-guess-form" style="display: flex; flex-direction: column; gap: 10px; margin-top: 14px;">
                  <label for="phone-mrw-guess-input" class="small-note">Guess the Civilians' song title</label>
                  <input type="text" id="phone-mrw-guess-input" class="text-input" placeholder="e.g. Dancing Queen" value="${esc(runtime.phoneGuessDraft || round.mrWhiteGuessText || "")}" maxlength="120" autocomplete="off" required />
                  <button type="submit" class="btn-primary btn-block">Submit last-chance guess</button>
                </form>
                ${
                  round.mrWhiteGuessText
                    ? `<p class="small-note" style="margin-top: 10px; text-align: center;">Sent guess: <strong>"${esc(round.mrWhiteGuessText)}"</strong> — waiting for host confirmation.</p>`
                    : ""
                }`
              : ""
          }
        </section>
      `;

      wirePhoneReconnect();
      document.getElementById("phone-mrw-guess-input")?.addEventListener("input", (e) => {
        runtime.phoneGuessDraft = e.target.value;
      });
      document.getElementById("phone-mrw-guess-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const val = document.getElementById("phone-mrw-guess-input")?.value.trim() || "";
        if (!val) return;
        try {
          runtime.phoneGuessDraft = val;
          await runtime.phoneClient.submitMrWhiteGuess(val);
          playVoteLock();
          showToast("Last-chance guess sent!", "success");
        } catch (err) {
          showToast(err.message || "Could not send guess.", "error");
        }
      });
      return;
    }

    // 2) Mr. White Theme-Bring Listening
    if (round.subPhase === "mrwhite_listen") {
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Music Mr. White · Listening (${(round.listenIndex || 0) + 1} of ${round.totalRounds})</p>
          <h2>${esc(round.title)}</h2>
          <p>${esc(round.artist)} · Brought by <strong>${esc(round.ownerName || "Player")}</strong></p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    // 3) Reveal Screen
    if (round.revealed) {
      if (room.gameVariant === "mr_white") {
        if (isClassicMrwPhone) {
          const winnerTitles = {
            civilians: "Civilians win!",
            undercovers: "Undercovers win!",
            mr_white: "Mr. White wins!",
            infiltrators: "Undercovers & Mr. White win!",
          };
          const didIWin = Array.isArray(round.winnerIds) && round.winnerIds.includes(runtime.phonePlayerId);
          const myRole = round.allRoles?.[runtime.phonePlayerId] || room.myMrWhiteRole || "civilian";
          dom.main.innerHTML = `
            <section class="surface-panel" style="max-width: 540px; margin: 0 auto; text-align: center;">
              ${reconnectBanner}
              <p class="small-note">Music Mr. White · Match ${round.roundNumber} Complete</p>
              <div class="mrwhite-role-card ${didIWin ? "" : "is-impostor"}" style="margin-top: 12px;">
                <h1 style="font-size: var(--text-heading); margin-bottom: 6px;">${esc(winnerTitles[round.winnerTeam] || "Match over!")}</h1>
                <p class="small-note" style="color: var(--text);">${esc(round.winnerReason || "")}</p>
              </div>
              <p class="small-note" style="margin-bottom: 12px;">
                Your role: ${renderRoleBadgeHtml(myRole)} · ${didIWin ? "<strong>You won!</strong>" : "Better luck next match"}
              </p>
              ${
                round.civilianSong
                  ? `<p class="small-note">Civilians' song: <strong>${esc(round.civilianSong.title)}</strong> (${esc(round.civilianSong.artist)})</p>`
                  : ""
              }
              ${
                round.undercoverSong
                  ? `<p class="small-note" style="margin-top: 4px;">Undercovers' song: <strong>${esc(round.undercoverSong.title)}</strong> (${esc(round.undercoverSong.artist)})</p>`
                  : ""
              }
              <p class="small-note" style="margin-top: 14px;">Your total score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></p>
            </section>
          `;
          wirePhoneReconnect();
          return;
        }

        dom.main.innerHTML = `
          <section class="handoff-stage">
            ${reconnectBanner}
            <p class="small-note">Music Mr. White Reveal</p>
            <h1>${esc(round.mrWhiteName || "Mr. White")}</h1>
            <p>${round.caughtMrWhite ? "The club caught Mr. White!" : `${esc(round.accusedName)} was innocent! Mr. White escaped!`}</p>
            ${
              round.civilianSong
                ? `<p class="small-note">Club song: <strong>${esc(round.civilianSong.title)}</strong>${round.impostorSong ? ` · Twin song: <strong>${esc(round.impostorSong.title)}</strong>` : ""}</p>`
                : round.mrWhiteTheme
                  ? `<p class="small-note">Secret theme: <strong>${esc(round.mrWhiteTheme)}</strong></p>`
                  : ""
            }
            <p class="small-note">Your score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></p>
          </section>
        `;
        wirePhoneReconnect();
        return;
      }

      // Keep phones from spoiling during the host's brief suspense drumroll!
      if (round.revealStage === "suspense") {
        dom.main.innerHTML = `
          <section class="handoff-stage">
            ${reconnectBanner}
            <p class="small-note">Round ${round.roundNumber} reveal</p>
            <div class="reveal-mystery-orb" style="margin: 14px auto;" aria-hidden="true">?</div>
            <h1>Watch the main screen!</h1>
            <p>${room.gameVariant === "hitster" ? "Checking the release year..." : "Revealing who put this song in the pot..."}</p>
          </section>
        `;
        wirePhoneReconnect();
        return;
      }

      const delta = round.myTotalDelta ?? 0;
      const bonusBadges = [];
      if (room.gameVariant === "hitster") {
        if (room.hitsterStyle === "timeline") {
          bonusBadges.push(round.myTimelinePlaced ? "Card added to your timeline (+2)" : "Missed timeline slot");
        }
        if (round.myArtistMatched && round.myTitleMatched) {
          bonusBadges.push(`Artist & Title bonus (+2${round.myEarnedChip ? " & +1 chip!" : ""})`);
        } else if (round.myArtistMatched) {
          bonusBadges.push("Artist bonus (+1)");
        } else if (round.myTitleMatched) {
          bonusBadges.push("Title bonus (+1)");
        }
        if (round.mySpeedBonus) bonusBadges.push("Fast Finger (+1)");
      } else {
        if (round.isMySong) {
          bonusBadges.push(round.sneakyBonusEarned ? "Your song — sneaky pick bonus (+1)!" : "That was your song!");
        } else if (round.myGuessCorrect) {
          bonusBadges.push("You nailed it!");
        } else if (room.myVote) {
          bonusBadges.push("Not quite this time");
        }
      }
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Round ${round.roundNumber} reveal${round.releaseYear ? ` · ${round.releaseYear}` : ""}</p>
          <h1>${esc(room.gameVariant === "hitster" ? String(round.releaseYear || round.title) : round.ownerName || round.title)}</h1>
          <p><strong>${esc(round.title)}</strong> by ${esc(round.artist)}</p>
          ${bonusBadges.length > 0 ? `<p class="small-note" style="color: ${delta > 0 || round.myGuessCorrect ? "var(--accent)" : "var(--text-muted)"}; font-weight: 600;">${esc(bonusBadges.join(" · "))}</p>` : ""}
          <p class="small-note">Round: <strong>${delta >= 0 ? `+${delta}` : delta}</strong> · Total score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong>${room.gameVariant === "hitster" && room.hitsterStyle === "timeline" ? ` · Timeline: <strong>${Math.max(0, (room.myTimeline?.length || 1) - 1)}</strong> cards` : ""}</p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    // 4) Active Voting / Timeline Placement Screen!
    const isMrWhiteVote = round.subPhase === "mrwhite_vote";
    if (isMrWhiteVote && isPhoneEliminated) {
      const aliveCount = Array.isArray(round.aliveIds) ? round.aliveIds.length : room.players.length;
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Music Mr. White · Clue Round ${round.clueRound || 1} Vote</p>
          <h1>Eliminated players can't vote</h1>
          <p>Watch the remaining players decide who gets voted out (${room.voteCount || 0} of ${aliveCount} alive votes locked in).</p>
        </section>
      `;
      wirePhoneReconnect();
      return;
    }

    const roundKey = `${room.gameVariant}_${round.roundNumber}_${round.clueRound || 1}_${round.revoteCount || 0}_${round.subPhase}`;
    const yearMin = Number(room.hitsterYearMin) || 1960;
    const yearMax = Number(room.hitsterYearMax) || 2026;
    const defaultYear = Math.max(yearMin, Math.min(yearMax, Number(room.hitsterAnchorYear) || Math.round((yearMin + yearMax) / 2)));

    if (runtime.phoneVoteDraft.roundKey !== roundKey) {
      runtime.phoneVoteDraft = {
        guessedPlayerId: room.myVote && room.myVote !== "hitster_locked" ? room.myVote : "",
        yearGuess: room.myVoteMeta?.yearGuess || defaultYear,
        timelineSlot: room.myVoteMeta?.timelineSlot ?? null,
        artistGuess: room.myVoteMeta?.artistGuess || "",
        titleGuess: room.myVoteMeta?.titleGuess || "",
        doubleDown: Boolean(room.myVoteMeta?.doubleDown),
        roundKey,
      };
    }

    const draft = runtime.phoneVoteDraft;
    const isHitster = !isMrWhiteVote && room.gameVariant === "hitster";
    const showWhoGrid = isMrWhiteVote || room.gameVariant === "guilty_pot" || (isHitster && room.hitsterSource === "players" && room.hitsterAlsoGuessOwner);
    const chipsLeft = room.myChips ?? 0;
    const timeline = room.myTimeline || createStarterTimeline(room.hitsterAnchorYear || 2000);
    const slots = getTimelineSlots(timeline);

    // Filter voting targets for Classic 3-Group Mr. White (alive players only, exclude self, restrict to tieCandidates during revote)
    const isMrwRevote = isClassicMrwPhone && isMrWhiteVote && Array.isArray(round.tieCandidates) && round.tieCandidates.length > 0;
    let voteCandidates = room.players;
    if (isClassicMrwPhone && isMrWhiteVote) {
      const aliveSet = new Set(round.aliveIds || []);
      const baseIds = isMrwRevote
        ? round.tieCandidates.filter((id) => aliveSet.has(id))
        : [...aliveSet];
      const filtered = room.players.filter((p) => baseIds.includes(p.id) && p.id !== runtime.phonePlayerId);
      voteCandidates = filtered.length > 0 ? filtered : room.players.filter((p) => baseIds.includes(p.id));
    }

    const canLock = isHitster
      ? room.hitsterStyle === "timeline"
        ? draft.timelineSlot !== null
        : Boolean(draft.yearGuess)
      : Boolean(draft.guessedPlayerId);

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        ${renderBlitzBarHtml(room.timerSeconds, room.roundStartedAt)}
        <p class="small-note">${
          isMrWhiteVote
            ? isClassicMrwPhone
              ? `Music Mr. White · Match ${round.roundNumber} · Clue Round ${round.clueRound || 1}${isMrwRevote ? " (Tie Revote)" : ""}`
              : `Music Mr. White · Round ${round.roundNumber}`
            : `${isHitster && room.hitsterDeckLabel ? `${esc(room.hitsterDeckLabel)} · ` : ""}Round ${round.roundNumber} of ${round.totalRounds}`
        }</p>
        <h2>${
          isMrWhiteVote
            ? isClassicMrwPhone
              ? isMrwRevote
                ? "Tie-breaker revote — vote one out!"
                : "Who do you vote to eliminate?"
              : "Who is Mr. White?"
            : isHitster
              ? room.hitsterStyle === "timeline"
                ? "Place on your Hitster timeline"
                : "Guess the release year"
              : esc(round.title)
        }</h2>
        ${!isMrWhiteVote && !isHitster ? `<p class="small-note" style="margin-bottom: 12px;">${esc(round.artist)}</p>` : ""}

        ${
          showWhoGrid
            ? `${isMrwRevote ? `<div class="notice-banner" style="margin-bottom: 12px;">Revote between tied players only.</div>` : ""}
              <div class="suspect-grid">
                ${voteCandidates
                  .map(
                    (p) => `
                  <button type="button" class="suspect-btn ${draft.guessedPlayerId === p.id ? "is-selected" : ""}" data-phone-pick="${esc(p.id)}">
                    <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                    <span class="player-name">${esc(p.name)}</span>
                  </button>`
                  )
                  .join("")}
              </div>`
            : ""
        }

        ${
          isHitster && room.hitsterStyle === "year"
            ? `<div class="hitster-panel" style="border-top: none; padding-top: 4px;">
                <div class="year-slider-row">
                  <input type="range" class="year-range" id="phone-year-slider" min="${yearMin}" max="${yearMax}" value="${esc(draft.yearGuess || defaultYear)}" />
                  <span class="year-readout" id="phone-year-readout">${esc(draft.yearGuess || defaultYear)}</span>
                </div>
                <div style="display: flex; justify-content: space-between; font-size: var(--text-sm); color: var(--text-muted); margin-top: 4px;">
                  <span>${yearMin}</span>
                  <span>${yearMax}</span>
                </div>
              </div>`
            : ""
        }

        ${
          isHitster && room.hitsterStyle === "timeline"
            ? `<div class="hitster-panel" style="border-top: none; padding-top: 4px;">
                <p class="small-note">Tap the slot where this song belongs chronologically (+2 pts${room.hitsterYearGrace ? " · ±1 yr grace" : ""}):</p>
                <div class="timeline-strip">
                  ${slots
                    .map((slot, idx) => {
                      const cardHtml =
                        idx < timeline.length
                          ? `<div class="timeline-card ${timeline[idx].isAnchor ? "is-anchor" : ""}"><span class="timeline-card-year">${timeline[idx].year}</span><span class="timeline-card-title">${esc(timeline[idx].title)}</span></div>`
                          : "";
                      return `
                        <button type="button" class="timeline-slot-btn ${draft.timelineSlot === slot.index ? "is-selected" : ""}" data-phone-slot="${slot.index}">+ ${esc(slot.label)}</button>
                        ${cardHtml}
                      `;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }

        ${
          isHitster && room.hitsterBonusGuessEnabled
            ? `<div class="hitster-bonus-box">
                <p class="small-note" style="margin-bottom: 8px;">Optional bonus: name the Artist (+1) or Song (+1) — nail both for +1 Double Down chip!</p>
                <div class="voter-bonus-row">
                  <input type="text" class="text-input" id="phone-artist-guess" placeholder="Artist (optional)" value="${esc(draft.artistGuess || "")}" autocomplete="off" />
                  <input type="text" class="text-input" id="phone-title-guess" placeholder="Song title (optional)" value="${esc(draft.titleGuess || "")}" autocomplete="off" />
                </div>
              </div>`
            : ""
        }

        ${
          room.doubleDownEnabled && !isClassicMrwPhone
            ? `<div style="margin-top: 14px;">
                <button type="button" class="double-down-btn ${draft.doubleDown ? "is-armed" : ""}" id="btn-phone-doubledown" ${chipsLeft <= 0 ? "disabled" : ""}>
                  ${draft.doubleDown ? "Double Down ARMED (+bonus / -1)" : `Double Down (${chipsLeft} left)`}
                </button>
              </div>`
            : ""
        }

        <div style="margin-top: 18px;">
          <button type="button" class="btn-primary btn-block" id="btn-phone-lock-vote" ${canLock ? "" : "disabled"}>
            ${room.myVote ? "Update locked vote" : isClassicMrwPhone ? "Lock in vote" : "Lock in answer"}
          </button>
        </div>
        ${room.myVote ? `<p class="small-note" style="margin-top: 10px; color: var(--accent); text-align: center;">Vote locked in! Waiting for the tally.</p>` : ""}
      </section>
    `;

    wirePhoneReconnect();

    dom.main.querySelectorAll("[data-phone-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.guessedPlayerId = btn.dataset.phonePick;
        renderPhoneClient();
      });
    });
    document.getElementById("btn-phone-doubledown")?.addEventListener("click", () => {
      draft.doubleDown = !draft.doubleDown;
      renderPhoneClient();
    });
    document.getElementById("phone-artist-guess")?.addEventListener("input", (e) => {
      draft.artistGuess = e.target.value;
    });
    document.getElementById("phone-title-guess")?.addEventListener("input", (e) => {
      draft.titleGuess = e.target.value;
    });
    const phoneSlider = document.getElementById("phone-year-slider");
    if (phoneSlider) {
      phoneSlider.addEventListener("input", (e) => {
        draft.yearGuess = Number(e.target.value);
        const out = document.getElementById("phone-year-readout");
        if (out) out.textContent = e.target.value;
      });
    }
    dom.main.querySelectorAll("[data-phone-slot]").forEach((btn) => {
      btn.addEventListener("click", () => {
        draft.timelineSlot = Number(btn.dataset.phoneSlot);
        renderPhoneClient();
      });
    });
    document.getElementById("btn-phone-lock-vote")?.addEventListener("click", async () => {
      if (!canLock) return;
      try {
        const payload = {
          guessedPlayerId: showWhoGrid ? draft.guessedPlayerId : "",
          yearGuess: isHitster && room.hitsterStyle === "year" ? draft.yearGuess : null,
          timelineSlot: isHitster && room.hitsterStyle === "timeline" ? draft.timelineSlot : null,
          artistGuess: isHitster && room.hitsterBonusGuessEnabled ? String(draft.artistGuess || "").trim() : "",
          titleGuess: isHitster && room.hitsterBonusGuessEnabled ? String(draft.titleGuess || "").trim() : "",
          doubleDown: Boolean(draft.doubleDown),
        };
        await runtime.phoneClient.submitVote(payload);
        room.myVote = payload.guessedPlayerId || "hitster_locked";
        room.myVoteMeta = payload;
        playVoteLock();
        renderPhoneClient();
      } catch (err) {
        showToast(err.message || "Could not send answer.", "error");
      }
    });
    return;
  }

  if (room.phase === "finished") {
    syncPhoneMatchStatsIfSignedIn(room);
  }

  dom.main.innerHTML = `
    <section class="handoff-stage">
      ${reconnectBanner}
      <h2>${room.phase === "finished" ? "Game complete!" : "Get ready!"}</h2>
      <p>${room.phase === "finished" ? `Check the host screen for the final podium! Your final score: ${room.scores?.[runtime.phonePlayerId] || 0}.` : "Watch the host screen as Round 1 begins."}</p>
    </section>
  `;
  wirePhoneReconnect();
}

/* ==========================================================================
   Shared Accounts & Cross-Platform Stats Modal (Guilty Tracker + Party Hub)
   ========================================================================== */

const ACCOUNT_MODE_LABELS = {
  guilty_pot: "Guilty Pot",
  hitster: "Hitster",
  mr_white: "Mr. White",
  prompt_showdown: "Prompt Showdown",
  audio_twist: "Audio Twist",
  music_bingo: "Music Bingo",
};

const accountUiState = {
  authTab: "register", // register | login
  profileTab: "stats", // stats | history | edit
  selectedColor: PLAYER_COLORS[0] || "#1ED760",
  lastSyncCode: "",
  profileData: null,
  history: [],
  loading: false,
  error: "",
  lastSyncedMatchKey: "",
};

function updateAccountHeaderUi() {
  if (!dom.btnOpenAccount || !dom.accountTriggerLabel || !dom.accountAvatarDot) return;
  const session = loadStoredSession();
  if (session?.user) {
    dom.btnOpenAccount.classList.add("is-signed-in");
    dom.accountTriggerLabel.textContent = session.user.displayName || "Account";
    dom.accountAvatarDot.style.backgroundColor = session.user.avatarColor || "var(--accent)";
  } else {
    dom.btnOpenAccount.classList.remove("is-signed-in");
    dom.accountTriggerLabel.textContent = "Sign in";
    dom.accountAvatarDot.style.backgroundColor = "";
  }
}

function openAccountModal() {
  if (!dom.accountModal || !dom.accountModalBody) return;
  accountUiState.error = "";
  dom.accountModal.classList.remove("hidden");
  renderAccountModal();

  const session = loadStoredSession();
  if (session?.user && isAccountsConfigured()) {
    refreshAccountProfileData();
  }
}

function closeAccountModal() {
  if (!dom.accountModal) return;
  dom.accountModal.classList.add("hidden");
}

async function refreshAccountProfileData() {
  accountUiState.loading = true;
  renderAccountModal();
  const [profileRes, historyRes] = await Promise.all([fetchProfile(), fetchMatchHistory(15)]);
  accountUiState.loading = false;
  if (profileRes.ok) {
    accountUiState.profileData = profileRes;
    accountUiState.selectedColor = profileRes.user?.avatarColor || PLAYER_COLORS[0];
    accountUiState.error = "";
  } else if (profileRes.code !== "signed_out") {
    accountUiState.error = profileRes.error || "Could not load account profile.";
  }
  if (historyRes.ok && Array.isArray(historyRes.history)) {
    accountUiState.history = historyRes.history;
  }
  updateAccountHeaderUi();
  renderAccountModal();
}

function formatModeLabel(modeKey) {
  if (ACCOUNT_MODE_LABELS[modeKey]) return ACCOUNT_MODE_LABELS[modeKey];
  return String(modeKey || "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatRelativeDate(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return "";
  try {
    return new Date(n).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function buildCurrentMatchKey() {
  const baseId = state.roomCode || "local";
  const roundPart = state.roundStartedAt || (state.roundHistory?.length || 0);
  const playersSig = (state.players || []).map((p) => p.id).sort().join(",").slice(0, 24);
  return `gt_${baseId}_${state.gameVariant || "game"}_${roundPart}_${playersSig}`.slice(0, 96);
}

async function syncHostMatchStatsIfSignedIn() {
  const session = loadStoredSession();
  if (!session?.user || !isAccountsConfigured()) return;
  const matchKey = buildCurrentMatchKey();
  if (accountUiState.lastSyncedMatchKey === matchKey) return;

  const board = getDetailedLeaderboard(state);
  if (!board.length) return;

  const targetName = String(session.user.displayName || "").trim().toLowerCase();
  const matchedIndex = board.findIndex((p) => String(p.name || "").trim().toLowerCase() === targetName);
  const placement = matchedIndex >= 0 ? matchedIndex + 1 : 1;
  const score = matchedIndex >= 0 ? Math.max(0, Number(board[matchedIndex].score) || 0) : 0;

  if (matchedIndex < 0) return;

  accountUiState.lastSyncedMatchKey = matchKey;
  const res = await recordMatch({
    matchKey,
    platform: "guilty_tracker",
    gameMode: state.gameVariant || "guilty_pot",
    playerCount: board.length,
    score,
    placement,
  });
  if (res.ok && !res.alreadyRecorded && !res.skipped) {
    showToast("Match stats saved to your account!", "success");
  }
}

async function syncPhoneMatchStatsIfSignedIn(room) {
  const session = loadStoredSession();
  if (!session?.user || !isAccountsConfigured() || !room || !runtime.phonePlayerId) return;

  const players = Array.isArray(room.players) ? room.players : [];
  if (!players.length) return;
  const matchKey = `gt_${room.roomCode || "room"}_${room.gameVariant || "game"}_${room.roundHistory?.length || players.length}`.slice(0, 96);
  if (accountUiState.lastSyncedMatchKey === matchKey) return;

  const sorted = [...players]
    .map((p) => ({ id: p.id, score: Math.max(0, Number(room.scores?.[p.id]) || 0) }))
    .sort((a, b) => b.score - a.score);
  const idx = sorted.findIndex((p) => p.id === runtime.phonePlayerId);
  if (idx < 0) return;

  accountUiState.lastSyncedMatchKey = matchKey;
  const res = await recordMatch({
    matchKey,
    platform: "guilty_tracker",
    gameMode: room.gameVariant || "guilty_pot",
    playerCount: sorted.length,
    score: sorted[idx].score,
    placement: idx + 1,
  });
  if (res.ok && !res.alreadyRecorded && !res.skipped) {
    showToast("Match stats saved to your account!", "success");
  }
}

function renderAccountModal() {
  if (!dom.accountModalBody) return;
  const session = loadStoredSession();
  const configured = isAccountsConfigured();
  const apiUrl = getAccountsApiUrl();

  const noticeHtml = !configured
    ? `<div class="account-notice">
        <strong>Setup needed:</strong> Deploy <code>party-accounts-api</code> to Cloudflare Workers + D1 and set <code>ACCOUNTS_API_URL</code> in <code>js/accounts-client.js</code>.
      </div>`
    : "";

  const errorHtml = accountUiState.error
    ? `<div class="account-notice">${esc(accountUiState.error)}</div>`
    : "";

  const syncCodeBannerHtml = accountUiState.lastSyncCode
    ? `<div class="account-sync-banner">
        <span class="small-note"><strong>Save your Sync Code!</strong> Use it to sign in on your phone and on Party Hub Games. It is only shown once.</span>
        <div class="account-sync-code" id="account-sync-code-value">${esc(accountUiState.lastSyncCode)}</div>
        <div class="account-actions-row">
          <button type="button" class="btn-secondary" id="btn-copy-sync-code">Copy Sync Code</button>
          <button type="button" class="btn-secondary" id="btn-dismiss-sync-code">I saved it</button>
        </div>
      </div>`
    : "";

  if (!session?.user) {
    const colorSwatches = PLAYER_COLORS.slice(0, 8)
      .map(
        (color) =>
          `<button type="button" class="account-color-swatch ${accountUiState.selectedColor === color ? "is-selected" : ""}" data-account-color="${esc(color)}" style="background-color:${esc(color)};" aria-label="Choose color ${esc(color)}"></button>`
      )
      .join("");

    dom.accountModalBody.innerHTML = `
      ${noticeHtml}
      ${errorHtml}
      <p class="small-note" style="margin-bottom:12px;">
        One free account syncs your stats across <strong>Guilty Tracker</strong> and <strong>Party Hub Games</strong>. Guests can always play without signing in.
      </p>
      ${
        isGoogleAuthConfigured()
          ? `<div style="margin-bottom:14px;">
              <div id="google-signin-btn" style="display:flex;justify-content:center;"></div>
              <p class="small-note" style="text-align:center;margin-top:8px;opacity:0.75;">or use a guest Sync Code below</p>
            </div>`
          : `<div class="account-notice" style="margin-bottom:14px;">
              <strong>Google Sign-In ready:</strong> Set <code>GOOGLE_CLIENT_ID</code> in <code>js/accounts-client.js</code> and <code>party-accounts-api/wrangler.jsonc</code> to enable the Google button.
            </div>`
      }
      <div class="account-tabs">
        <button type="button" class="account-tab ${accountUiState.authTab === "register" ? "is-active" : ""}" data-auth-tab="register">Create profile</button>
        <button type="button" class="account-tab ${accountUiState.authTab === "login" ? "is-active" : ""}" data-auth-tab="login">Use Sync Code</button>
      </div>
      ${
        accountUiState.authTab === "register"
          ? `<form class="account-form" id="account-register-form">
              <div class="account-field">
                <label for="account-name-input">Display name</label>
                <input id="account-name-input" type="text" maxlength="28" placeholder="Your club name" required />
              </div>
              <div class="account-field">
                <label>Avatar color</label>
                <div class="account-color-row">${colorSwatches}</div>
              </div>
              <button type="submit" class="btn-primary" ${accountUiState.loading ? "disabled" : ""}>
                ${accountUiState.loading ? "Creating..." : "Create free profile"}
              </button>
            </form>`
          : `<form class="account-form" id="account-login-form">
              <div class="account-field">
                <label for="account-sync-input">Sync Code</label>
                <input id="account-sync-input" type="text" maxlength="20" placeholder="GP-XXXX-XXXX-XXXX" required />
              </div>
              <button type="submit" class="btn-primary" ${accountUiState.loading ? "disabled" : ""}>
                ${accountUiState.loading ? "Signing in..." : "Sign in"}
              </button>
            </form>`
      }
      ${apiUrl ? `<p class="small-note" style="margin-top:12px;opacity:0.7;">Connected to: ${esc(apiUrl)}</p>` : ""}
    `;
    wireAccountModalEvents();
    return;
  }

  const user = accountUiState.profileData?.user || session.user;
  const summary = accountUiState.profileData?.summary || {
    totalGames: 0,
    totalWins: 0,
    winRate: 0,
    totalPoints: 0,
  };
  const platforms = accountUiState.profileData?.platforms || {
    guilty_tracker: { gamesPlayed: 0, wins: 0, totalPoints: 0, modes: {} },
    party_hub: { gamesPlayed: 0, wins: 0, totalPoints: 0, modes: {} },
  };

  const renderPlatformCard = (label, data) => {
    const modeEntries = Object.entries(data?.modes || {});
    return `
      <div class="account-platform-card">
        <div class="account-platform-head">
          <strong>${esc(label)}</strong>
          <span class="small-note">${data?.wins || 0}W · ${data?.gamesPlayed || 0}G · ${data?.totalPoints || 0} pts</span>
        </div>
        ${
          modeEntries.length
            ? `<div class="account-mode-list">
                ${modeEntries
                  .map(
                    ([modeKey, m]) =>
                      `<div class="account-mode-row">
                        <span>${esc(formatModeLabel(modeKey))}</span>
                        <span>${m.wins}W / ${m.gamesPlayed}G · Best ${m.bestScore}</span>
                      </div>`
                  )
                  .join("")}
              </div>`
            : `<p class="small-note">No matches recorded yet.</p>`
        }
      </div>
    `;
  };

  const editSwatches = PLAYER_COLORS.slice(0, 8)
    .map(
      (color) =>
        `<button type="button" class="account-color-swatch ${accountUiState.selectedColor === color ? "is-selected" : ""}" data-account-color="${esc(color)}" style="background-color:${esc(color)};" aria-label="Choose color ${esc(color)}"></button>`
    )
    .join("");

  let tabContent = "";
  if (accountUiState.profileTab === "history") {
    tabContent = accountUiState.history.length
      ? `<div class="account-history-list">
          ${accountUiState.history
            .map(
              (h) => `<div class="account-history-row">
                <div>
                  <strong>${esc(formatModeLabel(h.gameMode))}</strong>
                  <span class="small-note"> · ${h.platform === "party_hub" ? "Party Hub" : "Guilty Tracker"} · ${esc(formatRelativeDate(h.playedAt))}</span>
                </div>
                <span>#${h.placement} · ${h.score} pts</span>
              </div>`
            )
            .join("")}
        </div>`
      : `<p class="small-note">Finish a game while signed in to see your match history here.</p>`;
  } else if (accountUiState.profileTab === "edit") {
    tabContent = `
      <form class="account-form" id="account-edit-form">
        <div class="account-field">
          <label for="account-edit-name">Display name</label>
          <input id="account-edit-name" type="text" maxlength="28" value="${esc(user.displayName || "")}" required />
        </div>
        <div class="account-field">
          <label>Avatar color</label>
          <div class="account-color-row">${editSwatches}</div>
        </div>
        <button type="submit" class="btn-primary" ${accountUiState.loading ? "disabled" : ""}>Save changes</button>
      </form>
    `;
  } else {
    tabContent = `
      <div class="account-stats-grid">
        <div class="account-stat-card"><strong>${summary.totalGames}</strong><span>Games</span></div>
        <div class="account-stat-card"><strong>${summary.totalWins}</strong><span>Wins (${summary.winRate}%)</span></div>
        <div class="account-stat-card"><strong>${summary.totalPoints}</strong><span>Points</span></div>
      </div>
      ${renderPlatformCard("Guilty Tracker", platforms.guilty_tracker)}
      ${renderPlatformCard("Party Hub Games", platforms.party_hub)}
    `;
  }

  dom.accountModalBody.innerHTML = `
    ${noticeHtml}
    ${errorHtml}
    ${syncCodeBannerHtml}
    <div class="account-profile-head">
      <div class="account-avatar-badge" style="background-color:${esc(user.avatarColor || "#1ED760")};">${esc(getInitials(user.displayName || "?"))}</div>
      <div class="account-profile-meta">
        <strong>${esc(user.displayName || "Player")}</strong>
        <span class="small-note">Synced across Guilty Tracker &amp; Party Hub</span>
      </div>
      <button type="button" class="btn-secondary" id="btn-account-logout">Sign out</button>
    </div>
    <div class="account-tabs" style="grid-template-columns: repeat(3, 1fr);">
      <button type="button" class="account-tab ${accountUiState.profileTab === "stats" ? "is-active" : ""}" data-profile-tab="stats">Stats</button>
      <button type="button" class="account-tab ${accountUiState.profileTab === "history" ? "is-active" : ""}" data-profile-tab="history">History</button>
      <button type="button" class="account-tab ${accountUiState.profileTab === "edit" ? "is-active" : ""}" data-profile-tab="edit">Profile</button>
    </div>
    ${accountUiState.loading ? `<p class="small-note">Syncing stats…</p>` : tabContent}
  `;

  wireAccountModalEvents();
}

function initGoogleSignInButton() {
  const container = document.getElementById("google-signin-btn");
  if (!container) return;
  const clientId = getGoogleClientId();
  if (!clientId) return;

  const tryRender = (attemptsLeft = 10) => {
    if (window.google?.accounts?.id) {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async (response) => {
          if (!response?.credential) return;
          accountUiState.loading = true;
          accountUiState.error = "";
          renderAccountModal();

          const res = await loginWithGoogle({
            credential: response.credential,
            platform: "guilty_tracker",
          });
          accountUiState.loading = false;
          if (!res.ok) {
            accountUiState.error = res.error || "Could not sign in with Google.";
            renderAccountModal();
            return;
          }
          accountUiState.lastSyncCode = "";
          accountUiState.profileTab = "stats";
          updateAccountHeaderUi();
          await refreshAccountProfileData();
          showToast(
            res.isNewUser ? `Welcome, ${res.user.displayName}!` : `Signed in as ${res.user.displayName}!`,
            "success"
          );
        },
      });
      container.innerHTML = "";
      window.google.accounts.id.renderButton(container, {
        theme: "filled_black",
        size: "large",
        shape: "pill",
        text: "continue_with",
        width: 280,
      });
      return;
    }
    if (attemptsLeft > 0) {
      setTimeout(() => tryRender(attemptsLeft - 1), 250);
    }
  };
  tryRender();
}

function wireAccountModalEvents() {
  initGoogleSignInButton();
  dom.accountModalBody?.querySelectorAll("[data-auth-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      accountUiState.authTab = btn.dataset.authTab;
      accountUiState.error = "";
      renderAccountModal();
    });
  });

  dom.accountModalBody?.querySelectorAll("[data-profile-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      accountUiState.profileTab = btn.dataset.profileTab;
      accountUiState.error = "";
      renderAccountModal();
    });
  });

  dom.accountModalBody?.querySelectorAll("[data-account-color]").forEach((btn) => {
    btn.addEventListener("click", () => {
      accountUiState.selectedColor = btn.dataset.accountColor;
      renderAccountModal();
    });
  });

  document.getElementById("btn-copy-sync-code")?.addEventListener("click", async () => {
    if (!accountUiState.lastSyncCode) return;
    try {
      await navigator.clipboard.writeText(accountUiState.lastSyncCode);
      showToast("Sync Code copied!", "success");
    } catch {
      showToast("Select and copy the Sync Code manually.", "info");
    }
  });

  document.getElementById("btn-dismiss-sync-code")?.addEventListener("click", () => {
    accountUiState.lastSyncCode = "";
    renderAccountModal();
  });

  document.getElementById("btn-account-logout")?.addEventListener("click", async () => {
    await logoutAccount();
    accountUiState.profileData = null;
    accountUiState.history = [];
    accountUiState.lastSyncCode = "";
    updateAccountHeaderUi();
    renderAccountModal();
    showToast("Signed out.", "info");
  });

  document.getElementById("account-register-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("account-name-input");
    const displayName = nameInput?.value?.trim() || "";
    accountUiState.loading = true;
    accountUiState.error = "";
    renderAccountModal();

    const res = await registerAccount({
      displayName,
      avatarColor: accountUiState.selectedColor,
      platform: "guilty_tracker",
    });
    accountUiState.loading = false;
    if (!res.ok) {
      accountUiState.error = res.error || "Could not create profile.";
      renderAccountModal();
      return;
    }
    accountUiState.lastSyncCode = res.syncCode || "";
    accountUiState.profileTab = "stats";
    updateAccountHeaderUi();
    await refreshAccountProfileData();
    showToast(`Welcome, ${res.user.displayName}!`, "success");
  });

  document.getElementById("account-login-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const syncInput = document.getElementById("account-sync-input");
    const syncCode = syncInput?.value?.trim() || "";
    accountUiState.loading = true;
    accountUiState.error = "";
    renderAccountModal();

    const res = await loginWithSyncCode({ syncCode, platform: "guilty_tracker" });
    accountUiState.loading = false;
    if (!res.ok) {
      accountUiState.error = res.error || "Could not sign in.";
      renderAccountModal();
      return;
    }
    accountUiState.lastSyncCode = "";
    accountUiState.profileTab = "stats";
    updateAccountHeaderUi();
    await refreshAccountProfileData();
    showToast(`Signed in as ${res.user.displayName}!`, "success");
  });

  document.getElementById("account-edit-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nameInput = document.getElementById("account-edit-name");
    const displayName = nameInput?.value?.trim() || "";
    accountUiState.loading = true;
    accountUiState.error = "";
    renderAccountModal();

    const res = await updateProfile({
      displayName,
      avatarColor: accountUiState.selectedColor,
    });
    accountUiState.loading = false;
    if (!res.ok) {
      accountUiState.error = res.error || "Could not update profile.";
      renderAccountModal();
      return;
    }
    updateAccountHeaderUi();
    await refreshAccountProfileData();
    showToast("Profile updated!", "success");
  });
}

function wirePhoneReconnect() {
  document.getElementById("btn-phone-reconnect")?.addEventListener("click", async () => {
    await connectAsPhonePlayer(runtime.phoneRoomPin, runtime.phonePlayerName);
  });
}

init();
