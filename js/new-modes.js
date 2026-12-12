/**
 * UI & Playback Controllers for Guilty Tracker's 3 New Gamemodes:
 * 1) Prompt Showdown (submit song to a funny prompt -> anonymous listen -> vote best fit)
 * 2) Audio Twist (Reverse Track, Speed/Pitch Warp, Double Track, Chaos Mix)
 * 3) Music Bingo (Multi-playlist compatible! 3x3 / 4x4 / 5x5 interactive Bingo cards + verification)
 */

import { HITSTER_ERAS, HITSTER_GENRES } from "./music-decks.js";
import {
  addSlipToPot,
  adjustTwistManualPoints,
  advanceBingoCall,
  advanceShowdownListen,
  advanceShowdownRound,
  advanceToNextRound,
  beginShowdownListening,
  castVote,
  claimMusicBingo,
  clearVote,
  finishMusicBingoGame,
  getAudioTwistDeckLabel,
  getAudioTwistPool,
  getAudioTwistStyleLabel,
  getBingoPatternLabel,
  getBingoPool,
  getBingoPoolLabel,
  getBingoRequiredItemCount,
  getBingoUniqueSquaresFromPool,
  getCurrentTwistRound,
  getInitials,
  getPlayerById,
  getSlipsByPlayer,
  getSortedLeaderboard,
  hasPlayerCompletedBingoPattern,
  removeSlipFromPot,
  rerollShowdownPrompt,
  revealCurrentBingoTrack,
  revealShowdownRound,
  revealTwistRound,
  startShowdownVoting,
  toggleBingoMark,
} from "./game-state.js";
import {
  buildSpotifyOpenUrl,
  getPublicSpotifyPlaylistTracks,
  getSpotifyPlaylistMeta,
  getSpotifyPlaylistTracks,
  parseSpotifyPlaylistLink,
  searchFallbackCatalog,
  searchTracksUnified,
} from "./spotify.js";
import { parseYouTubeVideoId } from "./youtube.js";
import { twistEngine } from "./audio-twist.js";
import {
  playPaperDraw,
  playRevealChord,
  playSlipDrop,
  playTimerEnd,
  playVoteLock,
} from "./audio-fx.js";

/* ==========================================================================
   Shared Multi-Playlist Importer (Spotify OAuth + Public Embed + Custom Text)
   ========================================================================== */

export async function addSpotifyPlaylistToMode(targetKey, playlistIdOrUrl, state, runtime, helpers, { knownName = "", knownUrl = "" } = {}) {
  const { showToast, saveGameState, render } = helpers;
  const raw = String(playlistIdOrUrl || "").trim();
  const parsedId = parseSpotifyPlaylistLink(raw) || (/^[A-Za-z0-9]{16,32}$/.test(raw) ? raw : "");
  if (!parsedId) {
    showToast("Paste a valid Spotify playlist link (open.spotify.com/playlist/...).", "error");
    return false;
  }

  const listProp = targetKey === "bingo" ? "bingoPlaylists" : "twistPlaylists";
  if (!Array.isArray(state[listProp])) state[listProp] = [];

  runtime.multiPlaylistLoading = true;
  render();

  try {
    let meta = null;
    let tracks = [];

    if (runtime.spotifyConnected) {
      try {
        const [m, t] = await Promise.all([
          knownName
            ? Promise.resolve({ id: parsedId, name: knownName, url: knownUrl || `https://open.spotify.com/playlist/${parsedId}` })
            : getSpotifyPlaylistMeta(parsedId).catch(() => ({
                id: parsedId,
                name: "Spotify Playlist",
                url: `https://open.spotify.com/playlist/${parsedId}`,
              })),
          getSpotifyPlaylistTracks(parsedId, { maxTracks: 200 }),
        ]);
        meta = m;
        tracks = t;
      } catch (oauthErr) {
        // Fallback to public embed endpoint if available
        try {
          const pub = await getPublicSpotifyPlaylistTracks(parsedId);
          meta = pub.meta;
          tracks = pub.tracks;
        } catch {
          throw oauthErr;
        }
      }
    } else {
      // Not connected to Spotify OAuth: try public Spotify playlist loader via server.py!
      const pub = await getPublicSpotifyPlaylistTracks(parsedId);
      meta = pub.meta;
      tracks = pub.tracks;
    }

    if (!tracks || tracks.length === 0) {
      showToast("No playable tracks found in that playlist.", "error");
      return false;
    }

    const entry = {
      id: meta?.id || parsedId,
      name: meta?.name || knownName || "Spotify Playlist",
      url: meta?.url || knownUrl || `https://open.spotify.com/playlist/${parsedId}`,
      ownerName: meta?.ownerName || "",
      tracks,
    };

    const existingIdx = state[listProp].findIndex((p) => p.id === entry.id);
    if (existingIdx >= 0) {
      state[listProp][existingIdx] = entry;
    } else {
      state[listProp].push(entry);
    }

    runtime.multiPlaylistUrlInput = "";
    saveGameState(state);
    showToast(`Added "${entry.name}" (${tracks.length} tracks)!`, "success");
    return true;
  } catch (err) {
    showToast(
      err?.message || "Could not load playlist. Connect Spotify (top bar) for private playlists or run server.py for public links.",
      "error"
    );
    return false;
  } finally {
    runtime.multiPlaylistLoading = false;
    render();
  }
}

export async function addCustomTextPlaylistToMode(targetKey, rawText, customName, state, runtime, helpers) {
  const { showToast, saveGameState, render } = helpers;
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 60);

  if (lines.length < 3) {
    showToast("Paste at least 3 songs (one per line, e.g. Song - Artist).", "error");
    return false;
  }

  const listProp = targetKey === "bingo" ? "bingoPlaylists" : "twistPlaylists";
  if (!Array.isArray(state[listProp])) state[listProp] = [];

  runtime.multiPlaylistLoading = true;
  render();

  try {
    const resolved = [];
    const seen = new Set();
    let idx = 0;

    async function worker() {
      while (idx < lines.length) {
        const line = lines[idx++];
        const cleaned = line.replace(/^\d+[.)]\s*/, "").trim();
        let fallbackTitle = cleaned;
        let fallbackArtist = "Custom Artist";
        if (cleaned.includes(" - ")) {
          const [t, ...rest] = cleaned.split(" - ");
          fallbackTitle = t.trim();
          fallbackArtist = rest.join(" - ").trim() || fallbackArtist;
        }
        try {
          const matches = await searchFallbackCatalog(cleaned.replace(/\s*[-–—]\s*/, " "));
          const picked = matches.length > 0 ? matches[0] : { title: fallbackTitle, artist: fallbackArtist, previewUrl: "" };
          const key = `${picked.title.toLowerCase()}::${picked.artist.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            resolved.push(picked);
          }
        } catch {
          const key = `${fallbackTitle.toLowerCase()}::${fallbackArtist.toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            resolved.push({ title: fallbackTitle, artist: fallbackArtist, previewUrl: "" });
          }
        }
      }
    }

    await Promise.all([worker(), worker(), worker(), worker()]);

    if (resolved.length === 0) {
      showToast("Couldn't parse any songs from that list.", "error");
      return false;
    }

    const label = String(customName || "").trim() || `Custom List #${state[listProp].length + 1}`;
    state[listProp].push({
      id: `custom_${Date.now()}`,
      name: label,
      url: "",
      ownerName: "Custom",
      tracks: resolved,
    });
    runtime.multiPlaylistTextDraft = "";
    runtime.multiPlaylistNameDraft = "";
    saveGameState(state);
    showToast(`Added "${label}" (${resolved.length} tracks)!`, "success");
    return true;
  } finally {
    runtime.multiPlaylistLoading = false;
    render();
  }
}

function renderMultiPlaylistMixerHtml(targetKey, state, runtime, helpers, { minRequiredText = "" } = {}) {
  const { esc } = helpers;
  const listProp = targetKey === "bingo" ? "bingoPlaylists" : "twistPlaylists";
  const playlists = Array.isArray(state[listProp]) ? state[listProp] : [];
  const pool = targetKey === "bingo" ? getBingoPool(state) : getAudioTwistPool(state);

  const optionsHtml = (runtime.spotifyPlaylists || [])
    .map(
      (pl) =>
        `<option value="${esc(pl.id)}">${esc(pl.name)}${pl.trackCount ? ` (${pl.trackCount})` : ""}</option>`
    )
    .join("");

  return `
    <div class="hitster-filter-box">
      <p class="small-note" style="margin-bottom: 10px;">
        Combine one or more playlists from anyone in the room! Paste any public Spotify playlist link, pick from your library, or paste a tracklist.
      </p>

      ${
        runtime.spotifyConnected
          ? `
        <div class="field">
          <label for="mp-spotify-select">Add one of your Spotify playlists</label>
          <div class="input-row">
            <select class="select-input" id="mp-spotify-select" ${runtime.multiPlaylistLoading ? "disabled" : ""}>
              <option value="">Choose a playlist from your library...</option>
              ${optionsHtml}
            </select>
            <button type="button" class="btn-secondary" id="btn-mp-refresh-spotify" ${runtime.multiPlaylistLoading ? "disabled" : ""}>Refresh</button>
          </div>
        </div>`
          : `
        <div class="notice-banner" style="margin-bottom: 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;">
          <span>Paste any public Spotify playlist link below, or connect Spotify to browse your own &amp; collaborative playlists.</span>
          <button type="button" class="btn-secondary" id="btn-mp-connect-spotify" style="min-height: 36px; padding: 0 14px;">Connect Spotify</button>
        </div>`
      }

      <div class="field" style="margin-top: 12px;">
        <label for="mp-url-input">Paste a friend's or your own Spotify playlist link</label>
        <form class="input-row" id="mp-url-form">
          <input type="text" id="mp-url-input" class="text-input" placeholder="https://open.spotify.com/playlist/..." value="${esc(runtime.multiPlaylistUrlInput || "")}" autocomplete="off" />
          <button type="submit" class="btn-secondary" ${runtime.multiPlaylistLoading ? "disabled" : ""}>
            ${runtime.multiPlaylistLoading ? "Loading..." : "+ Add playlist"}
          </button>
        </form>
      </div>

      ${
        playlists.length > 0
          ? `
        <div class="playlist-chips-list">
          ${playlists
            .map(
              (pl) => `
            <div class="playlist-chip-item">
              <div style="min-width: 0;">
                <strong>${esc(pl.name)}</strong>
                <span class="small-note">${pl.tracks?.length || 0} tracks${pl.ownerName ? ` · ${esc(pl.ownerName)}` : ""}</span>
              </div>
              <button type="button" class="btn-danger-link" data-mp-remove="${esc(pl.id)}">Remove</button>
            </div>`
            )
            .join("")}
        </div>
        <div class="deck-status-bar is-loaded" style="margin-top: 10px;">
          <span><strong>${pool.length}</strong> unique tracks combined from ${playlists.length} ${playlists.length === 1 ? "playlist" : "playlists"}${minRequiredText ? ` · ${esc(minRequiredText)}` : ""}</span>
          <button type="button" class="btn-danger-link" id="btn-mp-clear-all">Clear all</button>
        </div>`
          : `<p class="small-note" style="margin-top: 10px;">${runtime.multiPlaylistLoading ? "Loading playlist tracks..." : "No playlists added yet. Add 1 or mix several friends' playlists together!"}</p>`
      }

      <details style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border);">
        <summary class="small-note" style="cursor: pointer; font-weight: 600; color: var(--text);">Or paste a custom song list (works without Spotify)</summary>
        <div style="margin-top: 10px; display: flex; flex-direction: column; gap: 8px;">
          <input type="text" id="mp-custom-name" class="text-input" placeholder="Playlist label (e.g. Sanne's Favorites)" value="${esc(runtime.multiPlaylistNameDraft || "")}" maxlength="60" />
          <textarea id="mp-custom-text" class="text-input" rows="4" style="padding: 10px 14px; min-height: 96px; resize: vertical;" placeholder="One song per line, e.g.&#10;Mr. Brightside - The Killers&#10;Dancing Queen - ABBA&#10;Blinding Lights - The Weeknd">${esc(runtime.multiPlaylistTextDraft || "")}</textarea>
          <button type="button" class="btn-secondary" id="btn-mp-add-custom" ${runtime.multiPlaylistLoading ? "disabled" : ""}>
            ${runtime.multiPlaylistLoading ? "Matching songs..." : "+ Add custom tracklist"}
          </button>
        </div>
      </details>
    </div>
  `;
}

function wireMultiPlaylistMixer(targetKey, state, runtime, helpers) {
  const { dom, persistAndRender, openSpotifyModal, refreshSpotifyPlaylists, render, showToast } = helpers;
  const listProp = targetKey === "bingo" ? "bingoPlaylists" : "twistPlaylists";

  document.getElementById("btn-mp-connect-spotify")?.addEventListener("click", openSpotifyModal);
  document.getElementById("btn-mp-refresh-spotify")?.addEventListener("click", async () => {
    await refreshSpotifyPlaylists();
    render();
    showToast(`Found ${runtime.spotifyPlaylists.length} Spotify playlist(s).`);
  });

  document.getElementById("mp-spotify-select")?.addEventListener("change", async (e) => {
    const id = e.target.value;
    if (!id) return;
    const pl = runtime.spotifyPlaylists.find((p) => p.id === id);
    await addSpotifyPlaylistToMode(targetKey, id, state, runtime, helpers, {
      knownName: pl?.name || "",
      knownUrl: pl?.url || "",
    });
  });

  document.getElementById("mp-url-input")?.addEventListener("input", (e) => {
    runtime.multiPlaylistUrlInput = e.target.value;
  });

  document.getElementById("mp-url-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = document.getElementById("mp-url-input")?.value.trim() || "";
    runtime.multiPlaylistUrlInput = url;
    await addSpotifyPlaylistToMode(targetKey, url, state, runtime, helpers);
  });

  dom.main.querySelectorAll("[data-mp-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.mpRemove;
      state[listProp] = (state[listProp] || []).filter((p) => p.id !== id);
      persistAndRender();
    });
  });

  document.getElementById("btn-mp-clear-all")?.addEventListener("click", () => {
    state[listProp] = [];
    persistAndRender();
  });

  document.getElementById("mp-custom-name")?.addEventListener("input", (e) => {
    runtime.multiPlaylistNameDraft = e.target.value;
  });

  document.getElementById("mp-custom-text")?.addEventListener("input", (e) => {
    runtime.multiPlaylistTextDraft = e.target.value;
  });

  document.getElementById("btn-mp-add-custom")?.addEventListener("click", async () => {
    const txt = document.getElementById("mp-custom-text")?.value || runtime.multiPlaylistTextDraft || "";
    const name = document.getElementById("mp-custom-name")?.value || runtime.multiPlaylistNameDraft || "";
    await addCustomTextPlaylistToMode(targetKey, txt, name, state, runtime, helpers);
  });
}

function renderCuratedFiltersHtml(prefix, selectedEras, selectedGenres, poolCount, minNeeded, deckLabel, helpers) {
  const { esc } = helpers;
  return `
    <div class="hitster-filter-box">
      <div class="field">
        <label>Time periods / Decades</label>
        <div class="chip-grid" role="group">
          <button type="button" class="filter-chip ${selectedEras.length === 0 ? "is-active" : ""}" data-${prefix}-era="all">All eras</button>
          ${HITSTER_ERAS.map(
            (era) =>
              `<button type="button" class="filter-chip ${selectedEras.includes(era.id) ? "is-active" : ""}" data-${prefix}-era="${esc(era.id)}">${esc(era.label)}</button>`
          ).join("")}
        </div>
      </div>

      <div class="field" style="margin-top: 14px;">
        <label>Genres</label>
        <div class="chip-grid" role="group">
          <button type="button" class="filter-chip ${selectedGenres.length === 0 ? "is-active" : ""}" data-${prefix}-genre="all">All genres</button>
          ${HITSTER_GENRES.map(
            (g) =>
              `<button type="button" class="filter-chip ${selectedGenres.includes(g.id) ? "is-active" : ""}" data-${prefix}-genre="${esc(g.id)}">${esc(g.label)}</button>`
          ).join("")}
        </div>
      </div>

      <div class="deck-status-bar ${poolCount < minNeeded ? "is-warn" : ""}">
        <span>
          <strong>${poolCount}</strong> matching ${poolCount === 1 ? "song" : "songs"}
          ${poolCount >= minNeeded ? ` · ${esc(deckLabel)}` : ` — need at least ${minNeeded} songs`}
        </span>
        ${
          selectedEras.length > 0 || selectedGenres.length > 0
            ? `<button type="button" class="text-btn" id="btn-reset-${prefix}-filters" style="padding: 2px 8px;">Reset</button>`
            : ""
        }
      </div>
    </div>
  `;
}

/* ==========================================================================
   Dedicated Mode Setup Options & Listeners (Prompt Showdown, Audio Twist, Music Bingo)
   ========================================================================== */

export function getNewModeSetupMeta(state) {
  const variant = state.gameVariant;
  if (variant === "prompt_showdown") {
    return {
      deckReady: true,
      minPlayers: 2,
      titles: {
        h1: "Prompt Showdown",
        sub: "Get a hilarious scenario prompt, secretly submit the perfect track, listen blind, and vote for the ultimate vibe match.",
        demoLabel: "Try 4-player Prompt Showdown demo",
        startPass: "Start Prompt Round 1",
      },
      summaryReadout: `${state.showdownRoundCount || 5} prompt rounds`,
      potCountVisual: Math.max(4, state.showdownRoundCount || 5),
    };
  }

  if (variant === "audio_twist") {
    const pool = getAudioTwistPool(state);
    const minTracks = state.twistStyle === "double" ? 4 : 3;
    const deckReady = state.twistSource === "players" || pool.length >= minTracks;
    return {
      deckReady,
      minPlayers: state.twistSource === "players" ? 2 : 1,
      titles: {
        h1: "Audio Twist",
        sub: "Reverse Track, Speed / Pitch Warp, and Double Track — bend the audio in real time and race to recognize the song first.",
        demoLabel: "Try instant Audio Twist demo",
        startPass: state.twistSource === "players" ? "Start collecting songs" : `Start ${getAudioTwistStyleLabel(state.twistStyle)}`,
      },
      summaryReadout:
        state.twistSource === "players"
          ? `${getAudioTwistStyleLabel(state.twistStyle)} · Player Picks`
          : `${getAudioTwistStyleLabel(state.twistStyle)} · ${getAudioTwistDeckLabel(state)}`,
      potCountVisual: Math.min(12, Math.max(4, pool.length)),
    };
  }

  if (variant === "music_bingo") {
    const pool = getBingoPool(state);
    const required = getBingoRequiredItemCount(state.bingoGridSize);
    const uniqueCount = getBingoUniqueSquaresFromPool(pool, state.bingoCardType).length;
    const deckReady = state.bingoSource === "players" || uniqueCount >= required;
    return {
      deckReady,
      minPlayers: state.bingoSource === "players" ? 2 : 1,
      titles: {
        h1: "Music Bingo",
        sub: "Turn anyone's Spotify playlists (or curated club hits) into unique interactive Bingo cards on every player's phone!",
        demoLabel: "Try 4-player Music Bingo demo",
        startPass: state.bingoSource === "players" ? "Collect songs for Bingo" : `Deal ${state.bingoGridSize}×${state.bingoGridSize} Bingo cards`,
      },
      summaryReadout:
        state.bingoSource === "players"
          ? `${state.bingoGridSize}×${state.bingoGridSize} · ${getBingoPatternLabel(state.bingoWinPattern)} · Player drops`
          : `${state.bingoGridSize}×${state.bingoGridSize} · ${getBingoPatternLabel(state.bingoWinPattern)} · ${getBingoPoolLabel(state)}`,
      potCountVisual: Math.min(12, Math.max(4, Math.ceil(uniqueCount / 3))),
    };
  }

  return null;
}

export function renderNewModeSetupOptions(state, runtime, helpers) {
  const { esc } = helpers;
  const variant = state.gameVariant;

  if (variant === "prompt_showdown") {
    return {
      modeOptionsHtml: `
        <div class="field">
          <label>Number of prompt rounds</label>
          <div class="segmented" role="radiogroup" aria-label="Prompt rounds">
            ${[3, 5, 7]
              .map(
                (n) => `
              <input type="radio" name="showdownRoundCount" id="sdrc-${n}" value="${n}" ${Number(state.showdownRoundCount) === n ? "checked" : ""} />
              <label for="sdrc-${n}">${n} rounds</label>`
              )
              .join("")}
          </div>
        </div>

        <div class="field" style="margin-top: 14px;">
          <label for="showdown-custom-prompt">Custom opening prompt (optional — leave blank for random)</label>
          <input type="text" id="showdown-custom-prompt" class="text-input" placeholder="e.g. Song for getting chased by angry geese" value="${esc(state.showdownCustomPrompt || "")}" maxlength="120" />
        </div>
      `,
      extraSwitchesHtml: `
        <label class="switch-row">
          <span class="switch-copy">
            <span class="switch-title">Reveal who submitted each song</span>
            <span class="switch-desc">Shows every player's name next to their pick after votes are tallied.</span>
          </span>
          <input type="checkbox" class="switch-input" id="toggle-showdown-owners" ${state.showdownRevealOwners ? "checked" : ""} />
        </label>
      `,
    };
  }

  if (variant === "audio_twist") {
    const pool = getAudioTwistPool(state);
    const minNeeded = state.twistStyle === "double" ? 4 : 3;
    let sourceBox = "";
    if (state.twistSource === "random") {
      sourceBox = renderCuratedFiltersHtml(
        "twist",
        state.twistEras || [],
        state.twistGenres || [],
        pool.length,
        minNeeded,
        getAudioTwistDeckLabel(state),
        helpers
      );
    } else if (state.twistSource === "playlist") {
      sourceBox = renderMultiPlaylistMixerHtml("twist", state, runtime, helpers, {
        minRequiredText: `Need ${minNeeded}+ tracks`,
      });
    } else {
      sourceBox = `
        <div class="field" style="margin-top: 12px;">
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
        </div>`;
    }

    return {
      modeOptionsHtml: `
        <div class="field">
          <label>Audio twist mode</label>
          <div class="twist-mode-grid">
            ${[
              { id: "mix", title: "Chaos Mix", desc: "Rotates all 3 twists" },
              { id: "reverse", title: "Reverse Track", desc: "Plays chorus backwards" },
              { id: "warp", title: "Speed / Pitch Warp", desc: "Chipmunk or slowed" },
              { id: "double", title: "Double Track", desc: "2 songs layered at once" },
            ]
              .map(
                (opt) => `
              <button type="button" class="twist-choice-btn ${state.twistStyle === opt.id ? "is-active" : ""}" data-twist-style="${opt.id}">
                <strong>${opt.title}</strong>
                <span>${opt.desc}</span>
              </button>`
              )
              .join("")}
          </div>
        </div>

        ${
          state.twistStyle === "warp" || state.twistStyle === "mix"
            ? `<div class="field" style="margin-top: 14px;">
                <label>Warp direction</label>
                <div class="segmented" role="radiogroup" aria-label="Warp direction">
                  <input type="radio" name="twistWarpDirection" id="twd-rand" value="random" ${state.twistWarpDirection === "random" ? "checked" : ""} />
                  <label for="twd-rand">Random</label>
                  <input type="radio" name="twistWarpDirection" id="twd-fast" value="fast" ${state.twistWarpDirection === "fast" ? "checked" : ""} />
                  <label for="twd-fast">Chipmunk (1.85×)</label>
                  <input type="radio" name="twistWarpDirection" id="twd-slow" value="slow" ${state.twistWarpDirection === "slow" ? "checked" : ""} />
                  <label for="twd-slow">Slowed (0.56×)</label>
                </div>
              </div>`
            : ""
        }

        <div class="field" style="margin-top: 16px;">
          <label>Music source</label>
          <div class="segmented" role="radiogroup" aria-label="Audio Twist music source">
            <input type="radio" name="twistSource" id="tsrc-random" value="random" ${state.twistSource === "random" ? "checked" : ""} />
            <label for="tsrc-random">Curated Decks</label>
            <input type="radio" name="twistSource" id="tsrc-playlist" value="playlist" ${state.twistSource === "playlist" ? "checked" : ""} />
            <label for="tsrc-playlist">Playlists</label>
            <input type="radio" name="twistSource" id="tsrc-players" value="players" ${state.twistSource === "players" ? "checked" : ""} />
            <label for="tsrc-players">Player Picks</label>
          </div>
        </div>

        ${sourceBox}

        ${
          state.twistSource !== "players"
            ? `<div class="field" style="margin-top: 14px;">
                <label>Number of rounds</label>
                <div class="segmented" role="radiogroup" aria-label="Audio Twist rounds">
                  ${[6, 8, 10, 15]
                    .map(
                      (n) => `
                    <input type="radio" name="twistRoundCount" id="trc-${n}" value="${n}" ${Number(state.twistRoundCount) === n ? "checked" : ""} />
                    <label for="trc-${n}">${n}</label>`
                    )
                    .join("")}
                </div>
              </div>`
            : ""
        }
      `,
      extraSwitchesHtml:
        state.twistStyle === "warp" || state.twistStyle === "mix"
          ? `<label class="switch-row">
              <span class="switch-copy">
                <span class="switch-title">Auto-normalize warped speed</span>
                <span class="switch-desc">Gradually brings chipmunk/slowed tracks back toward 1.0× so faster ears score first.</span>
              </span>
              <input type="checkbox" class="switch-input" id="toggle-twist-autonorm" ${state.twistWarpAutoNormalize ? "checked" : ""} />
            </label>`
          : "",
    };
  }

  if (variant === "music_bingo") {
    const pool = getBingoPool(state);
    const required = getBingoRequiredItemCount(state.bingoGridSize);
    const uniqueCount = getBingoUniqueSquaresFromPool(pool, state.bingoCardType).length;
    const noun = state.bingoCardType === "artists" ? "unique artists" : "unique tracks";

    let sourceBox = "";
    if (state.bingoSource === "playlist") {
      sourceBox = renderMultiPlaylistMixerHtml("bingo", state, runtime, helpers, {
        minRequiredText: `${uniqueCount} / ${required} ${noun} needed for ${state.bingoGridSize}×${state.bingoGridSize}`,
      });
    } else if (state.bingoSource === "random") {
      sourceBox = renderCuratedFiltersHtml(
        "bingo",
        state.bingoEras || [],
        state.bingoGenres || [],
        uniqueCount,
        required,
        getBingoPoolLabel(state),
        helpers
      );
    } else {
      sourceBox = `
        <div class="hitster-filter-box">
          <p class="small-note" style="margin-bottom: 10px;">
            Players drop songs from their phones in the lobby, and everyone gets a Bingo card shuffled from the club's pool! (Total club tracks needs at least <strong>${required}</strong> for ${state.bingoGridSize}×${state.bingoGridSize}.)
          </p>
          <div class="field">
            <label>Songs per player</label>
            <div class="segmented" role="radiogroup" aria-label="Bingo songs per player">
              ${[3, 4, 5, 6]
                .map(
                  (n) => `
                <input type="radio" name="songsPerPlayer" id="spp-${n}" value="${n}" ${Math.max(3, state.songsPerPlayer) === n ? "checked" : ""} />
                <label for="spp-${n}">${n}</label>`
                )
                .join("")}
            </div>
          </div>
        </div>`;
    }

    return {
      modeOptionsHtml: `
        <div class="field">
          <label>Playlist / music source</label>
          <div class="segmented" role="radiogroup" aria-label="Music Bingo source">
            <input type="radio" name="bingoSource" id="bsrc-playlist" value="playlist" ${state.bingoSource === "playlist" ? "checked" : ""} />
            <label for="bsrc-playlist">People's Playlists</label>
            <input type="radio" name="bingoSource" id="bsrc-random" value="random" ${state.bingoSource === "random" ? "checked" : ""} />
            <label for="bsrc-random">Curated Decks</label>
            <input type="radio" name="bingoSource" id="bsrc-players" value="players" ${state.bingoSource === "players" ? "checked" : ""} />
            <label for="bsrc-players">Player Drops</label>
          </div>
        </div>

        ${sourceBox}

        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 14px; margin-top: 16px;">
          <div class="field">
            <label>Card grid size</label>
            <div class="segmented" role="radiogroup" aria-label="Grid size">
              <input type="radio" name="bingoGridSize" id="bgs-3" value="3" ${Number(state.bingoGridSize) === 3 ? "checked" : ""} />
              <label for="bgs-3">3×3 (9)</label>
              <input type="radio" name="bingoGridSize" id="bgs-4" value="4" ${Number(state.bingoGridSize) === 4 ? "checked" : ""} />
              <label for="bgs-4">4×4 (16)</label>
              <input type="radio" name="bingoGridSize" id="bgs-5" value="5" ${Number(state.bingoGridSize) === 5 ? "checked" : ""} />
              <label for="bgs-5">5×5 (24+Free)</label>
            </div>
          </div>

          <div class="field">
            <label>Card squares show</label>
            <div class="segmented" role="radiogroup" aria-label="Card type">
              <input type="radio" name="bingoCardType" id="bct-songs" value="songs" ${state.bingoCardType !== "artists" ? "checked" : ""} />
              <label for="bct-songs">Songs</label>
              <input type="radio" name="bingoCardType" id="bct-artists" value="artists" ${state.bingoCardType === "artists" ? "checked" : ""} />
              <label for="bct-artists">Artists</label>
            </div>
          </div>
        </div>

        <div class="field" style="margin-top: 14px;">
          <label>Winning Bingo pattern</label>
          <div class="segmented" role="radiogroup" aria-label="Win pattern">
            <input type="radio" name="bingoWinPattern" id="bwp-line" value="line" ${state.bingoWinPattern === "line" ? "checked" : ""} />
            <label for="bwp-line">1 Line</label>
            <input type="radio" name="bingoWinPattern" id="bwp-two" value="two_lines" ${state.bingoWinPattern === "two_lines" ? "checked" : ""} />
            <label for="bwp-two">2 Lines</label>
            <input type="radio" name="bingoWinPattern" id="bwp-full" value="full_house" ${state.bingoWinPattern === "full_house" ? "checked" : ""} />
            <label for="bwp-full">Full House</label>
          </div>
        </div>
      `,
      extraSwitchesHtml: `
        <label class="switch-row">
          <span class="switch-copy">
            <span class="switch-title">Blind ear-test mode</span>
            <span class="switch-desc">Hides song title on the big screen while playing so players recognize tracks by ear (host can reveal anytime).</span>
          </span>
          <input type="checkbox" class="switch-input" id="toggle-bingo-blind" ${state.bingoBlindMode ? "checked" : ""} />
        </label>
      `,
    };
  }

  return null;
}

export function wireNewModeSetupListeners(state, runtime, helpers) {
  const { dom, persistAndRender, saveGameState } = helpers;
  const variant = state.gameVariant;

  if (variant === "prompt_showdown") {
    dom.main.querySelectorAll('input[name="showdownRoundCount"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.showdownRoundCount = Number(e.target.value);
        persistAndRender();
      });
    });
    document.getElementById("showdown-custom-prompt")?.addEventListener("input", (e) => {
      state.showdownCustomPrompt = e.target.value;
      saveGameState(state);
    });
    document.getElementById("toggle-showdown-owners")?.addEventListener("change", (e) => {
      state.showdownRevealOwners = e.target.checked;
      persistAndRender();
    });
    return;
  }

  if (variant === "audio_twist") {
    dom.main.querySelectorAll("[data-twist-style]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.twistStyle = btn.dataset.twistStyle;
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="twistWarpDirection"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.twistWarpDirection = e.target.value;
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="twistSource"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.twistSource = e.target.value;
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="twistRoundCount"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.twistRoundCount = Number(e.target.value);
        persistAndRender();
      });
    });
    document.getElementById("toggle-twist-autonorm")?.addEventListener("change", (e) => {
      state.twistWarpAutoNormalize = e.target.checked;
      persistAndRender();
    });

    if (state.twistSource === "random") {
      dom.main.querySelectorAll("[data-twist-era]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.dataset.twistEra;
          if (val === "all") state.twistEras = [];
          else {
            const cur = [...(state.twistEras || [])];
            const idx = cur.indexOf(val);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(val);
            state.twistEras = cur;
          }
          persistAndRender();
        });
      });
      dom.main.querySelectorAll("[data-twist-genre]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.dataset.twistGenre;
          if (val === "all") state.twistGenres = [];
          else {
            const cur = [...(state.twistGenres || [])];
            const idx = cur.indexOf(val);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(val);
            state.twistGenres = cur;
          }
          persistAndRender();
        });
      });
      document.getElementById("btn-reset-twist-filters")?.addEventListener("click", () => {
        state.twistEras = [];
        state.twistGenres = [];
        persistAndRender();
      });
    } else if (state.twistSource === "playlist") {
      wireMultiPlaylistMixer("twist", state, runtime, helpers);
    }
    return;
  }

  if (variant === "music_bingo") {
    dom.main.querySelectorAll('input[name="bingoSource"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.bingoSource = e.target.value;
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="bingoGridSize"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.bingoGridSize = Number(e.target.value);
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="bingoCardType"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.bingoCardType = e.target.value;
        persistAndRender();
      });
    });
    dom.main.querySelectorAll('input[name="bingoWinPattern"]').forEach((r) => {
      r.addEventListener("change", (e) => {
        state.bingoWinPattern = e.target.value;
        persistAndRender();
      });
    });
    document.getElementById("toggle-bingo-blind")?.addEventListener("change", (e) => {
      state.bingoBlindMode = e.target.checked;
      persistAndRender();
    });

    if (state.bingoSource === "playlist") {
      wireMultiPlaylistMixer("bingo", state, runtime, helpers);
    } else if (state.bingoSource === "random") {
      dom.main.querySelectorAll("[data-bingo-era]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.dataset.bingoEra;
          if (val === "all") state.bingoEras = [];
          else {
            const cur = [...(state.bingoEras || [])];
            const idx = cur.indexOf(val);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(val);
            state.bingoEras = cur;
          }
          persistAndRender();
        });
      });
      dom.main.querySelectorAll("[data-bingo-genre]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const val = btn.dataset.bingoGenre;
          if (val === "all") state.bingoGenres = [];
          else {
            const cur = [...(state.bingoGenres || [])];
            const idx = cur.indexOf(val);
            if (idx >= 0) cur.splice(idx, 1);
            else cur.push(val);
            state.bingoGenres = cur;
          }
          persistAndRender();
        });
      });
      document.getElementById("btn-reset-bingo-filters")?.addEventListener("click", () => {
        state.bingoEras = [];
        state.bingoGenres = [];
        persistAndRender();
      });
    }
  }
}

/* ==========================================================================
   HOST VIEW: MODE 4 — PROMPT SHOWDOWN
   ========================================================================== */

export function renderPromptShowdownRound(state, runtime, helpers) {
  const {
    dom,
    esc,
    pinBadgeText,
    openScoreboardModal,
    persistAndRender,
    stopPreviewAudio,
    autoPlayAndTrackSlip,
    renderBlitzBarHtml,
    renderVoteStatusBarHtml,
    wireVoteStatusBar,
    syncAutoRevealCountdown,
    clearAutoRevealCountdown,
    renderSearchResultsHtml,
    wireSongEntryListeners,
    showToast,
  } = helpers;

  const sd = state.showdown;
  const sub = state.roundSubPhase;

  // 1) SUBMIT PHASE (Live Lobby OR Pass & Play)
  if (sub === "showdown_submit") {
    if (state.mode === "pass") {
      const currentPlayer = state.players[state.collectPlayerIndex];
      if (!currentPlayer) {
        const res = beginShowdownListening(state);
        if (!res.ok) {
          showToast(res.error, "error");
          state.collectPlayerIndex = 0;
          persistAndRender();
          return;
        }
        playPaperDraw();
        persistAndRender({ clearVotes: true });
        autoPlayAndTrackSlip(state.showdown.entries[0]);
        return;
      }

      if (!state.collectPrivacyOpen) {
        dom.main.innerHTML = `
          <section class="handoff-stage" style="max-width: 600px;">
            <p class="small-note">Prompt Showdown · Round ${sd.roundNumber} of ${sd.totalRounds}</p>
            <div class="prompt-banner-card" style="margin: 14px 0 22px;">
              <span class="prompt-eyebrow">Tonight's Prompt</span>
              <div class="prompt-quote">“${esc(sd.currentPrompt)}”</div>
            </div>
            <div class="handoff-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</div>
            <h2>${esc(currentPlayer.name)}'s secret pick</h2>
            <p>Player ${state.collectPlayerIndex + 1} of ${state.players.length}. Keep the screen hidden while you pick 1 song for this prompt.</p>
            <div style="display: flex; flex-direction: column; gap: 10px; max-width: 340px; margin: 0 auto;">
              <button type="button" class="btn-primary" id="btn-sd-open-turn">I'm ${esc(currentPlayer.name)}, pick my song</button>
              ${state.slips.length === 0 ? `<button type="button" class="text-btn" id="btn-sd-reroll">Reroll prompt</button>` : ""}
            </div>
          </section>
        `;
        document.getElementById("btn-sd-open-turn").addEventListener("click", () => {
          state.collectPrivacyOpen = true;
          runtime.searchResults = [];
          runtime.searchQuery = "";
          runtime.manualEntryOpen = false;
          persistAndRender();
          document.getElementById("song-search-input")?.focus();
        });
        document.getElementById("btn-sd-reroll")?.addEventListener("click", () => {
          rerollShowdownPrompt(state);
          persistAndRender();
        });
        return;
      }

      const mySlips = getSlipsByPlayer(state, currentPlayer.id);
      const isLast = state.collectPlayerIndex >= state.players.length - 1;

      dom.main.innerHTML = `
        <section class="surface-panel" style="max-width: 680px; margin: 0 auto;">
          <div class="prompt-banner-card" style="margin-bottom: 18px;">
            <span class="prompt-eyebrow">Round ${sd.roundNumber} of ${sd.totalRounds}</span>
            <div class="prompt-quote">“${esc(sd.currentPrompt)}”</div>
          </div>

          <div style="display: flex; align-items: center; gap: 12px; margin-bottom: 14px;">
            <span class="player-avatar" style="background-color: ${esc(currentPlayer.color)}">${esc(getInitials(currentPlayer.name))}</span>
            <div>
              <h2>${esc(currentPlayer.name)}'s song pick</h2>
              <p class="small-note">${mySlips.length === 0 ? "Search or paste the track that fits best." : "Locked! Hide your screen before passing."}</p>
            </div>
          </div>

          ${
            mySlips.length === 0
              ? `<form class="input-row" id="song-search-form" style="margin-top: 12px;">
                  <input type="text" id="song-search-input" class="text-input" placeholder="Search song & artist, or paste Spotify / YouTube link" value="${esc(runtime.searchQuery)}" autocomplete="off" />
                  <button type="submit" class="btn-secondary">${runtime.searchLoading ? "Searching..." : "Search"}</button>
                </form>
                ${renderSearchResultsHtml()}
                <div style="margin-top: 12px;">
                  <button type="button" class="text-btn" id="btn-toggle-manual" style="padding-left: 0;">${runtime.manualEntryOpen ? "Hide manual entry" : "Or type song & artist manually"}</button>
                </div>
                ${
                  runtime.manualEntryOpen
                    ? `<form id="manual-slip-form" style="margin-top: 10px; display: grid; grid-template-columns: 1fr 1fr auto; gap: 10px;">
                        <input type="text" id="manual-title" class="text-input" placeholder="Song title" required />
                        <input type="text" id="manual-artist" class="text-input" placeholder="Artist" required />
                        <button type="submit" class="btn-secondary">Pick song</button>
                      </form>`
                    : ""
                }`
              : `<ul class="my-slips-list">
                  ${mySlips
                    .map(
                      (s) => `
                    <li class="my-slip-row">
                      <div><strong>${esc(s.title)}</strong><span>${esc(s.artist)}</span></div>
                      <button type="button" class="btn-danger-link" data-remove-slip="${esc(s.id)}">Change</button>
                    </li>`
                    )
                    .join("")}
                </ul>`
          }

          <div style="margin-top: 20px;">
            <button type="button" class="btn-primary btn-block" id="btn-sd-next-picker" ${mySlips.length === 0 ? "disabled" : ""}>
              ${isLast ? "Shuffle entries & start listening!" : `Hide & pass to ${esc(state.players[state.collectPlayerIndex + 1].name)}`}
            </button>
          </div>
        </section>
      `;

      wireSongEntryListeners(currentPlayer.id, () => persistAndRender());
      dom.main.querySelectorAll("[data-remove-slip]").forEach((btn) => {
        btn.addEventListener("click", () => {
          removeSlipFromPot(state, btn.dataset.removeSlip);
          persistAndRender();
        });
      });
      document.getElementById("btn-sd-next-picker").addEventListener("click", () => {
        runtime.searchResults = [];
        runtime.searchQuery = "";
        runtime.manualEntryOpen = false;
        if (isLast) {
          beginShowdownListening(state);
          playPaperDraw();
          persistAndRender({ clearVotes: true });
          autoPlayAndTrackSlip(state.showdown.entries[0]);
        } else {
          state.collectPlayerIndex += 1;
          state.collectPrivacyOpen = false;
          persistAndRender();
        }
      });
      return;
    }

    // Live Lobby Submit Phase (everyone submits on their phones at once!)
    const submittedCount = state.players.filter((p) => getSlipsByPlayer(state, p.id).length > 0).length;
    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Prompt Showdown · Round ${sd.roundNumber} of ${sd.totalRounds}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel">
          <div class="prompt-banner-card">
            <span class="prompt-eyebrow">Prompt #${sd.roundNumber}</span>
            <h1 class="prompt-quote" style="font-size: clamp(1.6rem, 3vw, 2.3rem);">“${esc(sd.currentPrompt)}”</h1>
          </div>

          <div style="display: flex; gap: 10px; flex-wrap: wrap; margin-top: 14px;">
            <button type="button" class="btn-secondary" id="btn-sd-reroll" ${state.slips.length > 0 ? "title='Rerolls prompt without clearing players'" : ""}>Reroll prompt</button>
            <button type="button" class="text-btn" id="btn-sd-custom-edit">Write custom prompt</button>
          </div>

          <div class="section-block">
            <h2>Submissions (${submittedCount} of ${state.players.length})</h2>
            <ul class="leaderboard-list">
              ${state.players
                .map((p) => {
                  const has = getSlipsByPlayer(state, p.id).length > 0;
                  return `
                  <li class="leaderboard-row">
                    <div class="player-identity">
                      <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
                      <span class="player-name">${esc(p.name)}</span>
                    </div>
                    <span class="${has ? "reveal-points" : "small-note"}">${has ? "Submitted ✓" : "Picking a song..."}</span>
                  </li>`;
                })
                .join("")}
            </ul>
          </div>
        </div>

        <aside class="surface-panel pot-stage">
          <div class="pot-count-readout">${state.slips.length} ${state.slips.length === 1 ? "entry" : "entries"} ready</div>
          <p class="small-note">Once everyone drops their secret pick on their phone, shuffle them anonymously and listen!</p>
          <button type="button" class="btn-primary btn-block" id="btn-sd-start-listen" ${state.slips.length === 0 ? "disabled" : ""}>
            Play anonymous entries (${state.slips.length})
          </button>
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("btn-sd-reroll")?.addEventListener("click", () => {
      rerollShowdownPrompt(state);
      persistAndRender();
    });
    document.getElementById("btn-sd-custom-edit")?.addEventListener("click", () => {
      const next = window.prompt("Enter custom Prompt Showdown prompt:", sd.currentPrompt);
      if (next && next.trim()) {
        rerollShowdownPrompt(state, next.trim());
        persistAndRender();
      }
    });
    document.getElementById("btn-sd-start-listen")?.addEventListener("click", () => {
      const res = beginShowdownListening(state);
      if (!res.ok) {
        showToast(res.error, "error");
        return;
      }
      playPaperDraw();
      persistAndRender({ clearVotes: true });
      autoPlayAndTrackSlip(state.showdown.entries[0]);
    });
    return;
  }

  // 2) ANONYMOUS LISTENING PHASE
  if (sub === "showdown_listen") {
    const entries = sd.entries || [];
    const idx = sd.listenIndex || 0;
    const current = entries[idx];
    const isLast = idx + 1 >= entries.length;
    const spotifyOpenUrl = current ? buildSpotifyOpenUrl(current) : "";
    const slipKey = current?.id || current?.title || "";
    const spotifyActiveOrStarting =
      runtime.spotifyConnected &&
      runtime.spotifyPlaybackSlipId === slipKey &&
      (runtime.spotifyPlaybackState === "starting" || runtime.spotifyPlaybackState === "playing");
    const showPreviewAudio = Boolean(current?.previewUrl && !spotifyActiveOrStarting);
    const listenKey = `${sd.roundNumber}_${idx}_${slipKey}_${showPreviewAudio ? 1 : 0}`;
    const existingSdListen = dom.main.querySelector("[data-sd-listen-key]");
    if (existingSdListen && existingSdListen.dataset.sdListenKey === listenKey) {
      return;
    }

    dom.main.innerHTML = `
      <div data-sd-listen-key="${esc(listenKey)}">
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Prompt Showdown · Round ${sd.roundNumber} of ${sd.totalRounds} · Entry ${idx + 1} of ${entries.length}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      <div class="prompt-banner-card is-compact" style="margin-bottom: 18px;">
        <span class="prompt-eyebrow">Prompt</span>
        <div class="prompt-quote">“${esc(sd.currentPrompt)}”</div>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel playback-deck">
          <article class="paper-slip">
            <div class="paper-slip-top">
              ${current?.artwork ? `<img class="slip-artwork" src="${esc(current.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder is-spinning" aria-hidden="true"></div>`}
              <div class="slip-meta">
                <div class="small-note" style="color: var(--paper-muted); font-weight: 700; margin-bottom: 2px;">ANONYMOUS ENTRY #${idx + 1}</div>
                <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(current?.title || "Entry")}</h1>
                <div class="slip-artist">${esc(current?.artist || "")}</div>
              </div>
            </div>
          </article>

          ${
            showPreviewAudio
              ? `<audio id="stage-preview-audio" class="preview-audio" controls autoplay src="${esc(current.previewUrl)}"></audio>`
              : ""
          }

          <div class="playback-toolbar">
            <button type="button" class="btn-primary" id="btn-sd-replay">Replay track</button>
            <a class="btn-secondary" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Open in Spotify</a>
          </div>
        </div>

        <aside class="surface-panel">
          <h2>Anonymous lineup</h2>
          <ul class="reveal-list" style="margin-bottom: 18px;">
            ${entries
              .map(
                (e, i) => `
              <li class="reveal-row ${i === idx ? "is-correct" : ""}" style="cursor: pointer;" data-sd-jump="${i}">
                <div>
                  <strong>Entry #${i + 1}: ${i <= idx ? esc(e.title) : "Coming up..."}</strong>
                  <div class="small-note">${i <= idx ? esc(e.artist) : "Hidden until played"}</div>
                </div>
                <span class="small-note">${i === idx ? "Now playing" : i < idx ? "Played" : ""}</span>
              </li>`
              )
              .join("")}
          </ul>

          <button type="button" class="btn-primary btn-block" id="btn-sd-next-entry">
            ${isLast ? "Open voting for best fit!" : `Play Entry #${idx + 2} of ${entries.length}`}
          </button>
          ${!isLast ? `<button type="button" class="text-btn btn-block" id="btn-sd-skip-vote" style="margin-top: 8px;">Skip ahead to voting</button>` : ""}
        </aside>
      </section>
      </div>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    document.getElementById("btn-sd-replay")?.addEventListener("click", () => autoPlayAndTrackSlip(current));
    dom.main.querySelectorAll("[data-sd-jump]").forEach((el) => {
      el.addEventListener("click", () => {
        const target = Number(el.dataset.sdJump);
        if (target >= 0 && target < entries.length) {
          stopPreviewAudio();
          state.showdown.listenIndex = target;
          persistAndRender();
          autoPlayAndTrackSlip(entries[target]);
        }
      });
    });
    document.getElementById("btn-sd-next-entry").addEventListener("click", () => {
      stopPreviewAudio();
      const more = advanceShowdownListen(state);
      playPaperDraw();
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: !more });
      if (more) autoPlayAndTrackSlip(state.showdown.entries[state.showdown.listenIndex]);
    });
    document.getElementById("btn-sd-skip-vote")?.addEventListener("click", () => {
      stopPreviewAudio();
      startShowdownVoting(state);
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: true });
    });
    return;
  }

  // 3) VOTE PHASE
  if (sub === "showdown_vote") {
    const entries = sd.entries || [];
    const votedCount = state.players.filter((p) => Boolean(state.currentVotes[p.id])).length;
    const sdRoundKey = `sd_${sd.roundNumber || 1}`;

    const triggerSdReveal = () => {
      clearAutoRevealCountdown?.();
      stopPreviewAudio();
      revealShowdownRound(state);
      playRevealChord();
      persistAndRender();
    };

    const countdown = syncAutoRevealCountdown?.({
      roundKey: sdRoundKey,
      votedCount,
      totalCount: state.players.length,
      onTrigger: triggerSdReveal,
    });

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Prompt Showdown · Round ${sd.roundNumber} of ${sd.totalRounds} Vote${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      ${renderBlitzBarHtml(state.timerSeconds, state.roundStartedAt)}

      <div id="round-vote-status-bar">
        ${renderVoteStatusBarHtml({
          voters: state.players,
          revealLabel: "Reveal winner",
          canReveal: votedCount > 0,
          countdown,
        })}
      </div>

      <div class="prompt-banner-card is-compact" style="margin-bottom: 18px;">
        <span class="prompt-eyebrow">Vote for the best fit!</span>
        <div class="prompt-quote">“${esc(sd.currentPrompt)}”</div>
      </div>

      <section class="workspace-grid">
        <div class="surface-panel">
          <h2>Anonymous entries</h2>
          <p class="small-note">Tap any entry to replay a quick snippet while players vote (+2 pts per vote received, +1 winner bonus!).</p>
          <ul class="reveal-list" style="margin-top: 14px;">
            ${entries
              .map(
                (e, i) => `
              <li class="reveal-row">
                <div>
                  <strong>#${i + 1} · ${esc(e.title)}</strong>
                  <div class="small-note">${esc(e.artist)}</div>
                </div>
                <button type="button" class="btn-secondary" data-sd-preview="${i}" style="min-height: 34px; padding: 0 12px;">Play</button>
              </li>`
              )
              .join("")}
          </ul>
        </div>

        <aside class="surface-panel">
          <div class="voting-header">
            <div>
              <h2>Votes (${votedCount} of ${state.players.length})</h2>
              <p class="small-note">${
                state.showLiveGuesses
                  ? state.mode === "room"
                    ? "Live votes are visible. You can also adjust a vote here."
                    : "Select each player's favorite pick (no self-votes)."
                  : "Votes stay hidden until reveal. Toggle Show guesses to view or enter them."
              }</p>
            </div>
            <label class="live-guesses-toggle" title="Show or hide what each player voted for">
              <span>Show guesses</span>
              <input type="checkbox" class="switch-input switch-input-sm" id="toggle-sd-live-guesses" ${state.showLiveGuesses ? "checked" : ""} />
            </label>
          </div>

          <div class="voter-rows ${!state.showLiveGuesses ? "is-compact-grid" : ""}">
            ${state.players
              .map((voter) => {
                const meta = state.currentVoteMeta[voter.id] || {};
                const picked = meta.entryId || state.currentVotes[voter.id] || "";
                const locked = Boolean(picked);
                const chipsLeft = state.doubleDownChips[voter.id] ?? 0;

                if (!state.showLiveGuesses) {
                  return `
                    <div class="voter-status-row ${locked ? "is-voted" : ""}">
                      <div class="player-identity">
                        <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                        <span class="player-name">${esc(voter.name)}</span>
                      </div>
                      <span class="vote-status-pill ${locked ? "is-locked" : "is-waiting"}">
                        ${locked ? "✓ Locked in" : "Waiting..."}
                      </span>
                    </div>`;
                }

                return `
                <div class="voter-row-stack ${picked ? "is-voted" : ""}">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <div class="player-identity">
                      <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                      <span class="player-name">${esc(voter.name)}</span>
                    </div>
                    ${
                      state.doubleDownEnabled
                        ? `<button type="button" class="double-down-btn ${meta.doubleDown ? "is-armed" : ""}" data-sd-dd="${esc(voter.id)}" ${chipsLeft <= 0 ? "disabled" : ""}>
                            ${meta.doubleDown ? "2x ARMED" : `2x (${chipsLeft})`}
                          </button>`
                        : ""
                    }
                  </div>
                  <select class="select-input" data-sd-voter="${esc(voter.id)}" style="min-height: 38px;">
                    <option value="">${state.mode === "room" ? (picked ? "Voted on phone" : "Waiting for phone...") : "Pick favorite entry..."}</option>
                    ${entries
                      .map((e, i) => {
                        if (e.playerId === voter.id) return "";
                        return `<option value="${esc(e.id)}" ${picked === e.id ? "selected" : ""}>#${i + 1} · ${esc(e.title)} (${esc(e.artist)})</option>`;
                      })
                      .join("")}
                  </select>
                </div>`;
              })
              .join("")}
          </div>

          <div style="margin-top: 18px;">
            <button type="button" class="btn-primary btn-block" id="btn-sd-reveal" ${votedCount === 0 ? "disabled" : ""}>
              Reveal winner &amp; owners
            </button>
          </div>
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    wireVoteStatusBar?.({ roundKey: sdRoundKey, onReveal: triggerSdReveal, onRerender: helpers.render });
    document.getElementById("toggle-sd-live-guesses")?.addEventListener("change", (e) => {
      state.showLiveGuesses = Boolean(e.target.checked);
      helpers.saveGameState(state);
      helpers.render();
    });
    dom.main.querySelectorAll("[data-sd-preview]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const entry = entries[Number(btn.dataset.sdPreview)];
        if (entry) autoPlayAndTrackSlip(entry);
      });
    });
    dom.main.querySelectorAll("[data-sd-voter]").forEach((sel) => {
      sel.addEventListener("change", (e) => {
        const voterId = sel.dataset.sdVoter;
        if (e.target.value) {
          castVote(state, voterId, { entryId: e.target.value });
          playVoteLock();
        } else {
          clearVote(state, voterId);
        }
        persistAndRender();
      });
    });
    dom.main.querySelectorAll("[data-sd-dd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const voterId = btn.dataset.sdDd;
        const cur = state.currentVoteMeta[voterId] || {};
        castVote(state, voterId, { doubleDown: !cur.doubleDown });
        persistAndRender();
      });
    });
    document.getElementById("btn-sd-reveal").addEventListener("click", triggerSdReveal);
    return;
  }

  // 4) REVEAL PHASE
  const latest = state.roundHistory[state.roundHistory.length - 1];
  const entries = latest?.entries || sd.entries || [];
  const voteCounts = latest?.voteCounts || {};
  const winningIds = new Set(latest?.winningEntryIds || []);
  const sortedEntries = [...entries].sort((a, b) => (voteCounts[b.id] || 0) - (voteCounts[a.id] || 0));
  const board = getSortedLeaderboard(state);
  const hasMore = sd.roundNumber < sd.totalRounds;

  dom.main.innerHTML = `
    <div class="prompt-banner-card is-compact" style="margin-bottom: 18px;">
      <span class="prompt-eyebrow">Round ${sd.roundNumber} of ${sd.totalRounds} Results</span>
      <div class="prompt-quote">“${esc(sd.currentPrompt)}”</div>
    </div>

    <section class="workspace-grid">
      <div class="surface-panel">
        <h2>Prompt Showdown results</h2>
        <ul class="reveal-list" style="margin-top: 14px;">
          ${sortedEntries
            .map((e) => {
              const owner = getPlayerById(state, e.playerId);
              const votes = voteCounts[e.id] || 0;
              const isWinner = winningIds.has(e.id);
              const pts = votes * 2 + (isWinner ? 1 : 0);
              return `
              <li class="reveal-row ${isWinner ? "is-correct" : ""}">
                <div class="player-identity">
                  <span class="player-avatar" style="background-color: ${esc(owner?.color || "#F5B82E")}">${esc(getInitials(owner?.name || "?"))}</span>
                  <div>
                    <div class="player-name">${isWinner ? "👑 " : ""}${esc(e.title)} <span class="small-note">by ${esc(e.artist)}</span></div>
                    <div class="small-note">${state.showdownRevealOwners ? `Picked by <strong>${esc(owner?.name || "Player")}</strong> · ` : ""}${votes} ${votes === 1 ? "vote" : "votes"}</div>
                  </div>
                </div>
                <span class="${pts > 0 ? "reveal-points" : "reveal-miss"}">+${pts} pt${pts === 1 ? "" : "s"}</span>
              </li>`;
            })
            .join("")}
        </ul>
      </div>

      <aside class="surface-panel">
        <h2>Club standings</h2>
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
                  ${delta > 0 ? `<span class="reveal-points">+${delta}</span>` : delta < 0 ? `<span class="reveal-delta-neg">${delta}</span>` : ""}
                  <span class="leaderboard-score">${p.score}</span>
                </div>
              </li>`;
            })
            .join("")}
        </ul>

        <div style="margin-top: 20px;">
          <button type="button" class="btn-primary btn-block" id="btn-sd-next-round">
            ${hasMore ? `Next prompt (Round ${sd.roundNumber + 1} of ${sd.totalRounds})` : "See final podium"}
          </button>
        </div>
      </aside>
    </section>
  `;

  document.getElementById("btn-sd-next-round").addEventListener("click", () => {
    stopPreviewAudio();
    const more = advanceShowdownRound(state);
    if (more) playPaperDraw();
    persistAndRender({ clearVotes: true, clearSubmissions: true });
  });
}

/* ==========================================================================
   AUDIO TWIST PREVIEW RESOLVER + LAUNCHER
   ========================================================================== */

async function ensurePreviewUrlForTrack(track) {
  if (!track) return "";
  if (track.previewUrl) return track.previewUrl;
  try {
    const matches = await searchFallbackCatalog(`${track.title} ${track.artist}`);
    const found = matches.find((m) => m.previewUrl);
    if (found) {
      track.previewUrl = found.previewUrl;
      if (!track.artwork && found.artwork) track.artwork = found.artwork;
      if (!track.releaseYear && found.releaseYear) track.releaseYear = found.releaseYear;
      return track.previewUrl;
    }
  } catch {
    // Ignore
  }
  return "";
}

export async function launchAudioTwistPlayback(round, state, runtime, helpers) {
  if (!round || !round.trackA) return;
  const { saveGameState } = helpers;
  twistEngine.stop();
  runtime.twistStatusMessage = "Loading preview audio...";
  helpers.render();

  const urlA = await ensurePreviewUrlForTrack(round.trackA);
  let urlB = "";
  if (round.twistType === "double" && round.trackB) {
    urlB = await ensurePreviewUrlForTrack(round.trackB);
  }
  saveGameState(state);

  if (!urlA) {
    runtime.twistStatusMessage = "No 30s audio preview found for this track. Skip or replay another round.";
    helpers.render();
    return;
  }

  runtime.twistStatusMessage = "";
  if (round.twistType === "reverse") {
    await twistEngine.playReverse(urlA);
  } else if (round.twistType === "warp") {
    await twistEngine.playWarp(urlA, {
      direction: round.warpDirection || "fast",
      autoNormalize: Boolean(state.twistWarpAutoNormalize),
    });
  } else if (round.twistType === "double") {
    if (!urlB) {
      runtime.twistStatusMessage = "Second track preview missing — playing Track A only.";
      await twistEngine.playNormal(urlA);
    } else {
      await twistEngine.playDouble(urlA, urlB, { balance: 0.5 });
    }
  } else {
    await twistEngine.playNormal(urlA);
  }
  helpers.render();
}

/* ==========================================================================
   HOST VIEW: MODE 5 — AUDIO TWIST (Reverse / Speed-Pitch Warp / Double Track)
   ========================================================================== */

export function renderAudioTwistRound(state, runtime, helpers) {
  const {
    dom,
    esc,
    pinBadgeText,
    openScoreboardModal,
    persistAndRender,
    renderBlitzBarHtml,
    renderVoteStatusBarHtml,
    wireVoteStatusBar,
    syncAutoRevealCountdown,
    clearAutoRevealCountdown,
    saveGameState,
    showToast,
  } = helpers;

  const round = getCurrentTwistRound(state);
  if (!round) {
    twistEngine.stop();
    state.phase = "finished";
    persistAndRender();
    return;
  }

  const totalRounds = state.twist?.rounds?.length || 1;
  const isDouble = round.twistType === "double" && round.trackB;
  const twistTitle = getAudioTwistStyleLabel(round.twistType);
  const twistBadgeColor =
    round.twistType === "reverse" ? "#E0569C" : round.twistType === "warp" ? "#F5B82E" : "#9B7BFF";
  const engineStatus = twistEngine.getStatus();

  // Keep lightweight DOM status bar updated without full re-render on every tick
  twistEngine.onUpdate = (st) => {
    const fill = document.getElementById("twist-progress-fill");
    if (fill) fill.style.width = `${(st.progress * 100).toFixed(1)}%`;
    const rateEl = document.getElementById("twist-rate-readout");
    if (rateEl) rateEl.textContent = `${st.warpRate.toFixed(2)}×`;
    const slider = document.getElementById("twist-warp-slider");
    if (slider && document.activeElement !== slider) slider.value = String(st.warpRate);
    const playBtn = document.getElementById("btn-twist-playpause");
    if (playBtn) playBtn.textContent = st.isLoading ? "Loading audio..." : st.isPlaying ? "Pause" : "Play twist";
  };

  if (state.roundSubPhase === "playing") {
    const votedCount = state.players.filter((p) => Boolean(state.currentVotes[p.id])).length;
    const twRoundKey = `tw_${state.roundIndex}`;

    const triggerTwistReveal = () => {
      clearAutoRevealCountdown?.();
      twistEngine.stop();
      revealTwistRound(state);
      playRevealChord();
      persistAndRender();
    };

    const countdown = syncAutoRevealCountdown?.({
      roundKey: twRoundKey,
      votedCount,
      totalCount: state.players.length,
      onTrigger: triggerTwistReveal,
    });

    const twistHint =
      round.twistType === "reverse"
        ? "Playing backwards! Name the song title (+2) & artist (+1) — both for 4 pts!"
        : round.twistType === "warp"
          ? `${round.warpDirection === "slow" ? "Slowed & pitched down" : "Chipmunk sped up"}! Name the song (+2) & artist (+1)!`
          : "Two songs layered at once! Name Track A and Track B (+2 for one, +5 for BOTH!).";

    dom.main.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
        <p class="small-note" style="margin: 0;">Audio Twist · ${esc(twistTitle)} · Round ${state.roundIndex + 1} of ${totalRounds}${esc(pinBadgeText)}</p>
        <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
      </div>

      ${renderBlitzBarHtml(state.timerSeconds, state.roundStartedAt)}

      <div id="round-vote-status-bar">
        ${renderVoteStatusBarHtml({
          voters: state.players,
          revealLabel: isDouble ? "Reveal both" : "Reveal song",
          canReveal: true,
          countdown,
        })}
      </div>

      <section class="workspace-grid">
        <div class="surface-panel playback-deck">
          <div class="twist-stage-card" style="--twist-color: ${twistBadgeColor};">
            <div class="twist-badge-row">
              <span class="twist-pill">${esc(twistTitle)}</span>
              ${
                round.twistType === "warp"
                  ? `<span class="twist-rate-badge" id="twist-rate-readout">${engineStatus.warpRate.toFixed(2)}×</span>`
                  : ""
              }
            </div>
            <h1 style="font-size: var(--text-heading); margin: 10px 0 6px;">
              ${isDouble ? "Mystery Mashup (2 Tracks)" : "Mystery Twisted Track"}
            </h1>
            <p class="small-note" style="color: var(--text);">${esc(twistHint)}</p>

            <div class="twist-progress-track" style="margin-top: 16px;">
              <div class="twist-progress-fill" id="twist-progress-fill" style="width: ${(engineStatus.progress * 100).toFixed(1)}%;"></div>
            </div>

            ${
              runtime.twistStatusMessage || engineStatus.error
                ? `<div class="notice-banner" style="margin-top: 12px; margin-bottom: 0;">${esc(runtime.twistStatusMessage || engineStatus.error)}</div>`
                : ""
            }

            <div class="playback-toolbar" style="margin-top: 16px;">
              <button type="button" class="btn-primary" id="btn-twist-playpause">
                ${engineStatus.isLoading ? "Loading audio..." : engineStatus.isPlaying ? "Pause" : "Play twist"}
              </button>
              <button type="button" class="btn-secondary" id="btn-twist-restart">Restart</button>
              ${
                round.twistType === "warp"
                  ? `<button type="button" class="btn-secondary" id="btn-twist-nudge">Closer to 1.0×</button>`
                  : ""
              }
            </div>

            ${
              round.twistType === "warp"
                ? `<div class="twist-control-box">
                    <label for="twist-warp-slider" class="small-note">Live DJ speed / pitch slider (0.55× slowed ↔ 1.0× normal ↔ 1.9× chipmunk)</label>
                    <input type="range" id="twist-warp-slider" class="year-range" min="0.55" max="1.9" step="0.02" value="${engineStatus.warpRate.toFixed(2)}" />
                  </div>`
                : ""
            }

            ${
              isDouble
                ? `<div class="twist-control-box">
                    <label for="twist-double-slider" class="small-note">Live Track A / Track B balance (keep centered 50/50 or nudge to help!)</label>
                    <div style="display: flex; align-items: center; gap: 10px; margin-top: 6px;">
                      <span class="small-note">Track A</span>
                      <input type="range" id="twist-double-slider" class="year-range" min="0" max="1" step="0.05" value="${engineStatus.doubleBalance.toFixed(2)}" />
                      <span class="small-note">Track B</span>
                    </div>
                  </div>`
                : ""
            }
          </div>
        </div>

        <aside class="surface-panel">
          <div class="voting-header">
            <div>
              <h2>${isDouble ? "Name BOTH songs!" : "Guess the song & artist"}</h2>
              <p class="small-note">${votedCount} of ${state.players.length} locked in</p>
            </div>
            <label class="live-guesses-toggle" title="Show or hide what each player guessed">
              <span>Show guesses</span>
              <input type="checkbox" class="switch-input switch-input-sm" id="toggle-tw-live-guesses" ${state.showLiveGuesses ? "checked" : ""} />
            </label>
          </div>

          <div class="voter-rows ${!state.showLiveGuesses ? "is-compact-grid" : ""}">
            ${state.players
              .map((voter) => {
                const meta = state.currentVoteMeta[voter.id] || {};
                const locked = Boolean(state.currentVotes[voter.id]);
                const chipsLeft = state.doubleDownChips[voter.id] ?? 0;
                if (!state.showLiveGuesses) {
                  return `
                    <div class="voter-status-row ${locked ? "is-voted" : ""}">
                      <div class="player-identity">
                        <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                        <span class="player-name">${esc(voter.name)}</span>
                      </div>
                      <span class="vote-status-pill ${locked ? "is-locked" : "is-waiting"}">
                        ${locked ? "✓ Locked in" : "Typing..."}
                      </span>
                    </div>`;
                }
                return `
                <div class="voter-row-stack ${locked ? "is-voted" : ""}">
                  <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <div class="player-identity">
                      <span class="player-avatar" style="background-color: ${esc(voter.color)}">${esc(getInitials(voter.name))}</span>
                      <span class="player-name">${esc(voter.name)}</span>
                    </div>
                    <div style="display: flex; align-items: center; gap: 8px;">
                      ${state.mode === "room" ? `<span class="${locked ? "reveal-points" : "small-note"}">${locked ? "Locked ✓" : "Typing..."}</span>` : ""}
                      ${
                        state.doubleDownEnabled
                          ? `<button type="button" class="double-down-btn ${meta.doubleDown ? "is-armed" : ""}" data-tw-dd="${esc(voter.id)}" ${chipsLeft <= 0 ? "disabled" : ""}>
                              ${meta.doubleDown ? "2x ARMED" : `2x (${chipsLeft})`}
                            </button>`
                          : ""
                      }
                    </div>
                  </div>
                  ${
                    isDouble
                      ? `<div class="voter-bonus-row">
                          <input type="text" class="text-input" data-tw-guessa="${esc(voter.id)}" placeholder="Track 1 (title or artist)" value="${esc(meta.guessA || "")}" autocomplete="off" />
                          <input type="text" class="text-input" data-tw-guessb="${esc(voter.id)}" placeholder="Track 2 (title or artist)" value="${esc(meta.guessB || "")}" autocomplete="off" />
                        </div>`
                      : `<div class="voter-bonus-row">
                          <input type="text" class="text-input" data-tw-title="${esc(voter.id)}" placeholder="Song title (+2)" value="${esc(meta.titleGuess || "")}" autocomplete="off" />
                          <input type="text" class="text-input" data-tw-artist="${esc(voter.id)}" placeholder="Artist (+1)" value="${esc(meta.artistGuess || "")}" autocomplete="off" />
                        </div>`
                  }
                </div>`;
              })
              .join("")}
          </div>

          <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--border);">
            <button type="button" class="btn-primary btn-block" id="btn-twist-reveal">
              Reveal ${isDouble ? "both songs" : "original song"}
            </button>
          </div>
        </aside>
      </section>
    `;

    document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
    wireVoteStatusBar?.({ roundKey: twRoundKey, onReveal: triggerTwistReveal, onRerender: helpers.render });
    document.getElementById("toggle-tw-live-guesses")?.addEventListener("change", (e) => {
      state.showLiveGuesses = Boolean(e.target.checked);
      saveGameState(state);
      helpers.render();
    });
    document.getElementById("btn-twist-playpause")?.addEventListener("click", () => {
      const st = twistEngine.getStatus();
      if (!st.mode) {
        launchAudioTwistPlayback(round, state, runtime, helpers);
      } else {
        twistEngine.togglePause();
      }
    });
    document.getElementById("btn-twist-restart")?.addEventListener("click", () => {
      launchAudioTwistPlayback(round, state, runtime, helpers);
    });
    document.getElementById("btn-twist-nudge")?.addEventListener("click", () => {
      twistEngine.nudgeWarpCloserToNormal();
    });
    document.getElementById("twist-warp-slider")?.addEventListener("input", (e) => {
      twistEngine.setWarpRate(Number(e.target.value), { disableAuto: true });
    });
    document.getElementById("twist-double-slider")?.addEventListener("input", (e) => {
      twistEngine.setDoubleBalance(Number(e.target.value));
    });

    dom.main.querySelectorAll("[data-tw-dd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const vid = btn.dataset.twDd;
        const cur = state.currentVoteMeta[vid] || {};
        castVote(state, vid, { doubleDown: !cur.doubleDown });
        persistAndRender();
      });
    });
    dom.main.querySelectorAll("[data-tw-title]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        castVote(state, inp.dataset.twTitle, { titleGuess: e.target.value.trim() });
        saveGameState(state);
      });
    });
    dom.main.querySelectorAll("[data-tw-artist]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        castVote(state, inp.dataset.twArtist, { artistGuess: e.target.value.trim() });
        saveGameState(state);
      });
    });
    dom.main.querySelectorAll("[data-tw-guessa]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        castVote(state, inp.dataset.twGuessa, { guessA: e.target.value.trim() });
        saveGameState(state);
      });
    });
    dom.main.querySelectorAll("[data-tw-guessb]").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        castVote(state, inp.dataset.twGuessb, { guessB: e.target.value.trim() });
        saveGameState(state);
      });
    });

    document.getElementById("btn-twist-reveal").addEventListener("click", triggerTwistReveal);
    return;
  }

  // REVEAL SCREEN (shows normal song(s) + one-click Play Normal + manual +1 credit)
  const latest = state.roundHistory[state.roundHistory.length - 1];
  const board = getSortedLeaderboard(state);
  const hasMore = state.roundIndex + 1 < totalRounds;

  dom.main.innerHTML = `
    <section class="workspace-grid">
      <div class="surface-panel">
        <p class="small-note" style="margin-bottom: 10px;">Audio Twist · ${esc(twistTitle)} Reveal</p>

        <article class="paper-slip">
          <div class="paper-slip-top">
            ${round.trackA.artwork ? `<img class="slip-artwork" src="${esc(round.trackA.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder" aria-hidden="true"></div>`}
            <div class="slip-meta">
              ${isDouble ? `<div class="small-note" style="color: var(--paper-muted); font-weight: 700;">TRACK A</div>` : ""}
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(round.trackA.title)}</h1>
              <div class="slip-artist">${esc(round.trackA.artist)}</div>
            </div>
          </div>
          <div style="margin-top: 12px; display: flex; gap: 10px; flex-wrap: wrap;">
            <button type="button" class="btn-secondary" id="btn-play-normal-a" style="min-height: 36px; padding: 0 14px; background: var(--paper-ink); color: var(--paper); border: none;">▶ Play normal audio</button>
            <a class="text-btn" href="${esc(buildSpotifyOpenUrl(round.trackA))}" target="_blank" rel="noopener" style="color: var(--paper-ink);">Spotify ↗</a>
          </div>
        </article>

        ${
          isDouble
            ? `<article class="paper-slip" style="margin-top: 14px;">
                <div class="paper-slip-top">
                  ${round.trackB.artwork ? `<img class="slip-artwork" src="${esc(round.trackB.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder" aria-hidden="true"></div>`}
                  <div class="slip-meta">
                    <div class="small-note" style="color: var(--paper-muted); font-weight: 700;">TRACK B</div>
                    <h2 class="slip-title" style="font-size: var(--text-heading);">${esc(round.trackB.title)}</h2>
                    <div class="slip-artist">${esc(round.trackB.artist)}</div>
                  </div>
                </div>
                <div style="margin-top: 12px; display: flex; gap: 10px; flex-wrap: wrap;">
                  <button type="button" class="btn-secondary" id="btn-play-normal-b" style="min-height: 36px; padding: 0 14px; background: var(--paper-ink); color: var(--paper); border: none;">▶ Play Track B</button>
                  <a class="text-btn" href="${esc(buildSpotifyOpenUrl(round.trackB))}" target="_blank" rel="noopener" style="color: var(--paper-ink);">Spotify ↗</a>
                </div>
              </article>`
            : ""
        }

        <div class="section-block">
          <h2>Round results</h2>
          <p class="small-note">Typo or shouted it out loud? Tap +1 to give manual credit.</p>
          <ul class="reveal-list">
            ${(latest?.voteBreakdown || [])
              .map((entry) => {
                const voter = getPlayerById(state, entry.voterId);
                const notes = [];
                if (isDouble) {
                  if (entry.matchedA && entry.matchedB) notes.push("Nailed BOTH tracks! (+5)");
                  else if (entry.matchedA || entry.matchedB) notes.push("Got 1 of 2 tracks (+2)");
                  else if (entry.guessA || entry.guessB) notes.push(`Guessed: ${[entry.guessA, entry.guessB].filter(Boolean).join(" / ")}`);
                  else notes.push("No answer");
                } else {
                  if (entry.titleMatched && entry.artistMatched) notes.push("Title & Artist (+4)");
                  else if (entry.titleMatched) notes.push("Song title (+2)");
                  else if (entry.artistMatched) notes.push("Artist (+1)");
                  else if (entry.titleGuess || entry.artistGuess) notes.push(`Guessed: ${[entry.titleGuess, entry.artistGuess].filter(Boolean).join(" · ")}`);
                  else notes.push("No answer");
                }
                if (entry.speedBonus) notes.push("Fast (+1)");
                if (entry.usedDoubleDown) notes.push(entry.isCorrect ? "2x bonus" : "2x miss (-1)");
                if (entry.manualBonus) notes.push(`Host +${entry.manualBonus}`);

                const delta = entry.totalDelta ?? 0;
                return `
                <li class="reveal-row ${delta > 0 ? "is-correct" : ""}">
                  <div class="player-identity">
                    <span class="player-avatar" style="background-color: ${esc(voter?.color || "#888")}">${esc(getInitials(voter?.name || "?"))}</span>
                    <div>
                      <div class="player-name">${esc(voter?.name || "Player")}</div>
                      <div class="small-note">${esc(notes.join(" · "))}</div>
                    </div>
                  </div>
                  <div style="display: flex; align-items: center; gap: 8px;">
                    <button type="button" class="text-btn" data-tw-credit="${esc(entry.voterId)}" title="Award +1 manual point" style="padding: 2px 8px;">+1</button>
                    <span class="${delta > 0 ? "reveal-points" : delta < 0 ? "reveal-delta-neg" : "reveal-miss"}">${delta > 0 ? `+${delta}` : delta} pt${Math.abs(delta) === 1 ? "" : "s"}</span>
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
        <div style="margin-top: 22px;">
          <button type="button" class="btn-primary btn-block" id="btn-twist-next-round">
            ${hasMore ? `Next twisted track (Round ${state.roundIndex + 2} of ${totalRounds})` : "See final podium"}
          </button>
        </div>
      </aside>
    </section>
  `;

  document.getElementById("btn-play-normal-a")?.addEventListener("click", async () => {
    const url = await ensurePreviewUrlForTrack(round.trackA);
    if (url) twistEngine.playNormal(url);
    else showToast("No preview available for Track A.", "error");
  });
  document.getElementById("btn-play-normal-b")?.addEventListener("click", async () => {
    const url = await ensurePreviewUrlForTrack(round.trackB);
    if (url) twistEngine.playNormal(url);
    else showToast("No preview available for Track B.", "error");
  });
  dom.main.querySelectorAll("[data-tw-credit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      adjustTwistManualPoints(state, btn.dataset.twCredit, 1);
      playVoteLock();
      persistAndRender();
    });
  });
  document.getElementById("btn-twist-next-round").addEventListener("click", () => {
    twistEngine.stop();
    const hasNext = advanceToNextRound(state);
    if (hasNext) {
      playPaperDraw();
      runtime.blitzEndBeepedFor = null;
      persistAndRender({ clearVotes: true });
      launchAudioTwistPlayback(getCurrentTwistRound(state), state, runtime, helpers);
    } else {
      persistAndRender();
    }
  });
}

/* ==========================================================================
   HOST VIEW: MODE 6 — MUSIC BINGO (Interactive Cards + Playlist DJ Deck)
   ========================================================================== */

export function renderBingoCardGridHtml(card, marks, gridSize, { falseSquares = [], winningCells = [], interactive = true } = {}, esc) {
  const markSet = new Set(marks || []);
  const falseSet = new Set(falseSquares || []);
  const winSet = new Set(winningCells || []);
  return `
    <div class="bingo-grid" style="--bingo-cols: ${gridSize};">
      ${(card || [])
        .map((cell) => {
          const isMarked = markSet.has(cell.index) || cell.isFree;
          const isFalse = falseSet.has(cell.index);
          const isWin = winSet.has(cell.index);
          const cls = [
            "bingo-cell",
            isMarked ? "is-marked" : "",
            cell.isFree ? "is-free" : "",
            isFalse ? "is-false" : "",
            isWin ? "is-winner" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return `
            <button type="button" class="${cls}" ${interactive ? `data-bingo-cell="${cell.index}"` : "disabled"}>
              <span class="bingo-cell-title">${esc(cell.title)}</span>
              ${!cell.isFree ? `<span class="bingo-cell-artist">${esc(cell.artist)}</span>` : `<span class="bingo-cell-artist">★ FREE ★</span>`}
            </button>
          `;
        })
        .join("")}
    </div>
  `;
}

export function renderMusicBingoRound(state, runtime, helpers) {
  const {
    dom,
    esc,
    pinBadgeText,
    openScoreboardModal,
    persistAndRender,
    stopPreviewAudio,
    autoPlayAndTrackSlip,
    showToast,
  } = helpers;

  const bingo = state.bingo;
  const queue = bingo?.callQueue || [];
  const callIdx = bingo?.callIndex || 0;
  const current = queue[callIdx];

  if (!current) {
    finishMusicBingoGame(state);
    persistAndRender();
    return;
  }

  const revealed = Boolean(bingo.currentRevealed || !state.bingoBlindMode);
  const calledHistory = queue.slice(0, callIdx + 1).reverse();
  const hasMore = callIdx + 1 < queue.length;
  const spotifyOpenUrl = buildSpotifyOpenUrl(current);
  const winners = bingo.winners || [];
  const slipKey = current?.id || current?.title || "";
  const spotifyActiveOrStarting =
    runtime.spotifyConnected &&
    runtime.spotifyPlaybackSlipId === slipKey &&
    (runtime.spotifyPlaybackState === "starting" || runtime.spotifyPlaybackState === "playing");
  const showPreviewAudio = Boolean(current.previewUrl && !spotifyActiveOrStarting);

  // Pass & Play selected card viewer
  if (!runtime.bingoViewPlayerId || !state.players.some((p) => p.id === runtime.bingoViewPlayerId)) {
    runtime.bingoViewPlayerId = state.players[0]?.id || "";
  }
  const activePassPlayer = state.mode === "pass" ? getPlayerById(state, runtime.bingoViewPlayerId) : null;
  const passCard = activePassPlayer ? bingo.cards?.[activePassPlayer.id] || [] : [];
  const passMarks = activePassPlayer ? bingo.marks?.[activePassPlayer.id] || [] : [];
  const passFalse = activePassPlayer ? bingo.lastFalseSquares?.[activePassPlayer.id] || [] : [];
  const passReadyToClaim = activePassPlayer && hasPlayerCompletedBingoPattern(state, activePassPlayer.id) && !winners.some((w) => w.playerId === activePassPlayer.id);

  const renderBingoPlayersSidebarInner = () => `
    <h2>Players' cards (${state.players.length})</h2>
    <p class="small-note">Target: <strong>${esc(getBingoPatternLabel(state.bingoWinPattern))}</strong> · Pool: ${esc(bingo.poolLabel || "Playlist")}</p>

    ${
      winners.length > 0
        ? `<div class="notice-banner is-success" style="margin-top: 12px;">
            <strong>Bingo Winners:</strong>
            ${winners.map((w) => `#${w.rank} ${esc(w.playerName)} (+${w.points} pts)`).join(" · ")}
          </div>`
        : ""
    }

    <ul class="leaderboard-list" style="margin-top: 12px;">
      ${state.players
        .map((p) => {
          const marks = bingo.marks?.[p.id] || [];
          const total = state.bingoGridSize * state.bingoGridSize;
          const winEntry = winners.find((w) => w.playerId === p.id);
          const patternReady = hasPlayerCompletedBingoPattern(state, p.id);
          return `
          <li class="leaderboard-row ${winEntry ? "is-correct" : ""}">
            <div class="player-identity">
              <span class="player-avatar" style="background-color: ${esc(p.color)}">${esc(getInitials(p.name))}</span>
              <div>
                <div class="player-name">${esc(p.name)}</div>
                <div class="small-note">${marks.length} / ${total} daubed</div>
              </div>
            </div>
            <span class="${winEntry || patternReady ? "reveal-points" : "small-note"}">
              ${winEntry ? `🏆 BINGO #${winEntry.rank}` : patternReady ? "Ready to call!" : `${state.scores[p.id] || 0} pts`}
            </span>
          </li>`;
        })
        .join("")}
    </ul>

    <div style="margin-top: 22px; padding-top: 16px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px;">
      <button type="button" class="btn-secondary btn-block" id="btn-bingo-finish">
        ${winners.length > 0 ? "End game & show final podium" : "Finish Bingo early"}
      </button>
    </div>
  `;

  // Surgical in-place update while staying on the same Bingo track so audio never restarts when players daub!
  const bingoStageKey = `${callIdx}_${revealed ? 1 : 0}_${showPreviewAudio ? 1 : 0}_${state.mode === "pass" ? runtime.bingoViewPlayerId : "room"}`;
  const existingBingo = dom.main.querySelector("[data-bingo-stage]");
  if (existingBingo && existingBingo.dataset.bingoStage === bingoStageKey && state.mode === "room") {
    const eventWrap = document.getElementById("bingo-event-banner");
    if (eventWrap) {
      eventWrap.innerHTML = bingo.lastEvent
        ? `<div class="notice-banner ${bingo.lastEvent.type === "bingo_win" ? "is-success" : ""}" style="font-weight: 600;">${esc(bingo.lastEvent.message)}</div>`
        : "";
    }
    const sidebar = document.getElementById("bingo-players-sidebar");
    if (sidebar) {
      sidebar.innerHTML = renderBingoPlayersSidebarInner();
      document.getElementById("btn-bingo-finish")?.addEventListener("click", () => {
        stopPreviewAudio();
        finishMusicBingoGame(state);
        playRevealChord();
        persistAndRender();
      });
    }
    return;
  }

  dom.main.innerHTML = `
    <div data-bingo-stage="${esc(bingoStageKey)}">
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; flex-wrap: wrap;">
      <p class="small-note" style="margin: 0;">Music Bingo (${state.bingoGridSize}×${state.bingoGridSize} · ${esc(getBingoPatternLabel(state.bingoWinPattern))}) · Track ${callIdx + 1} of ${queue.length}${esc(pinBadgeText)}</p>
      <button type="button" class="text-btn" id="btn-open-standings">Club standings</button>
    </div>

    <div id="bingo-event-banner">
    ${
      bingo.lastEvent
        ? `<div class="notice-banner ${bingo.lastEvent.type === "bingo_win" ? "is-success" : ""}" style="font-weight: 600;">
            ${esc(bingo.lastEvent.message)}
          </div>`
        : ""
    }
    </div>

    <section class="workspace-grid">
      <div class="surface-panel playback-deck">
        <article class="paper-slip">
          <div class="paper-slip-top">
            ${revealed && current.artwork ? `<img class="slip-artwork" src="${esc(current.artwork)}" alt="" />` : `<div class="slip-vinyl-placeholder is-spinning" aria-hidden="true"></div>`}
            <div class="slip-meta">
              <div class="small-note" style="color: var(--paper-muted); font-weight: 700;">CALL #${callIdx + 1}${current.playlistName ? ` · ${esc(current.playlistName)}` : ""}</div>
              <h1 class="slip-title" style="font-size: var(--text-heading);">${esc(revealed ? current.title : "Mystery Bingo Track")}</h1>
              <div class="slip-artist">${esc(revealed ? current.artist : "Listen & tap matching square on your Bingo card!")}</div>
            </div>
          </div>
        </article>

        ${
          showPreviewAudio
            ? `<audio id="stage-preview-audio" class="preview-audio" controls autoplay src="${esc(current.previewUrl)}"></audio>`
            : ""
        }

        <div class="playback-toolbar">
          <button type="button" class="btn-primary" id="btn-bingo-next">
            ${hasMore ? `Play next song (#${callIdx + 2})` : "Finish Music Bingo"}
          </button>
          ${
            state.bingoBlindMode && !revealed
              ? `<button type="button" class="btn-secondary" id="btn-bingo-reveal">Reveal track title</button>`
              : ""
          }
          <button type="button" class="btn-secondary" id="btn-bingo-replay">Replay</button>
          ${revealed ? `<a class="text-btn" href="${esc(spotifyOpenUrl)}" target="_blank" rel="noopener">Spotify ↗</a>` : ""}
        </div>

        ${
          state.mode === "pass" && activePassPlayer
            ? `<div class="section-block">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 12px;">
                  <h2>Bingo Cards (Pass &amp; Play)</h2>
                  <div class="chip-grid">
                    ${state.players
                      .map(
                        (p) => `
                      <button type="button" class="filter-chip ${p.id === activePassPlayer.id ? "is-active" : ""}" data-bingo-tab="${esc(p.id)}">
                        ${esc(p.name)} (${(bingo.marks?.[p.id] || []).length})
                      </button>`
                      )
                      .join("")}
                  </div>
                </div>
                ${renderBingoCardGridHtml(passCard, passMarks, state.bingoGridSize, { falseSquares: passFalse, interactive: true }, esc)}
                <div style="margin-top: 14px;">
                  <button type="button" class="btn-primary btn-block ${passReadyToClaim ? "is-bingo-glow" : ""}" id="btn-pass-claim-bingo" ${passReadyToClaim ? "" : "disabled"}>
                    ${passReadyToClaim ? `SHOUT BINGO for ${esc(activePassPlayer.name)}!` : `Mark ${esc(getBingoPatternLabel(state.bingoWinPattern))} to call Bingo`}
                  </button>
                </div>
              </div>`
            : ""
        }

        <div class="section-block">
          <h3>Played tracks history (${calledHistory.length})</h3>
          <div class="bingo-history-list">
            ${calledHistory
              .map((t, i) => {
                const isCurrent = i === 0;
                const hide = isCurrent && !revealed;
                const callNum = callIdx + 1 - i;
                return `
                  <div class="bingo-history-pill ${isCurrent ? "is-current" : ""}">
                    <span class="bingo-history-num">#${callNum}</span>
                    <span>${hide ? "Now playing (hidden)..." : `${esc(t.title)} — ${esc(t.artist)}`}</span>
                  </div>`;
              })
              .join("")}
          </div>
        </div>
      </div>

      <aside class="surface-panel" id="bingo-players-sidebar">
        ${renderBingoPlayersSidebarInner()}
      </aside>
    </section>
    </div>
  `;

  document.getElementById("btn-open-standings")?.addEventListener("click", openScoreboardModal);
  document.getElementById("btn-bingo-reveal")?.addEventListener("click", () => {
    revealCurrentBingoTrack(state);
    playVoteLock();
    persistAndRender();
  });
  document.getElementById("btn-bingo-replay")?.addEventListener("click", () => {
    autoPlayAndTrackSlip(current);
  });
  document.getElementById("btn-bingo-next")?.addEventListener("click", () => {
    stopPreviewAudio();
    const more = advanceBingoCall(state);
    if (more) {
      playPaperDraw();
      persistAndRender();
      autoPlayAndTrackSlip(state.bingo.callQueue[state.bingo.callIndex]);
    } else {
      playRevealChord();
      persistAndRender();
    }
  });
  document.getElementById("btn-bingo-finish")?.addEventListener("click", () => {
    stopPreviewAudio();
    finishMusicBingoGame(state);
    playRevealChord();
    persistAndRender();
  });

  // Pass & Play card interactions
  dom.main.querySelectorAll("[data-bingo-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      runtime.bingoViewPlayerId = btn.dataset.bingoTab;
      helpers.render();
    });
  });
  dom.main.querySelectorAll("[data-bingo-cell]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!activePassPlayer) return;
      toggleBingoMark(state, activePassPlayer.id, Number(btn.dataset.bingoCell));
      playVoteLock();
      persistAndRender();
    });
  });
  document.getElementById("btn-pass-claim-bingo")?.addEventListener("click", () => {
    if (!activePassPlayer) return;
    const res = claimMusicBingo(state, activePassPlayer.id);
    if (!res.ok) {
      showToast(res.error, "error");
      return;
    }
    if (res.valid) {
      playRevealChord();
      showToast(`BINGO! ${activePassPlayer.name} wins!`, "success");
    } else {
      playTimerEnd();
      showToast("False Bingo! Uncalled squares have been cleared.", "error");
    }
    persistAndRender();
  });
}

/* ==========================================================================
   PHONE CLIENT VIEWS FOR ALL 3 NEW MODES
   ========================================================================== */

export function renderPhoneNewModeRound(room, runtime, helpers) {
  const { dom, esc, reconnectBanner, renderBlitzBarHtml, renderSearchResultsHtml, wirePhoneReconnect, showToast } = helpers;
  const round = room.currentRound;
  const variant = room.gameVariant;

  // --- 1) PROMPT SHOWDOWN ON PHONE ---
  if (variant === "prompt_showdown") {
    const sd = room.showdown || {};
    const sub = round?.subPhase || "showdown_submit";

    if (sub === "showdown_submit") {
      const roundKey = `sd_sub_${sd.roundNumber}`;
      if (runtime.phoneShowdownSubKey !== roundKey) {
        runtime.phoneShowdownSubKey = roundKey;
        runtime.phoneDraftSlips = Array.isArray(room.mySlips) ? [...room.mySlips] : [];
        runtime.searchResults = [];
        runtime.searchQuery = "";
      }
      const mySlips = runtime.phoneDraftSlips;
      const submitted = mySlips.length > 0;

      dom.main.innerHTML = `
        <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
          ${reconnectBanner}
          <p class="small-note">Prompt Showdown · Round ${sd.roundNumber || 1} of ${sd.totalRounds || 5}</p>
          <div class="prompt-banner-card is-compact" style="margin: 10px 0 16px;">
            <span class="prompt-eyebrow">Pick a song for this prompt</span>
            <div class="prompt-quote">“${esc(sd.currentPrompt || "")}”</div>
          </div>

          ${
            !submitted
              ? `<form class="input-row" id="phone-sd-search-form">
                  <input type="text" id="phone-sd-search-input" class="text-input" placeholder="Search song or paste Spotify / YouTube link" value="${esc(runtime.searchQuery)}" autocomplete="off" />
                  <button type="submit" class="btn-secondary" id="phone-sd-search-btn">${runtime.searchLoading ? "..." : "Search"}</button>
                </form>
                <div id="phone-sd-search-results">${renderSearchResultsHtml()}</div>
                <form id="phone-sd-manual-form" style="margin-top: 14px; display: flex; flex-direction: column; gap: 10px;">
                  <input type="text" id="phone-sd-manual-title" class="text-input" placeholder="Or type song title" value="${esc(runtime.manualTitleDraft || "")}" autocomplete="off" />
                  <input type="text" id="phone-sd-manual-artist" class="text-input" placeholder="Artist name" value="${esc(runtime.manualArtistDraft || "")}" autocomplete="off" />
                  <button type="submit" class="btn-secondary">Submit song</button>
                </form>`
              : `<div class="notice-banner is-success">Your pick is locked in! Watch the host screen.</div>
                <ul class="my-slips-list">
                  ${mySlips
                    .map(
                      (s) => `
                    <li class="my-slip-row">
                      <div><strong>${esc(s.title)}</strong><span>${esc(s.artist)}</span></div>
                      <button type="button" class="btn-danger-link" id="btn-phone-sd-clear">Change</button>
                    </li>`
                    )
                    .join("")}
                </ul>`
          }
        </section>
      `;

      wirePhoneReconnect();
      const syncPick = async () => {
        try {
          await runtime.phoneClient.submitSlips(runtime.phoneDraftSlips);
          playSlipDrop();
          helpers.renderPhoneClient();
        } catch (err) {
          showToast(err.message || "Could not submit song.", "error");
        }
      };

      const inp = document.getElementById("phone-sd-search-input");

      const bindSdPickButtons = () => {
        const liveWrap = document.getElementById("phone-sd-search-results") || dom.main;
        liveWrap.querySelectorAll("[data-pick-track]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const t = runtime.searchResults[Number(btn.dataset.pickTrack)];
            if (!t) return;
            runtime.phoneDraftSlips = [t];
            runtime.searchResults = [];
            runtime.searchDoneEmpty = false;
            runtime.searchError = "";
            runtime.searchQuery = "";
            await syncPick();
          });
        });
      };

      const updateSdResults = () => {
        const liveWrap = document.getElementById("phone-sd-search-results");
        const liveBtn = document.getElementById("phone-sd-search-btn");
        if (liveWrap) {
          liveWrap.innerHTML = renderSearchResultsHtml();
          bindSdPickButtons();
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
          updateSdResults();
          return;
        }
        const seq = ++runtime.searchSeq;
        runtime.searchLoading = true;
        runtime.searchDoneEmpty = false;
        runtime.searchError = "";
        updateSdResults();
        try {
          let results = null;
          if (!parseYouTubeVideoId(trimmed) && !trimmed.includes("open.spotify.com/track/") && runtime.phoneClient?.searchViaHost) {
            results = await runtime.phoneClient.searchViaHost(trimmed).catch(() => null);
          }
          if (!Array.isArray(results) || results.length === 0) {
            results = await searchTracksUnified(trimmed, false);
          }
          if (seq !== runtime.searchSeq) return;
          runtime.searchResults = results;
          runtime.searchDoneEmpty = results.length === 0;
        } catch {
          if (seq !== runtime.searchSeq) return;
          runtime.searchResults = [];
          runtime.searchError = "Search failed right now. Try again or add manually below.";
        } finally {
          if (seq !== runtime.searchSeq) return;
          runtime.searchLoading = false;
          updateSdResults();
        }
      };

      document.getElementById("phone-sd-search-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
        await runSearch(inp?.value || "");
      });

      inp?.addEventListener("input", () => {
        const val = inp.value;
        runtime.searchQuery = val;
        if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
        const trimmed = val.trim();
        if (!trimmed) {
          runtime.searchResults = [];
          runtime.searchDoneEmpty = false;
          runtime.searchError = "";
          runtime.searchLoading = false;
          updateSdResults();
          return;
        }
        if (trimmed.length >= 2) {
          runtime.searchDebounceTimer = window.setTimeout(() => runSearch(trimmed), 320);
        }
      });

      inp?.addEventListener("paste", () => {
        window.setTimeout(() => {
          const val = inp.value.trim();
          if (parseYouTubeVideoId(val) || val.includes("open.spotify.com/track/") || val.startsWith("spotify:track:")) {
            if (runtime.searchDebounceTimer) window.clearTimeout(runtime.searchDebounceTimer);
            runSearch(val);
          }
        }, 30);
      });

      bindSdPickButtons();

      document.getElementById("phone-sd-manual-title")?.addEventListener("input", (e) => {
        runtime.manualTitleDraft = e.target.value;
      });
      document.getElementById("phone-sd-manual-artist")?.addEventListener("input", (e) => {
        runtime.manualArtistDraft = e.target.value;
      });
      document.getElementById("phone-sd-manual-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const title = document.getElementById("phone-sd-manual-title").value.trim();
        const artist = document.getElementById("phone-sd-manual-artist").value.trim();
        if (!title || !artist) return;
        runtime.phoneDraftSlips = [{ title, artist }];
        runtime.manualTitleDraft = "";
        runtime.manualArtistDraft = "";
        await syncPick();
      });
      document.getElementById("btn-phone-sd-clear")?.addEventListener("click", async () => {
        runtime.phoneDraftSlips = [];
        await syncPick();
      });
      return true;
    }

    if (sub === "showdown_listen") {
      const idx = sd.listenIndex || 0;
      const entries = sd.entries || [];
      const cur = entries[idx];
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Prompt Showdown · Listening to Entry #${idx + 1} of ${entries.length}</p>
          <div class="prompt-banner-card is-compact" style="margin: 12px 0 18px; text-align: left;">
            <span class="prompt-eyebrow">Prompt</span>
            <div class="prompt-quote">“${esc(sd.currentPrompt || "")}”</div>
          </div>
          <h2>${esc(cur?.title || "Listening...")}</h2>
          <p>${esc(cur?.artist || "")}</p>
          <p class="small-note">Voting opens on your phone right after all entries play!</p>
        </section>
      `;
      wirePhoneReconnect();
      return true;
    }

    if (sub === "showdown_vote") {
      const entries = sd.entries || [];
      const roundKey = `sd_vote_${sd.roundNumber}`;
      if (runtime.phoneVoteDraft.roundKey !== roundKey) {
        runtime.phoneVoteDraft = {
          entryId: room.myVoteMeta?.entryId || "",
          doubleDown: Boolean(room.myVoteMeta?.doubleDown),
          roundKey,
        };
      }
      const draft = runtime.phoneVoteDraft;
      const chipsLeft = room.myChips ?? 0;

      dom.main.innerHTML = `
        <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
          ${reconnectBanner}
          ${renderBlitzBarHtml(room.timerSeconds, room.roundStartedAt)}
          <div class="prompt-banner-card is-compact" style="margin-bottom: 14px;">
            <span class="prompt-eyebrow">Vote for the best fit!</span>
            <div class="prompt-quote">“${esc(sd.currentPrompt || "")}”</div>
          </div>

          <div class="showdown-vote-list">
            ${entries
              .map((e, i) => {
                const isMine = e.isMine;
                const selected = draft.entryId === e.id;
                return `
                <button type="button" class="showdown-entry-btn ${selected ? "is-selected" : ""} ${isMine ? "is-mine" : ""}" ${isMine ? "disabled" : `data-phone-sd-pick="${esc(e.id)}"`}>
                  <div>
                    <strong>#${i + 1} · ${esc(e.title)}</strong>
                    <div class="small-note">${esc(e.artist)}</div>
                  </div>
                  <span class="small-note">${isMine ? "Your pick" : selected ? "Picked ✓" : "Vote"}</span>
                </button>`;
              })
              .join("")}
          </div>

          ${
            room.doubleDownEnabled
              ? `<div style="margin-top: 14px;">
                  <button type="button" class="double-down-btn ${draft.doubleDown ? "is-armed" : ""}" id="btn-phone-sd-dd" ${chipsLeft <= 0 ? "disabled" : ""}>
                    ${draft.doubleDown ? "Double Down ARMED (+2 if winner / -1)" : `Double Down (${chipsLeft} left)`}
                  </button>
                </div>`
              : ""
          }

          <div style="margin-top: 16px;">
            <button type="button" class="btn-primary btn-block" id="btn-phone-sd-lock" ${draft.entryId ? "" : "disabled"}>
              ${room.myVote ? "Update vote" : "Lock in vote"}
            </button>
          </div>
          ${room.myVote ? `<p class="small-note" style="margin-top: 8px; color: var(--accent); text-align: center;">Vote locked in!</p>` : ""}
        </section>
      `;

      wirePhoneReconnect();
      dom.main.querySelectorAll("[data-phone-sd-pick]").forEach((btn) => {
        btn.addEventListener("click", () => {
          draft.entryId = btn.dataset.phoneSdPick;
          helpers.renderPhoneClient();
        });
      });
      document.getElementById("btn-phone-sd-dd")?.addEventListener("click", () => {
        draft.doubleDown = !draft.doubleDown;
        helpers.renderPhoneClient();
      });
      document.getElementById("btn-phone-sd-lock")?.addEventListener("click", async () => {
        if (!draft.entryId) return;
        try {
          const payload = { entryId: draft.entryId, doubleDown: Boolean(draft.doubleDown) };
          await runtime.phoneClient.submitVote(payload);
          room.myVote = draft.entryId;
          room.myVoteMeta = payload;
          playVoteLock();
          helpers.renderPhoneClient();
        } catch (err) {
          showToast(err.message || "Could not lock vote.", "error");
        }
      });
      return true;
    }

    if (sub === "showdown_reveal") {
      const winnerNames = (sd.lastWinnerNames || []).join(" & ");
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Prompt Showdown · Round ${sd.roundNumber} Reveal</p>
          <h1>${winnerNames ? `👑 ${esc(winnerNames)}` : "Round complete!"}</h1>
          <p>“${esc(sd.currentPrompt || "")}”</p>
          <p class="small-note">Your total score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></p>
        </section>
      `;
      wirePhoneReconnect();
      return true;
    }
    return true;
  }

  // --- 2) AUDIO TWIST ON PHONE ---
  if (variant === "audio_twist") {
    const tw = room.twist || {};
    const isDouble = tw.twistType === "double";

    if (round?.revealed) {
      const delta = round.myTotalDelta ?? 0;
      dom.main.innerHTML = `
        <section class="handoff-stage">
          ${reconnectBanner}
          <p class="small-note">Audio Twist · ${esc(getAudioTwistStyleLabel(tw.twistType))} Reveal</p>
          <h1>${esc(round.title)}</h1>
          <p>${esc(round.artist)}</p>
          ${
            tw.trackB
              ? `<p style="margin-top: -12px;">+ <strong>${esc(tw.trackB.title)}</strong> by ${esc(tw.trackB.artist)}</p>`
              : ""
          }
          <p class="small-note">Round: <strong>${delta >= 0 ? `+${delta}` : delta}</strong> · Total score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></p>
        </section>
      `;
      wirePhoneReconnect();
      return true;
    }

    const roundKey = `twist_${round?.roundNumber || 1}_${tw.twistType}`;
    if (runtime.phoneVoteDraft.roundKey !== roundKey) {
      runtime.phoneVoteDraft = {
        titleGuess: room.myVoteMeta?.titleGuess || "",
        artistGuess: room.myVoteMeta?.artistGuess || "",
        guessA: room.myVoteMeta?.guessA || "",
        guessB: room.myVoteMeta?.guessB || "",
        doubleDown: Boolean(room.myVoteMeta?.doubleDown),
        roundKey,
      };
    }
    const draft = runtime.phoneVoteDraft;
    const chipsLeft = room.myChips ?? 0;
    const canLock = isDouble
      ? Boolean(draft.guessA.trim() || draft.guessB.trim())
      : Boolean(draft.titleGuess.trim() || draft.artistGuess.trim());

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        ${renderBlitzBarHtml(room.timerSeconds, room.roundStartedAt)}
        <p class="small-note">Audio Twist · ${esc(getAudioTwistStyleLabel(tw.twistType))} · Round ${round?.roundNumber || 1} of ${round?.totalRounds || 1}</p>
        <h2>${isDouble ? "Name BOTH layered songs!" : "What song is playing?"}</h2>
        <p class="small-note" style="margin-bottom: 14px;">
          ${isDouble ? "Type either the title or artist of each song (any order). +2 for one, +5 for BOTH!" : "Title (+2), Artist (+1), or BOTH for +4 points!"}
        </p>

        ${
          isDouble
            ? `<div style="display: flex; flex-direction: column; gap: 10px;">
                <input type="text" class="text-input" id="phone-tw-guessa" placeholder="Song 1 (title or artist)" value="${esc(draft.guessA)}" autocomplete="off" />
                <input type="text" class="text-input" id="phone-tw-guessb" placeholder="Song 2 (title or artist)" value="${esc(draft.guessB)}" autocomplete="off" />
              </div>`
            : `<div style="display: flex; flex-direction: column; gap: 10px;">
                <input type="text" class="text-input" id="phone-tw-title" placeholder="Song title (+2 pts)" value="${esc(draft.titleGuess)}" autocomplete="off" />
                <input type="text" class="text-input" id="phone-tw-artist" placeholder="Artist (+1 pt)" value="${esc(draft.artistGuess)}" autocomplete="off" />
              </div>`
        }

        ${
          room.doubleDownEnabled
            ? `<div style="margin-top: 14px;">
                <button type="button" class="double-down-btn ${draft.doubleDown ? "is-armed" : ""}" id="btn-phone-tw-dd" ${chipsLeft <= 0 ? "disabled" : ""}>
                  ${draft.doubleDown ? "Double Down ARMED (+2 / -1)" : `Double Down (${chipsLeft} left)`}
                </button>
              </div>`
            : ""
        }

        <div style="margin-top: 18px;">
          <button type="button" class="btn-primary btn-block" id="btn-phone-tw-lock" ${canLock ? "" : "disabled"}>
            ${room.myVote ? "Update locked guess" : "Lock in guess"}
          </button>
        </div>
        ${room.myVote ? `<p class="small-note" style="margin-top: 10px; color: var(--accent); text-align: center;">Guess locked in! Waiting for the reveal.</p>` : ""}
      </section>
    `;

    wirePhoneReconnect();
    const refreshBtn = () => {
      const btn = document.getElementById("btn-phone-tw-lock");
      if (!btn) return;
      const ok = isDouble
        ? Boolean(draft.guessA.trim() || draft.guessB.trim())
        : Boolean(draft.titleGuess.trim() || draft.artistGuess.trim());
      btn.disabled = !ok;
    };
    document.getElementById("phone-tw-title")?.addEventListener("input", (e) => {
      draft.titleGuess = e.target.value;
      refreshBtn();
    });
    document.getElementById("phone-tw-artist")?.addEventListener("input", (e) => {
      draft.artistGuess = e.target.value;
      refreshBtn();
    });
    document.getElementById("phone-tw-guessa")?.addEventListener("input", (e) => {
      draft.guessA = e.target.value;
      refreshBtn();
    });
    document.getElementById("phone-tw-guessb")?.addEventListener("input", (e) => {
      draft.guessB = e.target.value;
      refreshBtn();
    });
    document.getElementById("btn-phone-tw-dd")?.addEventListener("click", () => {
      draft.doubleDown = !draft.doubleDown;
      helpers.renderPhoneClient();
    });
    document.getElementById("btn-phone-tw-lock")?.addEventListener("click", async () => {
      try {
        const payload = {
          titleGuess: !isDouble ? draft.titleGuess.trim() : "",
          artistGuess: !isDouble ? draft.artistGuess.trim() : "",
          guessA: isDouble ? draft.guessA.trim() : "",
          guessB: isDouble ? draft.guessB.trim() : "",
          doubleDown: Boolean(draft.doubleDown),
        };
        await runtime.phoneClient.submitVote(payload);
        room.myVote = "twist_locked";
        room.myVoteMeta = payload;
        playVoteLock();
        helpers.renderPhoneClient();
      } catch (err) {
        showToast(err.message || "Could not lock guess.", "error");
      }
    });
    return true;
  }

  // --- 3) MUSIC BINGO ON PHONE ---
  if (variant === "music_bingo") {
    const b = room.bingo || {};
    const card = b.myCard || [];
    const marks = b.myMarks || [];
    const gridSize = Number(b.gridSize) || 4;
    const myWin = (b.winners || []).find((w) => w.playerId === runtime.phonePlayerId);
    const canClaim = Boolean(b.myHasPattern && !myWin);
    const curCall = b.currentCall;
    const showCurrentTitle = Boolean(b.currentRevealed || !b.blindMode);

    dom.main.innerHTML = `
      <section class="surface-panel" style="max-width: 560px; margin: 0 auto;">
        ${reconnectBanner}
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; flex-wrap: wrap;">
          <span class="small-note">Music Bingo · Track #${(b.callIndex || 0) + 1} · Target: <strong>${esc(getBingoPatternLabel(b.winPattern))}</strong></span>
          <span class="small-note">Score: <strong>${room.scores?.[runtime.phonePlayerId] || 0}</strong></span>
        </div>

        <div class="bingo-now-bar">
          <strong>${showCurrentTitle && curCall ? esc(curCall.title) : `Track #${(b.callIndex || 0) + 1} playing...`}</strong>
          <span class="small-note">${showCurrentTitle && curCall ? esc(curCall.artist) : "Listen & tap matching squares below!"}</span>
        </div>

        ${
          myWin
            ? `<div class="notice-banner is-success" style="margin-top: 12px;">🏆 You got BINGO (#${myWin.rank}, +${myWin.points} pts)! Keep daubing for extra square points!</div>`
            : ""
        }

        ${
          (b.myLastFalseSquares || []).length > 0
            ? `<div class="notice-banner" style="margin-top: 12px;">False Bingo! Red square(s) haven't been played yet and were unmarked.</div>`
            : ""
        }

        <div style="margin-top: 14px;">
          ${renderBingoCardGridHtml(
            card,
            marks,
            gridSize,
            {
              falseSquares: b.myLastFalseSquares || [],
              winningCells: myWin?.winningCells || [],
              interactive: true,
            },
            esc
          )}
        </div>

        <div style="margin-top: 16px;">
          <button type="button" class="btn-primary btn-block ${canClaim ? "is-bingo-glow" : ""}" id="btn-phone-claim-bingo" ${canClaim ? "" : "disabled"}>
            ${myWin ? `BINGO Verified (#${myWin.rank}) ✓` : canClaim ? "SHOUT BINGO!" : `Complete ${esc(getBingoPatternLabel(b.winPattern))} to call Bingo`}
          </button>
        </div>
      </section>
    `;

    wirePhoneReconnect();
    dom.main.querySelectorAll("[data-bingo-cell]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.bingoCell);
        // Optimistic local toggle for crisp tactile response on mobile!
        const cell = card[idx];
        if (!cell || cell.isFree) return;
        const set = new Set(b.myMarks || []);
        if (set.has(idx)) set.delete(idx);
        else set.add(idx);
        b.myMarks = [...set];
        playVoteLock();
        helpers.renderPhoneClient();
        try {
          await runtime.phoneClient.sendAction("bingo_daub", { cellIndex: idx });
        } catch (err) {
          showToast(err.message || "Could not sync daub.", "error");
        }
      });
    });

    document.getElementById("btn-phone-claim-bingo")?.addEventListener("click", async () => {
      try {
        await runtime.phoneClient.sendAction("bingo_claim", {});
      } catch (err) {
        showToast(err.message || "Could not send Bingo claim.", "error");
      }
    });
    return true;
  }

  return false;
}
