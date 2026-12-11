/**
 * Core game state and rules engine for Guilty Tracker.
 * Three genuinely distinct game modes (defaulting to Live Lobby via 6-digit Kahoot PIN):
 * 1) guilty_pot: Players drop songs into the pot, 1 host plays them, everyone guesses who brought each song.
 * 2) hitster:    Chronological timeline or release-year game using either Random Hits (instant!) or Player Picks.
 * 3) mr_white:   Music Mr. White with 2 close songs (Undercover pair), Pure Blank Mr. White, or Secret Theme bring-a-song.
 */

import { MR_WHITE_SONG_PAIRS, RANDOM_HITSTER_DECK } from "./music-decks.js";

export const PLAYER_COLORS = [
  "#1ED760", // Electric Green
  "#FF6B4A", // Warm Coral
  "#4DA3FF", // Cobalt Sky
  "#F5B82E", // Amber Gold
  "#E0569C", // Vinyl Rose
  "#38D9C0", // Lagoon Mint
  "#FF944D", // Club Tangerine
  "#9B7BFF", // Studio Indigo
  "#8EE04F", // Lime Chartreuse
  "#F2D272", // Brass Cream
];

export const MR_WHITE_THEMES = [
  "80s Synthpop & New Wave",
  "90s Boybands & Girlbands",
  "2000s Pop-Punk & Rock",
  "Ultimate Karaoke Ballads",
  "Summer Festival Anthems",
  "Disco & Funk Classics",
  "Disney & Movie Soundtracks",
  "Eurodance & 90s Club Bangers",
  "Classic Hip-Hop & R&B",
  "Songs Everyone Screams at 3 AM",
  "Road Trip Sing-Alongs",
  "One-Hit Wonders",
  "Dutch / Local Party Classics",
  "Workout & Gym Hype Tracks",
  "Acoustic Chill & Campfire",
  "2010s Dance-Pop Bangers",
];

const STORAGE_STATE_KEY = "guilty_tracker_game_v2";

export function uid(prefix = "id") {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

export function shuffleArray(list) {
  const arr = [...list];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function getInitials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function createStarterTimeline() {
  return [
    {
      id: "anchor_2000",
      title: "Millennium Anchor",
      artist: "Starter timeline card",
      year: 2000,
      isAnchor: true,
    },
  ];
}

export function createInitialState() {
  return {
    phase: "lobby", // lobby | collect | pot_ready | round | finished
    gameVariant: "guilty_pot", // guilty_pot | hitster | mr_white
    mode: "room", // room (Live Lobby - DEFAULT!) | pass (Pass & Play)
    // Guilty Pot settings
    songsPerPlayer: 2,
    votingStyle: "table", // table | secret (Pass & Play only)
    sneakyBonus: true,
    hideTitleUntilReveal: false,
    // Hitster settings
    hitsterSource: "random", // random | players
    hitsterStyle: "timeline", // timeline | year
    hitsterRoundCount: 10, // 8 | 10 | 15
    hitsterAlsoGuessOwner: false,
    // Shared power-ups
    timerSeconds: 0, // 0 | 15 | 25 | 40
    doubleDownEnabled: true,
    // Players & rounds
    players: [],
    slips: [],
    potOrder: [],
    collectPlayerIndex: 0,
    collectPrivacyOpen: false,
    roundIndex: 0,
    roundSubPhase: "playing",
    // Classic/Hitster: playing | reveal
    // Mr. White (song_pair / blank_song): mrwhite_cards | mrwhite_discuss | mrwhite_vote | mrwhite_reveal
    // Mr. White (theme_bring): mrwhite_listen | mrwhite_vote | mrwhite_reveal
    roundStartedAt: null,
    secretVoterIndex: 0,
    secretVoterOpen: false,
    currentVotes: {}, // { voterId: string (playerId or "hitster_ready") }
    currentVoteMeta: {}, // { voterId: { guessedPlayerId, yearGuess, timelineSlot, doubleDown, fastBonusEligible, submittedAt } }
    doubleDownChips: {},
    timelines: {},
    roundHistory: [],
    scores: {},
    roomCode: null,
    lastPlaylistUrl: null,
    activePlaylistId: "",
    activePlaylistName: "",
    activePlaylistUrl: "",
    autoAddToPlaylist: true,
    addedToPlaylistSlipIds: [],
    // Music Mr. White settings & state
    mrWhiteStyle: "song_pair", // song_pair | blank_song | theme_bring
    mrWhiteCustomTheme: "",
    mrWhiteCustomSongA: "",
    mrWhiteCustomSongB: "",
    mrWhite: {
      roundNumber: 0,
      theme: "",
      pairVibe: "",
      civilianSong: null, // { title, artist, releaseYear, spotifyId? }
      impostorSong: null, // { title, artist, releaseYear, spotifyId? } (null in blank_song)
      mrWhiteId: null,
      speakingOrder: [], // shuffled playerIds for clue round
      cardsSeenIds: [],
      listenIndex: 0,
      accusedId: null,
      caughtMrWhite: false,
      themeGuessResolved: false,
      mrWhiteGuessedTheme: false,
      usedThemes: [],
      usedPairIds: [],
    },
  };
}

export function saveGameState(state) {
  try {
    localStorage.setItem(STORAGE_STATE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors
  }
}

export function loadSavedGameState() {
  try {
    const raw = localStorage.getItem(STORAGE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.players)) return null;
    const base = createInitialState();
    return {
      ...base,
      ...parsed,
      mrWhite: { ...base.mrWhite, ...(parsed.mrWhite || {}) },
    };
  } catch {
    return null;
  }
}

export function clearSavedGameState() {
  localStorage.removeItem(STORAGE_STATE_KEY);
}

export function ensurePlayerExtras(state, playerId) {
  if (state.scores[playerId] === undefined) state.scores[playerId] = 0;
  if (state.doubleDownChips[playerId] === undefined) state.doubleDownChips[playerId] = 2;
  if (!Array.isArray(state.timelines[playerId]) || state.timelines[playerId].length === 0) {
    state.timelines[playerId] = createStarterTimeline();
  }
}

export function addPlayer(state, rawName) {
  const name = String(rawName || "").trim().slice(0, 28);
  if (!name) return { ok: false, error: "Enter a player name." };
  if (state.players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    return { ok: false, error: `${name} is already in the club.` };
  }
  if (state.players.length >= 16) {
    return { ok: false, error: "Maximum 16 players per game." };
  }
  const color = PLAYER_COLORS[state.players.length % PLAYER_COLORS.length];
  const player = { id: uid("p"), name, color };
  state.players.push(player);
  ensurePlayerExtras(state, player.id);
  return { ok: true, player };
}

export function removePlayer(state, playerId) {
  state.players = state.players.filter((p) => p.id !== playerId);
  state.slips = state.slips.filter((s) => s.playerId !== playerId);
  delete state.scores[playerId];
  delete state.doubleDownChips[playerId];
  delete state.timelines[playerId];
}

export function getPlayerById(state, playerId) {
  return state.players.find((p) => p.id === playerId) || null;
}

export function getSlipsByPlayer(state, playerId) {
  return state.slips.filter((s) => s.playerId === playerId);
}

export function addSlipToPot(state, playerId, track) {
  const title = String(track.title || "").trim().slice(0, 120);
  const artist = String(track.artist || "").trim().slice(0, 120);
  if (!title || !artist) {
    return { ok: false, error: "Both song title and artist are required." };
  }

  const parsedYear = Number(track.releaseYear);
  const releaseYear = Number.isInteger(parsedYear) && parsedYear >= 1900 && parsedYear <= 2035 ? parsedYear : null;

  const slip = {
    id: track.id || uid("slip"),
    playerId,
    title,
    artist,
    album: String(track.album || "").slice(0, 120),
    artwork: String(track.artwork || "").slice(0, 500),
    releaseYear,
    spotifyId: String(track.spotifyId || "").slice(0, 64),
    spotifyUri: String(track.spotifyUri || (track.spotifyId ? `spotify:track:${track.spotifyId}` : "")).slice(0, 96),
    spotifyUrl: String(track.spotifyUrl || (track.spotifyId ? `https://open.spotify.com/track/${track.spotifyId}` : "")).slice(0, 200),
    previewUrl: String(track.previewUrl || "").slice(0, 500),
  };

  state.slips.push(slip);
  return { ok: true, slip };
}

export function removeSlipFromPot(state, slipId) {
  state.slips = state.slips.filter((s) => s.id !== slipId);
}

export function needsSongSubmission(state) {
  if (state.gameVariant === "guilty_pot") return true;
  if (state.gameVariant === "hitster") return state.hitsterSource === "players";
  if (state.gameVariant === "mr_white") return state.mrWhiteStyle === "theme_bring";
  return false;
}

export function getRequiredSlipsPerPlayer(state) {
  if (!needsSongSubmission(state)) return 0;
  if (state.gameVariant === "mr_white") return 1;
  return state.songsPerPlayer;
}

export function isHitsterOnlyRound(state) {
  return state.gameVariant === "hitster" && (state.hitsterSource === "random" || !state.hitsterAlsoGuessOwner);
}

/* ==========================================================================
   Hitster Random Deck Builder
   ========================================================================== */

export function populateRandomHitsterDeck(state) {
  const count = Math.max(4, Math.min(25, Number(state.hitsterRoundCount) || 10));
  const picked = shuffleArray(RANDOM_HITSTER_DECK).slice(0, count);
  state.slips = picked.map((t) => ({
    id: uid("hit"),
    playerId: null,
    title: t.title,
    artist: t.artist,
    album: "",
    artwork: "",
    releaseYear: t.releaseYear,
    spotifyId: t.spotifyId || "",
    spotifyUri: t.spotifyId ? `spotify:track:${t.spotifyId}` : "",
    spotifyUrl: t.spotifyId ? `https://open.spotify.com/track/${t.spotifyId}` : "",
    previewUrl: "",
  }));
  state.potOrder = state.slips.map((s) => s.id);
}

/* ==========================================================================
   Music Mr. White Role / Pair Dealing
   ========================================================================== */

function pickMrWhiteTheme(state) {
  const custom = String(state.mrWhiteCustomTheme || "").trim();
  if (custom) return custom;
  const used = new Set(state.mrWhite?.usedThemes || []);
  let pool = MR_WHITE_THEMES.filter((t) => !used.has(t));
  if (pool.length === 0) {
    pool = [...MR_WHITE_THEMES];
    state.mrWhite.usedThemes = [];
  }
  const chosen = pool[Math.floor(Math.random() * pool.length)];
  state.mrWhite.usedThemes = [...(state.mrWhite.usedThemes || []), chosen];
  return chosen;
}

function parseCustomSongLine(raw, fallbackTitle) {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  if (clean.includes(" - ")) {
    const [t, ...rest] = clean.split(" - ");
    return { title: t.trim(), artist: rest.join(" - ").trim() || "Custom track", releaseYear: null };
  }
  return { title: clean, artist: fallbackTitle, releaseYear: null };
}

function pickMrWhiteSongPair(state) {
  const customA = parseCustomSongLine(state.mrWhiteCustomSongA, "Secret Song A");
  const customB = parseCustomSongLine(state.mrWhiteCustomSongB, "Secret Song B");
  if (customA && (state.mrWhiteStyle === "blank_song" || customB)) {
    return {
      vibe: "Custom club pair",
      civilianSong: customA,
      impostorSong: state.mrWhiteStyle === "blank_song" ? null : customB,
    };
  }

  const used = new Set(state.mrWhite?.usedPairIds || []);
  let pool = MR_WHITE_SONG_PAIRS.filter((p) => !used.has(p.id));
  if (pool.length === 0) {
    pool = [...MR_WHITE_SONG_PAIRS];
    state.mrWhite.usedPairIds = [];
  }
  const pair = pool[Math.floor(Math.random() * pool.length)];
  state.mrWhite.usedPairIds = [...(state.mrWhite.usedPairIds || []), pair.id];

  // Randomly swap songA / songB so repeat players can't memorize which is the civilian song
  const flip = Math.random() < 0.5;
  const civilianSong = { ...(flip ? pair.songB : pair.songA) };
  const impostorSong = state.mrWhiteStyle === "blank_song" ? null : { ...(flip ? pair.songA : pair.songB) };
  return { vibe: pair.vibe, civilianSong, impostorSong };
}

export function assignMrWhiteRoles(state) {
  if (state.players.length < 3) {
    return { ok: false, error: "Music Mr. White needs at least 3 players." };
  }
  const mrWhitePlayer = state.players[Math.floor(Math.random() * state.players.length)];
  // Make sure Mr. White isn't forced to speak first if 3+ players
  let order = shuffleArray(state.players.map((p) => p.id));
  if (order[0] === mrWhitePlayer.id && order.length >= 3) {
    const swapIdx = 1 + Math.floor(Math.random() * (order.length - 1));
    [order[0], order[swapIdx]] = [order[swapIdx], order[0]];
  }

  if (state.mrWhiteStyle === "theme_bring") {
    const theme = pickMrWhiteTheme(state);
    state.mrWhite = {
      ...state.mrWhite,
      roundNumber: (state.mrWhite?.roundNumber || 0) + 1,
      theme,
      pairVibe: "",
      civilianSong: null,
      impostorSong: null,
      mrWhiteId: mrWhitePlayer.id,
      speakingOrder: order,
      cardsSeenIds: [],
      listenIndex: 0,
      accusedId: null,
      caughtMrWhite: false,
      themeGuessResolved: false,
      mrWhiteGuessedTheme: false,
    };
  } else {
    const { vibe, civilianSong, impostorSong } = pickMrWhiteSongPair(state);
    state.mrWhite = {
      ...state.mrWhite,
      roundNumber: (state.mrWhite?.roundNumber || 0) + 1,
      theme: `${civilianSong.title} - ${civilianSong.artist}`,
      pairVibe: vibe,
      civilianSong,
      impostorSong,
      mrWhiteId: mrWhitePlayer.id,
      speakingOrder: order,
      cardsSeenIds: [],
      listenIndex: 0,
      accusedId: null,
      caughtMrWhite: false,
      themeGuessResolved: false,
      mrWhiteGuessedTheme: false,
    };
  }
  return { ok: true, mrWhiteId: mrWhitePlayer.id };
}

/* ==========================================================================
   Phase Transitions
   ========================================================================== */

export function startCollectionPhase(state) {
  const minPlayers = state.gameVariant === "mr_white" ? 3 : state.gameVariant === "hitster" && state.hitsterSource === "random" ? 1 : 2;
  if (state.players.length < minPlayers) {
    return {
      ok: false,
      error:
        minPlayers === 3
          ? "Music Mr. White needs at least 3 players."
          : minPlayers === 1
            ? "Add at least 1 player to start Hitster."
            : "Add at least 2 players to start.",
    };
  }

  for (const p of state.players) {
    ensurePlayerExtras(state, p.id);
  }

  // Hitster Random Hits skips song submission completely!
  if (state.gameVariant === "hitster" && state.hitsterSource === "random") {
    populateRandomHitsterDeck(state);
    return finalizeAndShufflePot(state, { skipShuffle: true });
  }

  // Music Mr. White (2 Close Songs or Blank Song) skips song submission and deals secret song cards!
  if (state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring") {
    state.slips = [];
    const roleRes = assignMrWhiteRoles(state);
    if (!roleRes.ok) return roleRes;
    return finalizeMrWhiteCardGame(state, { preserveScores: state.mrWhite.roundNumber > 1 });
  }

  if (state.gameVariant === "mr_white" && state.mrWhiteStyle === "theme_bring") {
    state.slips = [];
    const roleRes = assignMrWhiteRoles(state);
    if (!roleRes.ok) return roleRes;
  }

  state.phase = "collect";
  state.collectPlayerIndex = 0;
  state.collectPrivacyOpen = false;
  return { ok: true };
}

export function finalizeMrWhiteCardGame(state, { preserveScores = false } = {}) {
  if (state.players.length < 3) {
    return { ok: false, error: "Music Mr. White needs at least 3 players." };
  }
  if (!preserveScores) {
    state.roundHistory = [];
    state.scores = {};
    state.doubleDownChips = {};
    state.timelines = {};
  }
  for (const p of state.players) {
    if (!preserveScores) {
      state.scores[p.id] = 0;
      state.doubleDownChips[p.id] = 2;
      state.timelines[p.id] = createStarterTimeline();
    } else {
      ensurePlayerExtras(state, p.id);
    }
  }
  if (!state.mrWhite.mrWhiteId || !state.players.some((p) => p.id === state.mrWhite.mrWhiteId)) {
    assignMrWhiteRoles(state);
  }
  state.phase = "round";
  state.roundSubPhase = state.mode === "pass" ? "mrwhite_cards" : "mrwhite_discuss";
  state.collectPlayerIndex = 0;
  state.collectPrivacyOpen = false;
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.roundStartedAt = null;
  return { ok: true };
}

export function finalizeAndShufflePot(state, { preserveScores = false, skipShuffle = false } = {}) {
  if (state.slips.length === 0) {
    return { ok: false, error: "Put at least 1 song slip in the pot before starting." };
  }
  if (state.gameVariant === "mr_white" && state.players.length < 3) {
    return { ok: false, error: "Music Mr. White needs at least 3 players." };
  }

  state.potOrder = skipShuffle ? state.slips.map((s) => s.id) : shuffleArray(state.slips.map((s) => s.id));
  state.roundIndex = 0;
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.addedToPlaylistSlipIds = [];

  if (!preserveScores) {
    state.roundHistory = [];
    state.scores = {};
    state.doubleDownChips = {};
    state.timelines = {};
  }
  for (const p of state.players) {
    if (!preserveScores) {
      state.scores[p.id] = 0;
      state.doubleDownChips[p.id] = 2;
      state.timelines[p.id] = createStarterTimeline();
    } else {
      ensurePlayerExtras(state, p.id);
    }
  }

  if (state.gameVariant === "mr_white") {
    if (!state.mrWhite.mrWhiteId || !state.players.some((p) => p.id === state.mrWhite.mrWhiteId)) {
      assignMrWhiteRoles(state);
    }
    state.mrWhite.listenIndex = 0;
    state.mrWhite.accusedId = null;
    state.mrWhite.caughtMrWhite = false;
    state.mrWhite.themeGuessResolved = false;
    state.mrWhite.mrWhiteGuessedTheme = false;
  }

  state.phase = "pot_ready";
  return { ok: true };
}

export function beginRoundLoop(state) {
  state.phase = "round";
  state.roundIndex = 0;
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;

  if (state.gameVariant === "mr_white") {
    state.roundSubPhase = state.mrWhiteStyle === "theme_bring" ? "mrwhite_listen" : "mrwhite_discuss";
    state.mrWhite.listenIndex = 0;
    state.roundStartedAt = null;
  } else {
    state.roundSubPhase = "playing";
    state.roundStartedAt = Date.now();
  }
}

export function getCurrentSlip(state) {
  if (state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring") {
    return state.mrWhite.civilianSong || null;
  }
  const idx = state.gameVariant === "mr_white" ? state.mrWhite.listenIndex : state.roundIndex;
  const slipId = state.potOrder[idx];
  if (!slipId) return null;
  return state.slips.find((s) => s.id === slipId) || null;
}

export function markSlipAddedToPlaylist(state, slipId) {
  if (!Array.isArray(state.addedToPlaylistSlipIds)) {
    state.addedToPlaylistSlipIds = [];
  }
  if (!state.addedToPlaylistSlipIds.includes(slipId)) {
    state.addedToPlaylistSlipIds.push(slipId);
  }
}

/* ==========================================================================
   Hitster Timeline & Blitz Helpers
   ========================================================================== */

export function isTimelinePlacementValid(timeline, slotIndex, actualYear) {
  if (!Number.isInteger(actualYear)) return false;
  const cards = Array.isArray(timeline) ? timeline : createStarterTimeline();
  const idx = Number(slotIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx > cards.length) return false;
  const prevYear = idx > 0 ? cards[idx - 1].year : -Infinity;
  const nextYear = idx < cards.length ? cards[idx].year : Infinity;
  return actualYear >= prevYear && actualYear <= nextYear;
}

export function getTimelineSlots(timeline) {
  const cards = Array.isArray(timeline) && timeline.length > 0 ? timeline : createStarterTimeline();
  const slots = [];
  for (let i = 0; i <= cards.length; i++) {
    let label = "";
    if (i === 0) label = `Before ${cards[0].year}`;
    else if (i === cards.length) label = `After ${cards[cards.length - 1].year}`;
    else label = `${cards[i - 1].year} – ${cards[i].year}`;
    slots.push({ index: i, label });
  }
  return slots;
}

export function isFastBonusWindowOpen(state, now = Date.now()) {
  if (!state.timerSeconds || !state.roundStartedAt) return false;
  const elapsedSec = (now - state.roundStartedAt) / 1000;
  return elapsedSec <= state.timerSeconds / 2;
}

export function castVote(state, voterId, payload) {
  const prev = state.currentVoteMeta[voterId] || {};
  const data =
    typeof payload === "string"
      ? { ...prev, guessedPlayerId: payload }
      : { ...prev, ...payload };

  const guessedId = data.guessedPlayerId || "";
  const yearGuess =
    data.yearGuess !== undefined && data.yearGuess !== null && data.yearGuess !== ""
      ? Number(data.yearGuess)
      : null;
  const timelineSlot =
    data.timelineSlot !== undefined && data.timelineSlot !== null && data.timelineSlot !== ""
      ? Number(data.timelineSlot)
      : null;

  const hasAnswer = Boolean(guessedId || yearGuess !== null || timelineSlot !== null);
  if (hasAnswer) {
    state.currentVotes[voterId] = guessedId || "hitster_locked";
  } else {
    delete state.currentVotes[voterId];
  }

  const now = Date.now();
  const prevLocked = Boolean(prev.submittedAt && (prev.guessedPlayerId || prev.yearGuess !== null || prev.timelineSlot !== null));
  const fastEligible = prevLocked ? Boolean(prev.fastBonusEligible) : isFastBonusWindowOpen(state, now);

  const chipsLeft = state.doubleDownChips[voterId] ?? 0;
  const useDoubleDown = Boolean(state.doubleDownEnabled && data.doubleDown && chipsLeft > 0);

  state.currentVoteMeta[voterId] = {
    guessedPlayerId: guessedId,
    yearGuess,
    timelineSlot,
    doubleDown: useDoubleDown,
    fastBonusEligible: Boolean(hasAnswer && fastEligible),
    submittedAt: now,
  };
}

export function clearVote(state, voterId) {
  delete state.currentVotes[voterId];
  delete state.currentVoteMeta[voterId];
}

/* ==========================================================================
   Scoring: Guilty Pot & Hitster Reveal
   ========================================================================== */

export function revealCurrentRound(state) {
  const slip = getCurrentSlip(state);
  if (!slip) return null;
  const ownerId = slip.playerId || null;
  const actualYear = slip.releaseYear || null;
  const hitsterMode = state.gameVariant === "hitster";
  const guessWhoActive = state.gameVariant === "guilty_pot" || (hitsterMode && state.hitsterSource === "players" && state.hitsterAlsoGuessOwner);

  const pointDeltas = {};
  for (const p of state.players) {
    ensurePlayerExtras(state, p.id);
    pointDeltas[p.id] = 0;
  }

  let correctGuessers = 0;
  const voteBreakdown = [];

  for (const voter of state.players) {
    const meta = state.currentVoteMeta[voter.id] || {};
    const guessedId = meta.guessedPlayerId || (state.currentVotes[voter.id] !== "hitster_locked" ? state.currentVotes[voter.id] : null) || null;
    const isOwner = Boolean(ownerId && voter.id === ownerId);
    const chipsLeft = state.doubleDownChips[voter.id] ?? 0;
    const hasAnySubmission = Boolean(state.currentVotes[voter.id]);

    let whoDelta = 0;
    let isCorrect = false;
    let yearDelta = 0;
    let yearOutcome = "";
    let timelineDelta = 0;
    let timelinePlaced = false;
    let speedBonus = false;
    let usedDoubleDown = false;

    if (hitsterMode) {
      // Standalone Hitster scoring (Timeline OR Year Guess)
      let hitsterSuccess = false;
      if (state.hitsterStyle === "timeline" && actualYear && Number.isInteger(meta.timelineSlot)) {
        const tl = state.timelines[voter.id] || createStarterTimeline();
        if (isTimelinePlacementValid(tl, meta.timelineSlot, actualYear)) {
          timelinePlaced = true;
          hitsterSuccess = true;
          timelineDelta = 2;
          state.timelines[voter.id] = [
            ...tl,
            { id: slip.id, title: slip.title, artist: slip.artist, year: actualYear, isAnchor: false },
          ].sort((a, b) => a.year - b.year);
        }
      } else if (state.hitsterStyle === "year" && actualYear && Number.isInteger(meta.yearGuess)) {
        const diff = Math.abs(meta.yearGuess - actualYear);
        if (diff === 0) {
          yearDelta = 2;
          hitsterSuccess = true;
          yearOutcome = `Exact year ${actualYear}`;
        } else if (diff <= 3) {
          yearDelta = 1;
          hitsterSuccess = true;
          yearOutcome = `Close (${meta.yearGuess})`;
        } else {
          yearOutcome = `Guessed ${meta.yearGuess}`;
        }
      }

      isCorrect = hitsterSuccess;
      if (hitsterSuccess) correctGuessers++;

      // Apply Double Down & Fast Finger Speed Bonus to Hitster hit!
      if (state.doubleDownEnabled && meta.doubleDown && hasAnySubmission && chipsLeft > 0) {
        usedDoubleDown = true;
        state.doubleDownChips[voter.id] = Math.max(0, chipsLeft - 1);
        if (hitsterSuccess) {
          whoDelta += 1; // Extra +1 on top of Hitster points (+3 total for Timeline/exact)
        } else {
          whoDelta -= 1;
        }
      }
      if (hitsterSuccess && state.timerSeconds > 0 && meta.fastBonusEligible) {
        speedBonus = true;
        whoDelta += 1;
      }

      // Optional bonus for also guessing the song owner in Player-Picks Hitster
      if (guessWhoActive && !isOwner && guessedId && guessedId === ownerId) {
        whoDelta += 1;
      }
    } else {
      // Classic Guilty Pot scoring
      isCorrect = Boolean(!isOwner && ownerId && guessedId === ownerId);
      usedDoubleDown = Boolean(state.doubleDownEnabled && meta.doubleDown && !isOwner && guessedId && chipsLeft > 0);
      speedBonus = Boolean(isCorrect && state.timerSeconds > 0 && meta.fastBonusEligible);

      if (usedDoubleDown) {
        state.doubleDownChips[voter.id] = Math.max(0, chipsLeft - 1);
        whoDelta = isCorrect ? 2 : -1;
      } else if (isCorrect) {
        whoDelta = 1;
      }

      if (isCorrect) correctGuessers++;
      if (speedBonus) whoDelta += 1;
    }

    const totalDelta = whoDelta + yearDelta + timelineDelta;
    pointDeltas[voter.id] += totalDelta;

    voteBreakdown.push({
      voterId: voter.id,
      guessedId,
      isOwner,
      isCorrect,
      usedDoubleDown,
      speedBonus,
      whoDelta,
      yearGuess: meta.yearGuess ?? null,
      yearDelta,
      yearOutcome,
      timelineSlot: meta.timelineSlot ?? null,
      timelinePlaced,
      timelineDelta,
      totalDelta,
    });
  }

  let sneakyAwarded = false;
  if (state.gameVariant === "guilty_pot" && ownerId) {
    const nonOwnerVoters = voteBreakdown.filter((v) => !v.isOwner && v.guessedId);
    if (state.sneakyBonus && nonOwnerVoters.length > 0 && correctGuessers === 0) {
      pointDeltas[ownerId] = (pointDeltas[ownerId] || 0) + 1;
      sneakyAwarded = true;
    }
  }

  for (const [pid, delta] of Object.entries(pointDeltas)) {
    state.scores[pid] = Math.max(0, (state.scores[pid] || 0) + delta);
  }

  const record = {
    type: state.gameVariant,
    roundNumber: state.roundIndex + 1,
    slipId: slip.id,
    ownerId,
    title: slip.title,
    artist: slip.artist,
    artwork: slip.artwork,
    releaseYear: actualYear,
    spotifyId: slip.spotifyId,
    spotifyUrl: slip.spotifyUrl,
    votes: { ...state.currentVotes },
    voteBreakdown,
    pointDeltas,
    correctGuessers,
    sneakyAwarded,
  };

  state.roundHistory.push(record);
  state.roundSubPhase = "reveal";
  return record;
}

export function advanceToNextRound(state) {
  if (state.roundIndex + 1 >= state.potOrder.length) {
    state.phase = "finished";
    return false;
  }
  state.roundIndex += 1;
  state.roundSubPhase = "playing";
  state.roundStartedAt = Date.now();
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
  return true;
}

/* ==========================================================================
   Music Mr. White Round Actions
   ========================================================================== */

export function advanceMrWhiteListen(state) {
  if (state.mrWhite.listenIndex + 1 < state.potOrder.length) {
    state.mrWhite.listenIndex += 1;
    return true;
  }
  startMrWhiteVoting(state);
  return false;
}

export function startMrWhiteDiscussion(state) {
  state.roundSubPhase = "mrwhite_discuss";
}

export function startMrWhiteVoting(state) {
  state.roundSubPhase = "mrwhite_vote";
  state.roundStartedAt = Date.now();
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
}

export function revealMrWhiteVote(state) {
  const tally = {};
  for (const suspectId of Object.values(state.currentVotes)) {
    if (!suspectId || suspectId === "hitster_locked") continue;
    tally[suspectId] = (tally[suspectId] || 0) + 1;
  }

  let accusedId = null;
  let maxVotes = -1;
  for (const [pid, count] of Object.entries(tally)) {
    if (count > maxVotes) {
      maxVotes = count;
      accusedId = pid;
    }
  }

  const caught = Boolean(accusedId && accusedId === state.mrWhite.mrWhiteId);
  state.mrWhite.accusedId = accusedId;
  state.mrWhite.caughtMrWhite = caught;
  state.mrWhite.themeGuessResolved = !caught;
  state.mrWhite.mrWhiteGuessedTheme = false;
  state.roundSubPhase = "mrwhite_reveal";

  if (!caught) {
    return finalizeMrWhiteScoring(state, false);
  }
  return { caught: true, accusedId, tally };
}

export function finalizeMrWhiteScoring(state, mrWhiteGuessedTarget) {
  const mrWhiteId = state.mrWhite.mrWhiteId;
  const caught = state.mrWhite.caughtMrWhite;
  state.mrWhite.themeGuessResolved = true;
  state.mrWhite.mrWhiteGuessedTheme = Boolean(mrWhiteGuessedTarget);

  const pointDeltas = {};
  for (const p of state.players) {
    ensurePlayerExtras(state, p.id);
    pointDeltas[p.id] = 0;
  }

  const voteBreakdown = [];
  for (const voter of state.players) {
    const meta = state.currentVoteMeta[voter.id] || {};
    const guessedId = meta.guessedPlayerId || state.currentVotes[voter.id] || null;
    const isMrWhite = voter.id === mrWhiteId;
    const isCorrect = !isMrWhite && guessedId === mrWhiteId;
    const usedDoubleDown = Boolean(
      state.doubleDownEnabled && meta.doubleDown && !isMrWhite && guessedId && (state.doubleDownChips[voter.id] ?? 0) > 0
    );
    const speedBonus = Boolean(isCorrect && state.timerSeconds > 0 && meta.fastBonusEligible);

    let delta = 0;
    if (!isMrWhite) {
      if (usedDoubleDown) {
        state.doubleDownChips[voter.id] = Math.max(0, (state.doubleDownChips[voter.id] ?? 0) - 1);
      }
      if (caught && !mrWhiteGuessedTarget) {
        if (isCorrect) {
          delta = usedDoubleDown ? 3 : 2;
          if (speedBonus) delta += 1;
        } else if (usedDoubleDown) {
          delta = -1;
        }
      } else {
        if (isCorrect) {
          delta = usedDoubleDown ? 2 : 1;
          if (speedBonus) delta += 1;
        } else if (usedDoubleDown) {
          delta = -1;
        }
      }
    }

    pointDeltas[voter.id] += delta;
    voteBreakdown.push({
      voterId: voter.id,
      guessedId,
      isOwner: isMrWhite,
      isCorrect,
      usedDoubleDown,
      speedBonus,
      totalDelta: delta,
    });
  }

  if (!caught || mrWhiteGuessedTarget) {
    pointDeltas[mrWhiteId] = (pointDeltas[mrWhiteId] || 0) + 3;
  }

  for (const [pid, delta] of Object.entries(pointDeltas)) {
    state.scores[pid] = Math.max(0, (state.scores[pid] || 0) + delta);
  }

  const roundSlips =
    state.mrWhiteStyle === "theme_bring"
      ? state.slips.map((s) => ({ ...s }))
      : [state.mrWhite.civilianSong, state.mrWhite.impostorSong].filter(Boolean);

  const record = {
    type: "mr_white",
    mrWhiteStyle: state.mrWhiteStyle,
    roundNumber: state.mrWhite.roundNumber,
    theme: state.mrWhite.theme,
    civilianSong: state.mrWhite.civilianSong,
    impostorSong: state.mrWhite.impostorSong,
    mrWhiteId,
    accusedId: state.mrWhite.accusedId,
    caught,
    mrWhiteGuessedTheme: Boolean(mrWhiteGuessedTarget),
    slips: roundSlips,
    voteBreakdown,
    pointDeltas,
  };

  state.roundHistory.push(record);
  return record;
}

export function startNextMrWhiteRound(state) {
  state.slips = [];
  state.potOrder = [];
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.collectPlayerIndex = 0;
  state.collectPrivacyOpen = false;
  assignMrWhiteRoles(state);

  if (state.mrWhiteStyle === "theme_bring") {
    state.phase = "collect";
  } else {
    state.phase = "round";
    state.roundSubPhase = state.mode === "pass" ? "mrwhite_cards" : "mrwhite_discuss";
    state.roundStartedAt = null;
  }
}

/* ==========================================================================
   Leaderboard, Awards & Demo Helpers
   ========================================================================== */

export function getSortedLeaderboard(state) {
  return [...state.players]
    .map((p) => {
      let correctCount = 0;
      for (const r of state.roundHistory) {
        const entry = (r.voteBreakdown || []).find((v) => v.voterId === p.id);
        if (entry && !entry.isOwner && entry.isCorrect) correctCount++;
      }
      const timelineLen = Math.max(0, (state.timelines[p.id]?.length || 1) - 1);
      return {
        ...p,
        score: state.scores[p.id] || 0,
        chipsLeft: state.doubleDownChips[p.id] ?? 0,
        timelineCount: timelineLen,
        correctCount,
      };
    })
    .sort((a, b) => b.score - a.score || b.correctCount - a.correctCount || a.name.localeCompare(b.name));
}

export function computeClubAwards(state) {
  if (state.roundHistory.length === 0) return [];
  const board = getSortedLeaderboard(state);
  const awards = [];

  const bestGuesser = [...board].sort((a, b) => b.correctCount - a.correctCount)[0];
  if (bestGuesser && bestGuesser.correctCount > 0) {
    awards.push({
      title: "Sharpest ear",
      player: bestGuesser,
      detail: `${bestGuesser.correctCount} right ${bestGuesser.correctCount === 1 ? "round" : "rounds"}`,
    });
  }

  if (state.gameVariant === "hitster" && state.hitsterStyle === "timeline") {
    const bestHistorian = [...board].sort((a, b) => b.timelineCount - a.timelineCount)[0];
    if (bestHistorian && bestHistorian.timelineCount > 0) {
      awards.push({
        title: "Timeline champion",
        player: bestHistorian,
        detail: `${bestHistorian.timelineCount} ${bestHistorian.timelineCount === 1 ? "card" : "cards"} placed`,
      });
    }
  }

  if (state.gameVariant === "guilty_pot") {
    const ownerStats = state.players
      .map((p) => {
        const myRounds = state.roundHistory.filter((r) => r.ownerId === p.id);
        if (myRounds.length === 0) return null;
        const detected = myRounds.reduce((sum, r) => sum + (r.correctGuessers || 0), 0);
        return { player: p, detected, rounds: myRounds.length };
      })
      .filter(Boolean);

    if (ownerStats.length > 0) {
      const sneakiest = [...ownerStats].sort((a, b) => a.detected / a.rounds - b.detected / b.rounds)[0];
      awards.push({
        title: "Master of disguise",
        player: sneakiest.player,
        detail:
          sneakiest.detected === 0
            ? "Nobody spotted their picks"
            : `Spotted only ${sneakiest.detected} ${sneakiest.detected === 1 ? "time" : "times"}`,
      });
    }
  }

  return awards;
}

export function resetForRematch(state) {
  state.phase = "lobby";
  state.slips = [];
  state.potOrder = [];
  state.collectPlayerIndex = 0;
  state.collectPrivacyOpen = false;
  state.roundIndex = 0;
  state.roundSubPhase = "playing";
  state.roundStartedAt = null;
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.roundHistory = [];
  state.lastPlaylistUrl = null;
  state.addedToPlaylistSlipIds = [];
  state.scores = {};
  state.doubleDownChips = {};
  state.timelines = {};
  state.mrWhite = { ...createInitialState().mrWhite };
  for (const p of state.players) {
    ensurePlayerExtras(state, p.id);
  }
}

export function buildDemoForVariant(variant = "guilty_pot") {
  const s = createInitialState();
  s.gameVariant = variant;
  s.mode = "pass";
  s.doubleDownEnabled = true;
  s.timerSeconds = 25;

  const names = ["Sanne", "Bram", "Noor", "Daan"];
  const added = names.map((n) => addPlayer(s, n).player);

  if (variant === "hitster") {
    s.hitsterSource = "random";
    s.hitsterStyle = "timeline";
    s.hitsterRoundCount = 8;
    populateRandomHitsterDeck(s);
    finalizeAndShufflePot(s, { skipShuffle: true });
    return s;
  }

  if (variant === "mr_white") {
    s.mrWhiteStyle = "song_pair";
    assignMrWhiteRoles(s);
    finalizeMrWhiteCardGame(s);
    return s;
  }

  // Classic Guilty Pot demo
  const demoTracks = [
    [
      { title: "Mr. Brightside", artist: "The Killers", releaseYear: 2004 },
      { title: "September", artist: "Earth, Wind & Fire", releaseYear: 1978 },
    ],
    [
      { title: "Take On Me", artist: "a-ha", releaseYear: 1985 },
      { title: "One More Time", artist: "Daft Punk", releaseYear: 2000 },
    ],
    [
      { title: "Dancing Queen", artist: "ABBA", releaseYear: 1976 },
      { title: "Dreams", artist: "Fleetwood Mac", releaseYear: 1977 },
    ],
    [
      { title: "Never Gonna Give You Up", artist: "Rick Astley", releaseYear: 1987, spotifyId: "4cOdK2wGLETKBW3PvgPWqT" },
      { title: "Superstition", artist: "Stevie Wonder", releaseYear: 1972 },
    ],
  ];
  added.forEach((player, i) => {
    demoTracks[i].forEach((track) => addSlipToPot(s, player.id, track));
  });
  finalizeAndShufflePot(s);
  return s;
}
