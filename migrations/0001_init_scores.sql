-- Arcade persistent high scores & tamper-resistant game sessions
-- Non-destructive & idempotent: safe to re-run without wiping or duplicating records.

CREATE TABLE IF NOT EXISTS high_scores (
  id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  score INTEGER NOT NULL,
  run_duration_ms INTEGER NOT NULL,
  date_set TEXT NOT NULL,
  session_id TEXT UNIQUE,
  is_seed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_high_scores_machine_rank
  ON high_scores (machine_id, score DESC, date_set DESC);

CREATE TABLE IF NOT EXISTS game_sessions (
  session_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  client_ip_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_game_sessions_expires
  ON game_sessions (expires_at);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);
