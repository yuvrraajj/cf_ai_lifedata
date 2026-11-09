CREATE TABLE ingest_tokens (
  user_id TEXT NOT NULL,
  token_id TEXT NOT NULL,
  source TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  PRIMARY KEY (user_id, token_id)
) WITHOUT ROWID;

CREATE INDEX ingest_tokens_active ON ingest_tokens (token_hash, source) WHERE revoked_at IS NULL;
