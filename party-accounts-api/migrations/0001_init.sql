-- Shared Accounts & Stats Schema (Guilty Tracker + Party Hub Games)
-- Safe for Cloudflare D1 Free Tier with indexed lookups.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  avatar_color TEXT NOT NULL DEFAULT '#1ED760',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT NOT NULL,               -- 'sync_code' | 'google' | 'spotify'
  provider_subject_hash TEXT NOT NULL,  -- SHA-256 hex digest of sync code or OAuth subject
  created_at INTEGER NOT NULL,
  UNIQUE(provider, provider_subject_hash),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_auth_user ON auth_identities(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,          -- SHA-256 hex digest of bearer token
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL,               -- 'guilty_tracker' | 'party_hub'
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS user_stats (
  user_id TEXT NOT NULL,
  platform TEXT NOT NULL,               -- 'guilty_tracker' | 'party_hub'
  game_mode TEXT NOT NULL,
  games_played INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  podiums INTEGER NOT NULL DEFAULT 0,
  total_points INTEGER NOT NULL DEFAULT 0,
  best_score INTEGER NOT NULL DEFAULT 0,
  last_played_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, platform, game_mode),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_stats_user ON user_stats(user_id);
CREATE INDEX IF NOT EXISTS idx_stats_leaderboard ON user_stats(platform, game_mode, wins DESC, total_points DESC);

CREATE TABLE IF NOT EXISTS match_history (
  id TEXT PRIMARY KEY,
  match_key TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL,
  game_mode TEXT NOT NULL,
  player_count INTEGER NOT NULL,
  played_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS match_participants (
  match_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  score INTEGER NOT NULL,
  placement INTEGER NOT NULL,
  won INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (match_id, user_id),
  FOREIGN KEY (match_id) REFERENCES match_history(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_participants_user ON match_participants(user_id, match_id);
