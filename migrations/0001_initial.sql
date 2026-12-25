-- Signal Trail initial schema.
-- All FlyWire root IDs are TEXT: they exceed JavaScript's safe integer range.

CREATE TABLE neurons (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cell_type TEXT,
  superclass TEXT,
  cell_class TEXT,
  cell_subclass TEXT,
  neurotransmitter TEXT,
  side TEXT,
  role TEXT NOT NULL DEFAULT 'A neuron in this curated circuit.',
  x REAL NOT NULL,
  y REAL NOT NULL,
  in_degree INTEGER NOT NULL DEFAULT 0,
  out_degree INTEGER NOT NULL DEFAULT 0,
  in_synapses INTEGER NOT NULL DEFAULT 0,
  out_synapses INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_neurons_name ON neurons(name);
CREATE INDEX idx_neurons_superclass ON neurons(superclass);

CREATE TABLE connections (
  pre_id TEXT NOT NULL REFERENCES neurons(id),
  post_id TEXT NOT NULL REFERENCES neurons(id),
  synapses INTEGER NOT NULL CHECK (synapses > 0),
  PRIMARY KEY (pre_id, post_id)
) WITHOUT ROWID;

CREATE INDEX idx_connections_post ON connections(post_id, synapses DESC);

CREATE TABLE puzzle_pool (
  slot INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  blurb TEXT NOT NULL,
  difficulty TEXT NOT NULL CHECK (difficulty IN ('easy', 'medium', 'hard')),
  start_id TEXT NOT NULL REFERENCES neurons(id),
  target_id TEXT NOT NULL REFERENCES neurons(id),
  optimal_strength INTEGER NOT NULL CHECK (optimal_strength > 0),
  optimal_hops INTEGER NOT NULL CHECK (optimal_hops > 0),
  max_hops INTEGER NOT NULL CHECK (max_hops > 0)
);

CREATE TABLE puzzle_nodes (
  slot INTEGER NOT NULL REFERENCES puzzle_pool(slot) ON DELETE CASCADE,
  neuron_id TEXT NOT NULL REFERENCES neurons(id),
  x REAL NOT NULL,
  y REAL NOT NULL,
  PRIMARY KEY (slot, neuron_id)
) WITHOUT ROWID;

CREATE TABLE puzzle_edges (
  slot INTEGER NOT NULL REFERENCES puzzle_pool(slot) ON DELETE CASCADE,
  pre_id TEXT NOT NULL,
  post_id TEXT NOT NULL,
  synapses INTEGER NOT NULL CHECK (synapses > 0),
  PRIMARY KEY (slot, pre_id, post_id)
) WITHOUT ROWID;

CREATE TABLE players (
  id TEXT PRIMARY KEY,
  github_id TEXT UNIQUE,
  github_login TEXT,
  github_avatar_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX idx_sessions_player ON sessions(player_id);
CREATE INDEX idx_sessions_expires ON sessions(expires_at);

CREATE TABLE attempts (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  slot INTEGER NOT NULL REFERENCES puzzle_pool(slot),
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  path_json TEXT NOT NULL,
  strength INTEGER NOT NULL CHECK (strength > 0),
  hops INTEGER NOT NULL CHECK (hops > 0),
  created_at TEXT NOT NULL,
  UNIQUE (day, player_id)
);

CREATE INDEX idx_attempts_leaderboard
  ON attempts(day, strength DESC, hops ASC, created_at ASC);

CREATE INDEX idx_attempts_player ON attempts(player_id, day);

CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL
);
