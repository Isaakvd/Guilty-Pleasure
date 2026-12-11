/**
 * Core game state and rules engine for Guilty Tracker.
 * Three genuinely distinct game modes (defaulting to Live Lobby via 6-digit Kahoot PIN):
 * 1) guilty_pot: Players drop songs into the pot, 1 host plays them, everyone guesses who brought each song.
 * 2) hitster:    Chronological timeline or release-year game using either Random Hits (instant!) or Player Picks.
 * 3) mr_white:   Music Mr. White with 3 groups (Civilians, Undercovers, Mr. White), multi-round elimination & role reveal, or Secret Theme bring-a-song.
 */

import {
  HITSTER_ERAS,
  HITSTER_GENRES,
  MR_WHITE_SONG_PAIRS,
  RANDOM_HITSTER_DECK,
  getEraIdForYear,
} from "./music-decks.js";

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
const STORAGE_HITSTER_RECENT_KEY = "guilty_tracker_hitster_recent_v1";

function loadRecentHitsterKeys() {
  try {
    const raw = localStorage.getItem(STORAGE_HITSTER_RECENT_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function recordRecentHitsterKeys(keys) {
  try {
    const existing = loadRecentHitsterKeys();
    const merged = [...keys, ...existing.filter((k) => !keys.includes(k))].slice(0, 90);
    localStorage.setItem(STORAGE_HITSTER_RECENT_KEY, JSON.stringify(merged));
  } catch {
    // Ignore storage quota errors
  }
}

function getTrackKey(t) {
  return `${String(t.title || "").toLowerCase().trim()}::${String(t.artist || "").toLowerCase().trim()}`;
}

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

export function createStarterTimeline(anchorYear = 2000) {
  const year = Number.isInteger(Number(anchorYear)) ? Number(anchorYear) : 2000;
  return [
    {
      id: `anchor_${year}`,
      title: year === 2000 ? "Millennium Anchor" : `${year} Anchor`,
      artist: "Starter timeline card",
      year,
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
    hitsterSource: "random", // random | playlist | players
    hitsterStyle: "timeline", // timeline | year
    hitsterRoundCount: 10, // 8 | 10 | 15 | 20
    hitsterAlsoGuessOwner: false,
    hitsterGenres: [], // [] = all genres; e.g. ["rock", "hiphop"]
    hitsterEras: [], // [] = all eras; e.g. ["80s", "90s"]
    hitsterPlaylistId: "",
    hitsterPlaylistName: "",
    hitsterPlaylistUrl: "",
    hitsterPlaylistTracks: [], // Loaded tracks from a Spotify playlist or custom list
    hitsterFixReissueYears: true,
    hitsterBonusGuessEnabled: true, // Optional Artist/Title bonus (+1 each, +1 chip for both)
    hitsterYearGrace: 0, // 0 = exact chronological; 1 = ±1 yr grace for narrow-era decks
    hitsterAnchorYear: 2000,
    hitsterYearMin: 1960,
    hitsterYearMax: 2026,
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
    // Mr. White (classic): mrwhite_cards | mrwhite_discuss | mrwhite_vote | mrwhite_tie | mrwhite_eliminated | mrwhite_reveal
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
    mrWhiteStyle: "classic", // classic (3-group Song Cards) | theme_bring (Secret Theme)
    mrWhiteAutoRoles: true, // Auto-scale Civilians / Undercovers / Mr. White by player count
    mrWhiteUndercoverCount: 1, // Used when mrWhiteAutoRoles is false
    mrWhiteMrWhiteCount: 1, // Used when mrWhiteAutoRoles is false
    mrWhiteLastChanceEnabled: true, // Eliminated Mr. White gets 1 guess at the Civilians' song
    mrWhiteProtectFirstSpeaker: true, // Never force Mr. White to speak first on Round 1
    mrWhiteTieRule: "revote", // revote | skip
    mrWhiteCustomTheme: "",
    mrWhiteCustomSongA: "",
    mrWhiteCustomSongB: "",
    mrWhite: {
      roundNumber: 0, // Match number
      clueRound: 1, // Clue & vote round inside the current match
      theme: "",
      pairVibe: "",
      civilianSong: null, // { title, artist, releaseYear, spotifyId? }
      undercoverSong: null, // { title, artist, releaseYear, spotifyId? }
      impostorSong: null, // Alias for undercoverSong
      roles: {}, // { [playerId]: "civilian" | "undercover" | "mr_white" }
      mrWhiteId: null, // First Mr. White id (also used by theme_bring)
      aliveIds: [], // Players still in the match
      eliminated: [], // [{ playerId, role, clueRound, votesReceived, guessedCorrectly }]
      speakingOrder: [], // Ordered alive playerIds for current clueRound
      cardsSeenIds: [],
      listenIndex: 0,
      tieCandidates: [], // Populated during a tie-breaker revote
      revoteCount: 0,
      lastVoteTally: {},
      lastEliminatedId: null,
      lastEliminatedRole: null,
      lastEliminatedSkipped: false,
      pendingMrWhiteGuessId: null,
      mrWhiteGuessText: "",
      mrWhiteGuessAutoMatch: null,
      matchOver: false,
      winnerTeam: null, // "civilians" | "undercovers" | "mr_white" | "infiltrators"
      winnerReason: "",
      winnerIds: [],
      scoringFinalized: false,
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
    const merged = {
      ...base,
      ...parsed,
      mrWhite: { ...base.mrWhite, ...(parsed.mrWhite || {}) },
    };
    // Migrate legacy Mr. White sub-styles seamlessly into unified classic 3-group mode
    if (merged.mrWhiteStyle === "song_pair" || merged.mrWhiteStyle === "blank_song") {
      merged.mrWhiteStyle = "classic";
    }
    return merged;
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
    state.timelines[playerId] = createStarterTimeline(state.hitsterAnchorYear || 2000);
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
    youtubeId: String(track.youtubeId || "").slice(0, 32),
    youtubeUrl: String(track.youtubeUrl || (track.youtubeId ? `https://www.youtube.com/watch?v=${track.youtubeId}` : "")).slice(0, 200),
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
  return state.gameVariant === "hitster" && (state.hitsterSource !== "players" || !state.hitsterAlsoGuessOwner);
}

/* ==========================================================================
   Hitster Curated / Playlist Deck Builder & Era/Genre Filtering
   ========================================================================== */

export function getFilteredHitsterPool(state) {
  if (state.hitsterSource === "playlist") {
    return Array.isArray(state.hitsterPlaylistTracks) ? state.hitsterPlaylistTracks : [];
  }
  const selectedGenres = Array.isArray(state.hitsterGenres) ? state.hitsterGenres : [];
  const selectedEras = Array.isArray(state.hitsterEras) ? state.hitsterEras : [];

  return RANDOM_HITSTER_DECK.filter((track) => {
    if (selectedGenres.length > 0) {
      const trackGenres = Array.isArray(track.genres) ? track.genres : [];
      if (!selectedGenres.some((g) => trackGenres.includes(g))) return false;
    }
    if (selectedEras.length > 0) {
      const eraId = getEraIdForYear(track.releaseYear);
      if (!selectedEras.includes(eraId)) return false;
    }
    return true;
  });
}

export function getHitsterDeckLabel(state) {
  if (state.hitsterSource === "players") return "Player Picks";
  if (state.hitsterSource === "playlist") {
    return state.hitsterPlaylistName ? `Playlist: ${state.hitsterPlaylistName}` : "Custom Playlist";
  }
  const genreLabels = (state.hitsterGenres || [])
    .map((id) => HITSTER_GENRES.find((g) => g.id === id)?.label)
    .filter(Boolean);
  const eraLabels = (state.hitsterEras || [])
    .map((id) => HITSTER_ERAS.find((e) => e.id === id)?.label)
    .filter(Boolean);

  if (genreLabels.length === 0 && eraLabels.length === 0) return "All Hits (1960s–2020s)";
  const parts = [];
  if (genreLabels.length > 0) parts.push(genreLabels.join(" + "));
  if (eraLabels.length > 0) parts.push(eraLabels.join(", "));
  return parts.join(" · ");
}

export function computeHitsterRangeAndAnchor(tracks, selectedEras = []) {
  const years = (tracks || [])
    .map((t) => Number(t.releaseYear))
    .filter((y) => Number.isInteger(y) && y >= 1900 && y <= 2035)
    .sort((a, b) => a - b);

  if (years.length > 0) {
    const minY = years[0];
    const maxY = years[years.length - 1];
    const median = years[Math.floor(years.length / 2)];
    // If wide range covering 1980-2020, keep familiar 2000 anchor; otherwise center on median!
    const anchor = minY <= 1985 && maxY >= 2015 ? 2000 : median;
    return {
      minYear: Math.max(1950, minY - 2),
      maxYear: Math.min(2026, maxY + 1),
      anchorYear: anchor,
    };
  }

  if (Array.isArray(selectedEras) && selectedEras.length > 0) {
    const matched = HITSTER_ERAS.filter((e) => selectedEras.includes(e.id));
    if (matched.length > 0) {
      const minY = Math.min(...matched.map((e) => e.minYear));
      const maxY = Math.max(...matched.map((e) => e.maxYear));
      return {
        minYear: minY,
        maxYear: maxY,
        anchorYear: Math.round((minY + maxY) / 2),
      };
    }
  }

  return { minYear: 1960, maxYear: 2026, anchorYear: 2000 };
}

export function populateHitsterDeck(state) {
  const pool = getFilteredHitsterPool(state);
  if (pool.length === 0) {
    return {
      ok: false,
      error:
        state.hitsterSource === "playlist"
          ? "Load a Spotify playlist (or paste tracks) before starting."
          : "No songs match that genre & era combination. Broaden your filter.",
    };
  }

  const desired = Math.max(4, Math.min(25, Number(state.hitsterRoundCount) || 10));
  const count = Math.min(desired, pool.length);

  // Prefer songs not played recently so repeat game nights feel fresh
  const recentSet = new Set(loadRecentHitsterKeys());
  const fresh = shuffleArray(pool.filter((t) => !recentSet.has(getTrackKey(t))));
  const repeats = shuffleArray(pool.filter((t) => recentSet.has(getTrackKey(t))));
  const picked = [...fresh, ...repeats].slice(0, count);

  if (state.hitsterSource === "random") {
    recordRecentHitsterKeys(picked.map(getTrackKey));
  }

  const { minYear, maxYear, anchorYear } = computeHitsterRangeAndAnchor(
    picked,
    state.hitsterSource === "random" ? state.hitsterEras : []
  );
  state.hitsterYearMin = minYear;
  state.hitsterYearMax = maxYear;
  state.hitsterAnchorYear = anchorYear;

  state.slips = picked.map((t) => ({
    id: uid("hit"),
    playerId: null,
    title: t.title,
    artist: t.artist,
    album: t.album || "",
    albumType: t.albumType || "",
    artwork: t.artwork || "",
    releaseYear: t.releaseYear || null,
    albumReleaseYear: t.albumReleaseYear || null,
    originalYearFixed: Boolean(t.originalYearFixed),
    spotifyId: t.spotifyId || "",
    spotifyUri: t.spotifyUri || (t.spotifyId ? `spotify:track:${t.spotifyId}` : ""),
    spotifyUrl: t.spotifyUrl || (t.spotifyId ? `https://open.spotify.com/track/${t.spotifyId}` : ""),
    previewUrl: t.previewUrl || "",
  }));
  state.potOrder = state.slips.map((s) => s.id);
  return { ok: true, count: state.slips.length };
}

export function populateRandomHitsterDeck(state) {
  return populateHitsterDeck(state);
}

/* ==========================================================================
   Music Mr. White Role / Pair Dealing (3 Groups: Civilians, Undercovers, Mr. White)
   ========================================================================== */

export function isClassicMrWhite(state) {
  return state.gameVariant === "mr_white" && state.mrWhiteStyle !== "theme_bring";
}

export function getMrWhiteRoleLabel(role) {
  if (role === "mr_white") return "Mr. White";
  if (role === "undercover") return "Undercover";
  return "Civilian";
}

export function computeMrWhiteRoleCounts(playerCount, state = {}) {
  const n = Math.max(0, Number(playerCount) || 0);
  if (n < 3) {
    return {
      civilians: n,
      undercovers: 0,
      mrWhites: 0,
      valid: false,
      maxUndercovers: 0,
      maxMrWhites: 0,
    };
  }

  const auto = state.mrWhiteAutoRoles !== false;
  let undercovers = 0;
  let mrWhites = 0;

  if (auto) {
    if (n === 3) {
      undercovers = 0;
      mrWhites = 1;
    } else if (n <= 6) {
      undercovers = 1;
      mrWhites = 1;
    } else if (n <= 9) {
      undercovers = 2;
      mrWhites = 1;
    } else if (n === 10) {
      undercovers = 2;
      mrWhites = 2;
    } else {
      mrWhites = 2;
      undercovers = Math.min(Math.floor((n - 3) / 3), Math.floor((n - mrWhites - 1) / 2));
    }
  } else {
    const rawMw = Math.max(0, Number(state.mrWhiteMrWhiteCount ?? 1) || 0);
    const rawUc = Math.max(0, Number(state.mrWhiteUndercoverCount ?? 1) || 0);
    // Guarantee civilians >= 2, civilians > undercovers, and undercovers + mrWhites >= 1
    mrWhites = Math.min(rawMw, Math.max(0, n - 2));
    const maxUcForMw = Math.max(0, Math.min(n - mrWhites - 2, Math.floor((n - mrWhites - 1) / 2)));
    undercovers = Math.min(rawUc, maxUcForMw);
    if (undercovers + mrWhites === 0) {
      mrWhites = 1;
    }
  }

  const civilians = n - undercovers - mrWhites;
  const maxUndercovers = Math.max(0, Math.min(n - mrWhites - 2, Math.floor((n - mrWhites - 1) / 2)));
  const maxMrWhites = Math.max(0, Math.min(n - undercovers - 2, n - 2 * undercovers - 1));

  return {
    civilians,
    undercovers,
    mrWhites,
    valid: civilians >= 2 && civilians > undercovers && undercovers + mrWhites >= 1,
    maxUndercovers,
    maxMrWhites,
  };
}

export function setMrWhiteManualCounts(state, nextUndercovers, nextMrWhites) {
  const n = Math.max(state.players.length, 4); // Allow configuring before players join Live Lobby
  let mw = Math.max(0, Math.min(Number(nextMrWhites) || 0, Math.max(0, n - 2)));
  let uc = Math.max(0, Number(nextUndercovers) || 0);

  if (state.players.length >= 3) {
    const actualN = state.players.length;
    mw = Math.min(mw, Math.max(0, actualN - 2));
    const maxUc = Math.max(0, Math.min(actualN - mw - 2, Math.floor((actualN - mw - 1) / 2)));
    uc = Math.min(uc, maxUc);
    if (uc + mw === 0) {
      if (nextUndercovers === 0 && nextMrWhites === 0) {
        mw = 1;
      } else {
        mw = Math.max(1, mw);
      }
    }
  } else {
    // Live Lobby pre-join bounds (sensible defaults up to 6 each, at least 1 total)
    uc = Math.min(uc, 6);
    mw = Math.min(mw, 4);
    if (uc + mw === 0) mw = 1;
  }

  state.mrWhiteAutoRoles = false;
  state.mrWhiteUndercoverCount = uc;
  state.mrWhiteMrWhiteCount = mw;
}

export function buildMrWhiteSpeakingOrder(aliveIds, roles = {}, { protectMrWhiteFirst = true } = {}) {
  const order = shuffleArray([...aliveIds]);
  if (protectMrWhiteFirst && order.length >= 2 && roles[order[0]] === "mr_white") {
    const safeIndices = [];
    for (let i = 1; i < order.length; i++) {
      if (roles[order[i]] !== "mr_white") safeIndices.push(i);
    }
    if (safeIndices.length > 0) {
      const swapIdx = safeIndices[Math.floor(Math.random() * safeIndices.length)];
      [order[0], order[swapIdx]] = [order[swapIdx], order[0]];
    }
  }
  return order;
}

export function getMrWhiteAliveStats(state) {
  const mrw = state.mrWhite || {};
  const roles = mrw.roles || {};
  const aliveIds = Array.isArray(mrw.aliveIds) ? mrw.aliveIds : [];
  let aliveCivilians = 0;
  let aliveUndercovers = 0;
  let aliveMrWhites = 0;
  for (const pid of aliveIds) {
    const r = roles[pid] || "civilian";
    if (r === "undercover") aliveUndercovers++;
    else if (r === "mr_white") aliveMrWhites++;
    else aliveCivilians++;
  }
  let startingCivilians = 0;
  let startingUndercovers = 0;
  let startingMrWhites = 0;
  for (const r of Object.values(roles)) {
    if (r === "undercover") startingUndercovers++;
    else if (r === "mr_white") startingMrWhites++;
    else startingCivilians++;
  }
  return {
    aliveIds,
    aliveCivilians,
    aliveUndercovers,
    aliveMrWhites,
    aliveInfiltrators: aliveUndercovers + aliveMrWhites,
    totalAlive: aliveIds.length,
    startingCivilians,
    startingUndercovers,
    startingMrWhites,
  };
}

export function getMrWhiteEligibleTargets(state, voterId = null) {
  const mrw = state.mrWhite || {};
  const aliveSet = new Set(mrw.aliveIds || []);
  const base =
    Array.isArray(mrw.tieCandidates) && mrw.tieCandidates.length > 0
      ? mrw.tieCandidates.filter((id) => aliveSet.has(id))
      : [...aliveSet];
  if (!voterId) return base;
  const filtered = base.filter((id) => id !== voterId);
  return filtered.length > 0 ? filtered : base;
}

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

function parseCustomSongLine(raw, fallbackArtist) {
  const clean = String(raw || "").trim();
  if (!clean) return null;
  if (clean.includes(" - ")) {
    const [t, ...rest] = clean.split(" - ");
    return { title: t.trim(), artist: rest.join(" - ").trim() || fallbackArtist, releaseYear: null };
  }
  return { title: clean, artist: fallbackArtist, releaseYear: null };
}

function pickMrWhiteSongPair(state, { needUndercoverSong = true } = {}) {
  const customA = parseCustomSongLine(state.mrWhiteCustomSongA, "Civilian Track");
  const customB = parseCustomSongLine(state.mrWhiteCustomSongB, "Undercover Track");
  if (customA && (!needUndercoverSong || customB)) {
    return {
      vibe: "Custom song pair",
      civilianSong: customA,
      undercoverSong: needUndercoverSong ? customB : null,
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

  // Randomly swap songA / songB so repeat players can't memorize which is the Civilian song
  const flip = Math.random() < 0.5;
  const civilianSong = { ...(flip ? pair.songB : pair.songA) };
  const undercoverSong = needUndercoverSong ? { ...(flip ? pair.songA : pair.songB) } : null;
  return { vibe: pair.vibe, civilianSong, undercoverSong };
}

export function assignMrWhiteRoles(state) {
  if (state.players.length < 3) {
    return { ok: false, error: "Music Mr. White needs at least 3 players." };
  }

  if (state.mrWhiteStyle === "theme_bring") {
    const mrWhitePlayer = state.players[Math.floor(Math.random() * state.players.length)];
    const roles = {};
    for (const p of state.players) {
      roles[p.id] = p.id === mrWhitePlayer.id ? "mr_white" : "civilian";
    }
    const order = buildMrWhiteSpeakingOrder(
      state.players.map((p) => p.id),
      roles,
      { protectMrWhiteFirst: Boolean(state.mrWhiteProtectFirstSpeaker) }
    );
    const theme = pickMrWhiteTheme(state);
    state.mrWhite = {
      ...state.mrWhite,
      roundNumber: (state.mrWhite?.roundNumber || 0) + 1,
      clueRound: 1,
      theme,
      pairVibe: "",
      civilianSong: null,
      undercoverSong: null,
      impostorSong: null,
      roles,
      mrWhiteId: mrWhitePlayer.id,
      aliveIds: state.players.map((p) => p.id),
      eliminated: [],
      speakingOrder: order,
      cardsSeenIds: [],
      listenIndex: 0,
      tieCandidates: [],
      revoteCount: 0,
      lastVoteTally: {},
      lastEliminatedId: null,
      lastEliminatedRole: null,
      lastEliminatedSkipped: false,
      pendingMrWhiteGuessId: null,
      mrWhiteGuessText: "",
      mrWhiteGuessAutoMatch: null,
      matchOver: false,
      winnerTeam: null,
      winnerReason: "",
      winnerIds: [],
      scoringFinalized: false,
      accusedId: null,
      caughtMrWhite: false,
      themeGuessResolved: false,
      mrWhiteGuessedTheme: false,
    };
    return { ok: true, mrWhiteId: mrWhitePlayer.id };
  }

  const counts = computeMrWhiteRoleCounts(state.players.length, state);
  if (!counts.valid) {
    return { ok: false, error: "Music Mr. White needs at least 3 players (and fewer Undercovers than Civilians)." };
  }

  const shuffledIds = shuffleArray(state.players.map((p) => p.id));
  const roles = {};
  let cursor = 0;
  let firstMrWhiteId = null;
  for (let i = 0; i < counts.mrWhites; i++) {
    const pid = shuffledIds[cursor++];
    roles[pid] = "mr_white";
    if (!firstMrWhiteId) firstMrWhiteId = pid;
  }
  for (let i = 0; i < counts.undercovers; i++) {
    roles[shuffledIds[cursor++]] = "undercover";
  }
  while (cursor < shuffledIds.length) {
    roles[shuffledIds[cursor++]] = "civilian";
  }

  const aliveIds = state.players.map((p) => p.id);
  const order = buildMrWhiteSpeakingOrder(aliveIds, roles, {
    protectMrWhiteFirst: Boolean(state.mrWhiteProtectFirstSpeaker),
  });
  const { vibe, civilianSong, undercoverSong } = pickMrWhiteSongPair(state, {
    needUndercoverSong: counts.undercovers > 0,
  });

  state.mrWhite = {
    ...state.mrWhite,
    roundNumber: (state.mrWhite?.roundNumber || 0) + 1,
    clueRound: 1,
    theme: `${civilianSong.title} - ${civilianSong.artist}`,
    pairVibe: vibe,
    civilianSong,
    undercoverSong,
    impostorSong: undercoverSong,
    roles,
    mrWhiteId: firstMrWhiteId,
    aliveIds,
    eliminated: [],
    speakingOrder: order,
    cardsSeenIds: [],
    listenIndex: 0,
    tieCandidates: [],
    revoteCount: 0,
    lastVoteTally: {},
    lastEliminatedId: null,
    lastEliminatedRole: null,
    lastEliminatedSkipped: false,
    pendingMrWhiteGuessId: null,
    mrWhiteGuessText: "",
    mrWhiteGuessAutoMatch: null,
    matchOver: false,
    winnerTeam: null,
    winnerReason: "",
    winnerIds: [],
    scoringFinalized: false,
    accusedId: null,
    caughtMrWhite: false,
    themeGuessResolved: false,
    mrWhiteGuessedTheme: false,
  };

  return { ok: true, counts, mrWhiteId: firstMrWhiteId };
}

/* ==========================================================================
   Phase Transitions
   ========================================================================== */

export function startCollectionPhase(state) {
  const isInstantHitster = state.gameVariant === "hitster" && state.hitsterSource !== "players";
  const minPlayers = state.gameVariant === "mr_white" ? 3 : isInstantHitster ? 1 : 2;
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

  // Hitster Curated Decks & My Playlist skip song submission completely!
  if (isInstantHitster) {
    const deckRes = populateHitsterDeck(state);
    if (!deckRes.ok) return deckRes;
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
  if (state.gameVariant === "hitster" && state.hitsterSource === "players") {
    const { minYear, maxYear, anchorYear } = computeHitsterRangeAndAnchor(state.slips);
    state.hitsterYearMin = minYear;
    state.hitsterYearMax = maxYear;
    state.hitsterAnchorYear = anchorYear;
  }

  const anchorYear = state.hitsterAnchorYear || 2000;
  for (const p of state.players) {
    if (!preserveScores) {
      state.scores[p.id] = 0;
      state.doubleDownChips[p.id] = 2;
      state.timelines[p.id] = createStarterTimeline(anchorYear);
    } else {
      ensurePlayerExtras(state, p.id);
    }
  }
  const hasValidRoles =
    state.mrWhite?.roles &&
    Object.keys(state.mrWhite.roles).length === state.players.length &&
    state.players.every((p) => Boolean(state.mrWhite.roles[p.id]));
  if (!hasValidRoles) {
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
  if (state.gameVariant === "hitster" && state.hitsterSource === "players") {
    const { minYear, maxYear, anchorYear } = computeHitsterRangeAndAnchor(state.slips);
    state.hitsterYearMin = minYear;
    state.hitsterYearMax = maxYear;
    state.hitsterAnchorYear = anchorYear;
  }

  const anchorYear = state.hitsterAnchorYear || 2000;
  for (const p of state.players) {
    if (!preserveScores) {
      state.scores[p.id] = 0;
      state.doubleDownChips[p.id] = 2;
      state.timelines[p.id] = createStarterTimeline(anchorYear);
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

export function isTimelinePlacementValid(timeline, slotIndex, actualYear, graceYears = 0) {
  if (!Number.isInteger(actualYear)) return false;
  const cards = Array.isArray(timeline) ? timeline : createStarterTimeline();
  const idx = Number(slotIndex);
  if (!Number.isInteger(idx) || idx < 0 || idx > cards.length) return false;
  const grace = Math.max(0, Number(graceYears) || 0);
  const prevYear = idx > 0 ? cards[idx - 1].year : -Infinity;
  const nextYear = idx < cards.length ? cards[idx].year : Infinity;
  return actualYear >= prevYear - grace && actualYear <= nextYear + grace;
}

function normalizeGuessString(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*\([^)]*\)/g, " ")
    .replace(/\s*\[[^\]]*\]/g, " ")
    .replace(/\s*[-–—]\s*(?:(?:\d{4}\s+)?remaster(?:ed)?|radio\s+edit|single\s+version|live.*)$/i, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(the|a|an)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function levenshteinDistance(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function isFuzzyMusicMatch(guessRaw, targetRaw) {
  const guess = normalizeGuessString(guessRaw);
  const target = normalizeGuessString(targetRaw);
  if (!guess || guess.length < 2 || !target) return false;
  if (guess === target) return true;
  if (guess.length >= 4 && (target.includes(guess) || guess.includes(target))) {
    // Ensure a short random word doesn't match a huge phrase unfairly
    const ratio = Math.min(guess.length, target.length) / Math.max(guess.length, target.length);
    if (ratio >= 0.45) return true;
  }
  const maxDist = target.length <= 5 ? 1 : target.length <= 12 ? 2 : 3;
  return levenshteinDistance(guess, target) <= maxDist;
}

export function evaluateHitsterBonusGuess(slip, artistGuess, titleGuess) {
  if (!slip) return { artistMatched: false, titleMatched: false, bonusPoints: 0, earnedChip: false };

  // Split featured artists so guessing "Bruno Mars" or "Mark Ronson" both count for "Mark Ronson ft. Bruno Mars"
  const artistParts = String(slip.artist || "")
    .split(/,|&|\bfeat\.?\b|\bft\.?\b|\bx\b|\bwith\b/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const artistTargets = [slip.artist, ...artistParts];

  const artistMatched = Boolean(
    artistGuess && artistTargets.some((t) => isFuzzyMusicMatch(artistGuess, t))
  );
  const titleMatched = Boolean(titleGuess && isFuzzyMusicMatch(titleGuess, slip.title));

  const bonusPoints = (artistMatched ? 1 : 0) + (titleMatched ? 1 : 0);
  const earnedChip = artistMatched && titleMatched;
  return { artistMatched, titleMatched, bonusPoints, earnedChip };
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
  // In classic Mr. White elimination voting, only alive players may vote for eligible targets
  if (isClassicMrWhite(state) && state.roundSubPhase === "mrwhite_vote") {
    const aliveIds = state.mrWhite?.aliveIds || [];
    if (!aliveIds.includes(voterId)) return;
  }

  const prev = state.currentVoteMeta[voterId] || {};
  const data =
    typeof payload === "string"
      ? { ...prev, guessedPlayerId: payload }
      : { ...prev, ...payload };

  let guessedId = data.guessedPlayerId || "";
  if (isClassicMrWhite(state) && state.roundSubPhase === "mrwhite_vote" && guessedId) {
    const eligible = getMrWhiteEligibleTargets(state, voterId);
    if (!eligible.includes(guessedId)) {
      guessedId = "";
    }
  }
  const yearGuess =
    data.yearGuess !== undefined && data.yearGuess !== null && data.yearGuess !== ""
      ? Number(data.yearGuess)
      : null;
  const timelineSlot =
    data.timelineSlot !== undefined && data.timelineSlot !== null && data.timelineSlot !== ""
      ? Number(data.timelineSlot)
      : null;
  const artistGuess = String(data.artistGuess ?? "").trim().slice(0, 80);
  const titleGuess = String(data.titleGuess ?? "").trim().slice(0, 80);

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
    artistGuess,
    titleGuess,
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
    let artistMatched = false;
    let titleMatched = false;
    let bonusDelta = 0;
    let earnedChip = false;

    if (hitsterMode) {
      // Standalone Hitster scoring (Timeline OR Year Guess)
      let hitsterSuccess = false;
      const graceYears = Number(state.hitsterYearGrace) || 0;
      if (state.hitsterStyle === "timeline" && actualYear && Number.isInteger(meta.timelineSlot)) {
        const tl = state.timelines[voter.id] || createStarterTimeline(state.hitsterAnchorYear || 2000);
        if (isTimelinePlacementValid(tl, meta.timelineSlot, actualYear, graceYears)) {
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

      // Optional Artist & Title bonus (like Hitster tokens!)
      if (state.hitsterBonusGuessEnabled && (meta.artistGuess || meta.titleGuess)) {
        const bonusRes = evaluateHitsterBonusGuess(slip, meta.artistGuess, meta.titleGuess);
        artistMatched = bonusRes.artistMatched;
        titleMatched = bonusRes.titleMatched;
        bonusDelta = bonusRes.bonusPoints;
        if (bonusRes.earnedChip && state.doubleDownEnabled) {
          earnedChip = true;
          state.doubleDownChips[voter.id] = (state.doubleDownChips[voter.id] ?? 0) + 1;
        }
      }

      // Apply Double Down & Fast Finger Speed Bonus to Hitster hit!
      if (state.doubleDownEnabled && meta.doubleDown && hasAnySubmission && chipsLeft > 0) {
        usedDoubleDown = true;
        state.doubleDownChips[voter.id] = Math.max(0, (state.doubleDownChips[voter.id] ?? chipsLeft) - 1);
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

    const totalDelta = whoDelta + yearDelta + timelineDelta + bonusDelta;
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
      artistGuess: meta.artistGuess || "",
      titleGuess: meta.titleGuess || "",
      artistMatched,
      titleMatched,
      bonusDelta,
      earnedChip,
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
    youtubeId: slip.youtubeId || "",
    youtubeUrl: slip.youtubeUrl || "",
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
  if (state.mrWhite) {
    state.mrWhite.tieCandidates = [];
    state.mrWhite.revoteCount = 0;
  }
}

export function isMrWhiteSongGuessCorrect(guessRaw, civilianSong) {
  if (!civilianSong) return false;
  const guessClean = normalizeGuessString(guessRaw);
  const titleClean = normalizeGuessString(civilianSong.title);
  if (!guessClean || !titleClean) return false;

  if (isFuzzyMusicMatch(guessRaw, civilianSong.title)) return true;
  const combined = `${civilianSong.title} ${civilianSong.artist || ""}`.trim();
  if (isFuzzyMusicMatch(guessRaw, combined)) return true;

  // Handle "Title - Artist" or "Title by Artist"
  const splitParts = String(guessRaw || "").split(/\s*[-–—]\s*|\s+by\s+/i).map((s) => s.trim()).filter(Boolean);
  for (const part of splitParts) {
    if (isFuzzyMusicMatch(part, civilianSong.title)) return true;
  }

  // Handle full title embedded inside a longer phrase like "I think it's Dancing Queen by ABBA"
  if (titleClean.length >= 4 && guessClean.includes(titleClean)) return true;
  return false;
}

export function tallyMrWhiteEliminationVote(state) {
  const mrw = state.mrWhite;
  if (!mrw) return { ok: false, error: "No active Mr. White match." };
  const aliveSet = new Set(mrw.aliveIds || []);
  const eligibleBase = new Set(getMrWhiteEligibleTargets(state));

  const tally = {};
  for (const [voterId, targetId] of Object.entries(state.currentVotes || {})) {
    if (!aliveSet.has(voterId)) continue;
    if (!targetId || targetId === "hitster_locked" || targetId === voterId) continue;
    if (!eligibleBase.has(targetId)) continue;
    tally[targetId] = (tally[targetId] || 0) + 1;
  }

  mrw.lastVoteTally = tally;
  const entries = Object.entries(tally);
  if (entries.length === 0) {
    return { ok: false, error: "Cast at least one vote before tallying." };
  }

  let maxVotes = 0;
  for (const [, count] of entries) {
    if (count > maxVotes) maxVotes = count;
  }
  const topIds = entries.filter(([, count]) => count === maxVotes).map(([pid]) => pid);

  // Handle voting ties
  if (topIds.length > 1) {
    if (state.mrWhiteTieRule === "skip") {
      mrw.tieCandidates = [];
      mrw.revoteCount = 0;
      mrw.lastEliminatedId = null;
      mrw.lastEliminatedRole = null;
      mrw.lastEliminatedSkipped = true;
      mrw.pendingMrWhiteGuessId = null;
      state.roundSubPhase = "mrwhite_eliminated";
      return { ok: true, outcome: "tie_skip", tiedIds: topIds, maxVotes, tally };
    }
    mrw.tieCandidates = topIds;
    mrw.revoteCount = (mrw.revoteCount || 0) + 1;
    state.roundSubPhase = "mrwhite_tie";
    return { ok: true, outcome: "tie_revote", tiedIds: topIds, maxVotes, tally };
  }

  // Single player eliminated
  const victimId = topIds[0];
  const victimRole = mrw.roles?.[victimId] || "civilian";
  mrw.aliveIds = (mrw.aliveIds || []).filter((id) => id !== victimId);
  mrw.eliminated = [
    ...(mrw.eliminated || []),
    {
      playerId: victimId,
      role: victimRole,
      clueRound: mrw.clueRound || 1,
      votesReceived: maxVotes,
      guessedCorrectly: null,
    },
  ];
  mrw.lastEliminatedId = victimId;
  mrw.lastEliminatedRole = victimRole;
  mrw.lastEliminatedSkipped = false;
  mrw.tieCandidates = [];
  mrw.revoteCount = 0;
  mrw.accusedId = victimId;
  mrw.mrWhiteGuessText = "";
  mrw.mrWhiteGuessAutoMatch = null;

  // Classic Mr. White rule: eliminated Mr. White gets one last chance to guess the Civilians' song!
  if (victimRole === "mr_white" && state.mrWhiteLastChanceEnabled) {
    mrw.pendingMrWhiteGuessId = victimId;
    mrw.caughtMrWhite = true;
    mrw.themeGuessResolved = false;
    state.roundSubPhase = "mrwhite_eliminated";
    return { ok: true, outcome: "mr_white_guess", victimId, victimRole, maxVotes, tally };
  }

  mrw.pendingMrWhiteGuessId = null;
  const ended = evaluateAndMaybeFinishMrWhiteMatch(state);
  state.roundSubPhase = ended ? "mrwhite_reveal" : "mrwhite_eliminated";
  return {
    ok: true,
    outcome: ended ? "match_over" : "eliminated",
    victimId,
    victimRole,
    maxVotes,
    tally,
  };
}

export function startMrWhiteTieRevote(state) {
  state.roundSubPhase = "mrwhite_vote";
  state.roundStartedAt = Date.now();
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
}

export function skipMrWhiteTieElimination(state) {
  if (!state.mrWhite) return;
  state.mrWhite.tieCandidates = [];
  state.mrWhite.revoteCount = 0;
  state.mrWhite.lastEliminatedId = null;
  state.mrWhite.lastEliminatedRole = null;
  state.mrWhite.lastEliminatedSkipped = true;
  advanceMrWhiteClueRound(state);
}

export function submitMrWhiteLastChanceGuess(state, guessText) {
  const mrw = state.mrWhite;
  if (!mrw || !mrw.pendingMrWhiteGuessId) return { ok: false, matched: false };
  const clean = String(guessText || "").trim().slice(0, 120);
  mrw.mrWhiteGuessText = clean;
  const matched = isMrWhiteSongGuessCorrect(clean, mrw.civilianSong);
  mrw.mrWhiteGuessAutoMatch = matched;
  if (matched) {
    resolveMrWhiteLastChanceGuess(state, true);
  }
  return { ok: true, matched, guessText: clean };
}

export function resolveMrWhiteLastChanceGuess(state, guessedCorrectly) {
  const mrw = state.mrWhite;
  if (!mrw || !mrw.pendingMrWhiteGuessId) return { matchOver: Boolean(mrw?.matchOver) };
  const pid = mrw.pendingMrWhiteGuessId;
  const player = getPlayerById(state, pid);
  const entry = (mrw.eliminated || []).find((e) => e.playerId === pid);
  if (entry) entry.guessedCorrectly = Boolean(guessedCorrectly);

  mrw.pendingMrWhiteGuessId = null;
  mrw.mrWhiteGuessedTheme = Boolean(guessedCorrectly);

  if (guessedCorrectly) {
    finishClassicMrWhiteMatch(state, {
      winnerTeam: "mr_white",
      winnerIds: [pid],
      winnerReason: `${player?.name || "Mr. White"} guessed the Civilians' song and stole the win!`,
    });
    state.roundSubPhase = "mrwhite_reveal";
    return { matchOver: true, winnerTeam: "mr_white" };
  }

  const ended = evaluateAndMaybeFinishMrWhiteMatch(state);
  state.roundSubPhase = ended ? "mrwhite_reveal" : "mrwhite_eliminated";
  return { matchOver: ended, winnerTeam: mrw.winnerTeam };
}

export function evaluateAndMaybeFinishMrWhiteMatch(state) {
  const mrw = state.mrWhite;
  if (!mrw) return false;
  if (mrw.matchOver) return true;

  const stats = getMrWhiteAliveStats(state);
  const roles = mrw.roles || {};

  // 1) All Undercovers & Mr. Whites eliminated -> Civilians win!
  if (stats.aliveUndercovers === 0 && stats.aliveMrWhites === 0) {
    const winnerIds = state.players.filter((p) => (roles[p.id] || "civilian") === "civilian").map((p) => p.id);
    finishClassicMrWhiteMatch(state, {
      winnerTeam: "civilians",
      winnerIds,
      winnerReason: "Every Undercover and Mr. White has been eliminated!",
    });
    return true;
  }

  // 2) Only 1 Civilian (or fewer) remains while infiltrators are alive -> Infiltrators win!
  if (stats.aliveCivilians <= 1 && stats.aliveInfiltrators > 0) {
    if (stats.aliveUndercovers > 0 && stats.aliveMrWhites === 0) {
      const winnerIds = state.players.filter((p) => roles[p.id] === "undercover").map((p) => p.id);
      finishClassicMrWhiteMatch(state, {
        winnerTeam: "undercovers",
        winnerIds,
        winnerReason: "Only 1 Civilian remained — the Undercovers take the win!",
      });
    } else if (stats.aliveMrWhites > 0 && stats.aliveUndercovers === 0) {
      const winnerIds = state.players.filter((p) => roles[p.id] === "mr_white").map((p) => p.id);
      finishClassicMrWhiteMatch(state, {
        winnerTeam: "mr_white",
        winnerIds,
        winnerReason: "Mr. White survived until the end!",
      });
    } else {
      const winnerIds = state.players.filter((p) => (roles[p.id] || "civilian") !== "civilian").map((p) => p.id);
      finishClassicMrWhiteMatch(state, {
        winnerTeam: "infiltrators",
        winnerIds,
        winnerReason: "Only 1 Civilian remained — Undercovers & Mr. White win!",
      });
    }
    return true;
  }

  return false;
}

export function finishClassicMrWhiteMatch(state, { winnerTeam, winnerIds, winnerReason }) {
  const mrw = state.mrWhite;
  if (!mrw) return null;
  if (mrw.scoringFinalized) return state.roundHistory[state.roundHistory.length - 1] || null;

  mrw.matchOver = true;
  mrw.winnerTeam = winnerTeam;
  mrw.winnerIds = [...winnerIds];
  mrw.winnerReason = winnerReason;
  mrw.scoringFinalized = true;
  mrw.themeGuessResolved = true;

  const winnerSet = new Set(winnerIds);
  const aliveSet = new Set(mrw.aliveIds || []);
  const pointDeltas = {};
  const voteBreakdown = [];

  for (const p of state.players) {
    ensurePlayerExtras(state, p.id);
    const role = mrw.roles?.[p.id] || "civilian";
    let delta = 0;
    if (winnerSet.has(p.id)) {
      if (role === "mr_white") delta = 4;
      else if (role === "undercover") delta = 3;
      else delta = 2;
    }
    pointDeltas[p.id] = delta;
    state.scores[p.id] = Math.max(0, (state.scores[p.id] || 0) + delta);
    voteBreakdown.push({
      voterId: p.id,
      role,
      survived: aliveSet.has(p.id),
      isOwner: false,
      isCorrect: winnerSet.has(p.id),
      totalDelta: delta,
    });
  }

  const roundSlips = [mrw.civilianSong, mrw.undercoverSong].filter(Boolean);
  const record = {
    type: "mr_white",
    mrWhiteStyle: state.mrWhiteStyle,
    roundNumber: mrw.roundNumber,
    clueRoundsPlayed: mrw.clueRound || 1,
    theme: mrw.theme,
    civilianSong: mrw.civilianSong,
    undercoverSong: mrw.undercoverSong,
    impostorSong: mrw.undercoverSong,
    roles: { ...(mrw.roles || {}) },
    eliminated: [...(mrw.eliminated || [])],
    winnerTeam,
    winnerIds: [...winnerIds],
    winnerReason,
    slips: roundSlips,
    voteBreakdown,
    pointDeltas,
  };

  state.roundHistory.push(record);
  return record;
}

export function advanceMrWhiteClueRound(state) {
  const mrw = state.mrWhite;
  if (!mrw) return;
  mrw.clueRound = (mrw.clueRound || 1) + 1;
  mrw.speakingOrder = buildMrWhiteSpeakingOrder(mrw.aliveIds || [], mrw.roles || {}, {
    protectMrWhiteFirst: false,
  });
  mrw.tieCandidates = [];
  mrw.revoteCount = 0;
  mrw.lastVoteTally = {};
  mrw.lastEliminatedId = null;
  mrw.lastEliminatedRole = null;
  mrw.lastEliminatedSkipped = false;
  mrw.pendingMrWhiteGuessId = null;
  mrw.mrWhiteGuessText = "";
  mrw.mrWhiteGuessAutoMatch = null;
  state.currentVotes = {};
  state.currentVoteMeta = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
  state.roundStartedAt = null;
  state.roundSubPhase = "mrwhite_discuss";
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

  if (state.gameVariant === "hitster") {
    if (state.hitsterStyle === "timeline") {
      const bestHistorian = [...board].sort((a, b) => b.timelineCount - a.timelineCount)[0];
      if (bestHistorian && bestHistorian.timelineCount > 0) {
        awards.push({
          title: "Timeline champion",
          player: bestHistorian,
          detail: `${bestHistorian.timelineCount} ${bestHistorian.timelineCount === 1 ? "card" : "cards"} placed`,
        });
      }
    }

    // Music encyclopedia (most artist/title bonus points)
    const bonusStats = state.players
      .map((p) => {
        let hits = 0;
        let maxStreak = 0;
        let curStreak = 0;
        for (const r of state.roundHistory) {
          const entry = (r.voteBreakdown || []).find((v) => v.voterId === p.id);
          if (entry) {
            hits += entry.bonusDelta || 0;
            if (entry.isCorrect) {
              curStreak += 1;
              if (curStreak > maxStreak) maxStreak = curStreak;
            } else {
              curStreak = 0;
            }
          }
        }
        return { player: p, hits, maxStreak };
      });

    const topEncyclopedia = [...bonusStats].sort((a, b) => b.hits - a.hits)[0];
    if (topEncyclopedia && topEncyclopedia.hits > 0) {
      awards.push({
        title: "Music encyclopedia",
        player: topEncyclopedia.player,
        detail: `${topEncyclopedia.hits} artist & title bonus ${topEncyclopedia.hits === 1 ? "pt" : "pts"}`,
      });
    }

    const topStreak = [...bonusStats].sort((a, b) => b.maxStreak - a.maxStreak)[0];
    if (topStreak && topStreak.maxStreak >= 3) {
      awards.push({
        title: "Hot streak",
        player: topStreak.player,
        detail: `${topStreak.maxStreak} rounds right in a row`,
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

  const names = variant === "mr_white" ? ["Sanne", "Bram", "Noor", "Daan", "Lotte"] : ["Sanne", "Bram", "Noor", "Daan"];
  const added = names.map((n) => addPlayer(s, n).player);

  if (variant === "hitster") {
    s.hitsterSource = "random";
    s.hitsterStyle = "timeline";
    s.hitsterRoundCount = 8;
    s.hitsterGenres = [];
    s.hitsterEras = [];
    s.hitsterBonusGuessEnabled = true;
    populateHitsterDeck(s);
    finalizeAndShufflePot(s, { skipShuffle: true });
    return s;
  }

  if (variant === "mr_white") {
    s.mrWhiteStyle = "classic";
    s.mrWhiteAutoRoles = true;
    s.mrWhiteLastChanceEnabled = true;
    s.mrWhiteProtectFirstSpeaker = true;
    s.mrWhiteTieRule = "revote";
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
