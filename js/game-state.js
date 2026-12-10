/**
 * Core game state and pure rules engine for SongPot.
 * Supports Pass-the-Pot (single device) and Club Room (multi-phone LAN).
 */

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

const STORAGE_STATE_KEY = "songpot_saved_game_v1";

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

export function createInitialState() {
  return {
    phase: "lobby", // lobby | collect | pot_ready | round | finished
    mode: "pass",   // pass | room
    songsPerPlayer: 2,
    votingStyle: "table", // table | secret
    sneakyBonus: true,    // +1 to submitter if nobody guesses them
    hideTitleUntilReveal: false,
    players: [],
    slips: [],            // All song slips added to the pot
    potOrder: [],         // Shuffled slip IDs for the game
    collectPlayerIndex: 0,
    collectPrivacyOpen: false,
    roundIndex: 0,
    drawerIndex: 0,       // Cycles around players as the pot passes around the circle
    roundSubPhase: "draw", // draw | playing | reveal
    secretVoterIndex: 0,
    secretVoterOpen: false,
    currentVotes: {},     // { voterId: guessedPlayerId }
    activeTableVoterId: null,
    roundHistory: [],     // Completed rounds with votes & point deltas
    scores: {},           // { playerId: number }
    roomCode: null,
    lastPlaylistUrl: null,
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
    return { ...createInitialState(), ...parsed };
  } catch {
    return null;
  }
}

export function clearSavedGameState() {
  localStorage.removeItem(STORAGE_STATE_KEY);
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
  state.scores[player.id] = state.scores[player.id] || 0;
  return { ok: true, player };
}

export function removePlayer(state, playerId) {
  state.players = state.players.filter((p) => p.id !== playerId);
  state.slips = state.slips.filter((s) => s.playerId !== playerId);
  delete state.scores[playerId];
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

  const slip = {
    id: track.id || uid("slip"),
    playerId,
    title,
    artist,
    album: String(track.album || "").slice(0, 120),
    artwork: String(track.artwork || "").slice(0, 500),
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

export function startCollectionPhase(state) {
  if (state.players.length < 2) {
    return { ok: false, error: "Add at least 2 players to start." };
  }
  state.phase = "collect";
  state.collectPlayerIndex = 0;
  state.collectPrivacyOpen = false;
  return { ok: true };
}

export function finalizeAndShufflePot(state) {
  if (state.slips.length === 0) {
    return { ok: false, error: "Put at least 1 song slip in the pot before starting." };
  }
  state.potOrder = shuffleArray(state.slips.map((s) => s.id));
  state.roundIndex = 0;
  state.drawerIndex = 0;
  state.roundHistory = [];
  state.currentVotes = {};
  state.scores = {};
  for (const p of state.players) {
    state.scores[p.id] = 0;
  }
  state.phase = "pot_ready";
  return { ok: true };
}

export function beginRoundLoop(state) {
  state.phase = "round";
  state.roundIndex = 0;
  state.drawerIndex = 0;
  state.roundSubPhase = "draw";
  state.currentVotes = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
  state.activeTableVoterId = state.players[0]?.id || null;
}

export function getCurrentSlip(state) {
  const slipId = state.potOrder[state.roundIndex];
  if (!slipId) return null;
  return state.slips.find((s) => s.id === slipId) || null;
}

export function getCurrentDrawer(state) {
  if (state.players.length === 0) return null;
  return state.players[state.drawerIndex % state.players.length];
}

export function drawCurrentSlip(state) {
  const slip = getCurrentSlip(state);
  if (!slip) return null;
  state.roundSubPhase = "playing";
  state.currentVotes = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
  state.activeTableVoterId = state.players[0]?.id || null;
  return slip;
}

export function castVote(state, voterId, guessedPlayerId) {
  state.currentVotes[voterId] = guessedPlayerId;
}

export function revealCurrentRound(state) {
  const slip = getCurrentSlip(state);
  if (!slip) return null;
  const ownerId = slip.playerId;

  const pointDeltas = {};
  for (const p of state.players) pointDeltas[p.id] = 0;

  let correctGuessers = 0;
  const voteBreakdown = [];

  for (const voter of state.players) {
    const guessedId = state.currentVotes[voter.id] || null;
    const isOwner = voter.id === ownerId;
    const isCorrect = !isOwner && guessedId === ownerId;

    if (isCorrect) {
      correctGuessers++;
      pointDeltas[voter.id] += 1;
    }

    voteBreakdown.push({
      voterId: voter.id,
      guessedId,
      isOwner,
      isCorrect,
    });
  }

  let sneakyAwarded = false;
  const nonOwnerVoters = voteBreakdown.filter((v) => !v.isOwner && v.guessedId);
  if (state.sneakyBonus && nonOwnerVoters.length > 0 && correctGuessers === 0) {
    pointDeltas[ownerId] = (pointDeltas[ownerId] || 0) + 1;
    sneakyAwarded = true;
  }

  for (const [pid, delta] of Object.entries(pointDeltas)) {
    state.scores[pid] = (state.scores[pid] || 0) + delta;
  }

  const record = {
    roundNumber: state.roundIndex + 1,
    drawerId: getCurrentDrawer(state)?.id || null,
    slipId: slip.id,
    ownerId,
    title: slip.title,
    artist: slip.artist,
    artwork: slip.artwork,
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
  state.drawerIndex = (state.drawerIndex + 1) % Math.max(1, state.players.length);
  state.roundSubPhase = "draw";
  state.currentVotes = {};
  state.secretVoterIndex = 0;
  state.secretVoterOpen = false;
  state.activeTableVoterId = state.players[0]?.id || null;
  return true;
}

export function getSortedLeaderboard(state) {
  return [...state.players]
    .map((p) => {
      let correctCount = 0;
      let totalGuesses = 0;
      let timesFooledAll = 0;
      for (const r of state.roundHistory) {
        if (r.ownerId === p.id && r.sneakyAwarded) timesFooledAll++;
        const entry = r.voteBreakdown.find((v) => v.voterId === p.id);
        if (entry && !entry.isOwner && entry.guessedId) {
          totalGuesses++;
          if (entry.isCorrect) correctCount++;
        }
      }
      return {
        ...p,
        score: state.scores[p.id] || 0,
        correctCount,
        totalGuesses,
        timesFooledAll,
      };
    })
    .sort((a, b) => b.score - a.score || b.correctCount - a.correctCount || a.name.localeCompare(b.name));
}

export function computeClubAwards(state) {
  if (state.roundHistory.length === 0) return [];
  const board = getSortedLeaderboard(state);
  const awards = [];

  // Sharpest Ear: highest correct guesses
  const bestGuesser = [...board].sort((a, b) => b.correctCount - a.correctCount)[0];
  if (bestGuesser && bestGuesser.correctCount > 0) {
    awards.push({
      title: "Sharpest ear",
      player: bestGuesser,
      detail: `${bestGuesser.correctCount} right ${bestGuesser.correctCount === 1 ? "guess" : "guesses"}`,
    });
  }

  // Master of Disguise: lowest average detection on their own songs
  const ownerStats = state.players
    .map((p) => {
      const myRounds = state.roundHistory.filter((r) => r.ownerId === p.id);
      if (myRounds.length === 0) return null;
      const detected = myRounds.reduce((sum, r) => sum + r.correctGuessers, 0);
      return { player: p, detected, rounds: myRounds.length };
    })
    .filter(Boolean);

  if (ownerStats.length > 0) {
    const sneakiest = [...ownerStats].sort((a, b) => (a.detected / a.rounds) - (b.detected / b.rounds))[0];
    awards.push({
      title: "Master of disguise",
      player: sneakiest.player,
      detail: sneakiest.detected === 0
        ? "Nobody spotted their picks"
        : `Spotted only ${sneakiest.detected} ${sneakiest.detected === 1 ? "time" : "times"}`,
    });

    const mostObvious = [...ownerStats].sort((a, b) => (b.detected / b.rounds) - (a.detected / a.rounds))[0];
    if (mostObvious.detected > 0 && mostObvious.player.id !== sneakiest.player.id) {
      awards.push({
        title: "Signature taste",
        player: mostObvious.player,
        detail: `Guessed ${mostObvious.detected} ${mostObvious.detected === 1 ? "time" : "times"}`,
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
  state.drawerIndex = 0;
  state.roundSubPhase = "draw";
  state.currentVotes = {};
  state.roundHistory = [];
  state.lastPlaylistUrl = null;
  state.scores = {};
  for (const p of state.players) {
    state.scores[p.id] = 0;
  }
}

export function buildDemoClubState() {
  const s = createInitialState();
  s.songsPerPlayer = 2;
  s.sneakyBonus = true;
  s.votingStyle = "table";

  const names = ["Sanne", "Bram", "Noor", "Daan"];
  const added = names.map((n) => addPlayer(s, n).player);

  const demoTracks = [
    [
      { title: "Mr. Brightside", artist: "The Killers", album: "Hot Fuss" },
      { title: "September", artist: "Earth, Wind & Fire", album: "The Best of Earth, Wind & Fire" },
    ],
    [
      { title: "Take On Me", artist: "a-ha", album: "Hunting High and Low" },
      { title: "One More Time", artist: "Daft Punk", album: "Discovery" },
    ],
    [
      { title: "Dancing Queen", artist: "ABBA", album: "Arrival" },
      { title: "Dreams", artist: "Fleetwood Mac", album: "Rumours" },
    ],
    [
      { title: "Never Gonna Give You Up", artist: "Rick Astley", album: "Whenever You Need Somebody", spotifyId: "4cOdK2wGLETKBW3PvgPWqT" },
      { title: "Superstition", artist: "Stevie Wonder", album: "Talking Book" },
    ],
  ];

  added.forEach((player, i) => {
    demoTracks[i].forEach((track) => addSlipToPot(s, player.id, track));
  });

  finalizeAndShufflePot(s);
  return s;
}
