-- 0001: canonical events, sync state and ingest ledger (see docs/PLAN.md)
CREATE TABLE events (
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  type TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  end_at INTEGER,
  value REAL,
  unit TEXT,
  payload TEXT NOT NULL,
  schema_ver INTEGER NOT NULL,
  ingested_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source, external_id),
  CHECK (end_at IS NULL OR end_at >= start_at)
) WITHOUT ROWID;

CREATE INDEX events_time ON events (user_id, start_at, source, external_id);

CREATE INDEX events_type_time ON events (user_id, type, start_at);

CREATE TABLE sync_state (
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  cursor TEXT,
  last_success_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  lease_until INTEGER,
  PRIMARY KEY (user_id, source)
) WITHOUT ROWID;

CREATE TABLE ingest_batches (
  user_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  received_count INTEGER NOT NULL,
  changed_count INTEGER NOT NULL,
  r2_key TEXT,
  sha256 TEXT,
  received_at INTEGER NOT NULL,
  processed_at INTEGER,
  error_code TEXT,
  PRIMARY KEY (user_id, batch_id)
) WITHOUT ROWID;
