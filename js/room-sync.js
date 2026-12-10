/**
 * Multi-Phone Club Room sync client backed by server.py (/api/rooms/*).
 * Allows club members on the same Wi-Fi to submit songs secretly and vote from their phones.
 */

export async function fetchServerInfo() {
  try {
    const resp = await fetch("/api/info");
    if (!resp.ok) return null;
    return await resp.json();
  } catch {
    return null;
  }
}

export async function createClubRoom({ songsPerPlayer, hideTitleUntilReveal, players }) {
  const resp = await fetch("/api/rooms", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phase: "lobby",
      songsPerPlayer,
      hideTitleUntilReveal,
      players,
    }),
  });
  if (!resp.ok) throw new Error("Could not create club room on local server.");
  return resp.json();
}

export async function fetchHostRoom(code) {
  const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}?role=host`);
  if (!resp.ok) throw new Error("Room no longer active.");
  return resp.json();
}

export async function syncHostRoom(code, payload) {
  const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!resp.ok) throw new Error("Room sync failed.");
  return resp.json();
}

export async function joinClubRoomAsPlayer(code, { name, color }) {
  const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, color }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "Could not join room.");
  return data;
}

export async function fetchPlayerRoomView(code, playerId) {
  const resp = await fetch(
    `/api/rooms/${encodeURIComponent(code)}?role=player&playerId=${encodeURIComponent(playerId)}`
  );
  if (!resp.ok) throw new Error("Room ended or not found.");
  return resp.json();
}

export async function submitPlayerSlips(code, playerId, slips) {
  const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playerId, slips }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "Could not drop songs in pot.");
  return data;
}

export async function submitPlayerVote(code, voterId, guessedPlayerId) {
  const resp = await fetch(`/api/rooms/${encodeURIComponent(code)}/vote`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ voterId, guessedPlayerId }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || "Could not lock vote.");
  return data;
}
