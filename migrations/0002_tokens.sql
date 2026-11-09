-- 0002: encrypted provider tokens and single-use OAuth state (Layer 2)
CREATE TABLE provider_tokens (
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  key_version INTEGER NOT NULL,
  scope TEXT,
  access_expires_at INTEGER NOT NULL,
  authorized_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, source)
) WITHOUT ROWID;

CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  code_verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
