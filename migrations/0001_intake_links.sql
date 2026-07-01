CREATE TABLE IF NOT EXISTS intake_links (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'locked', 'submitted', 'revoked')),
  created_at TEXT NOT NULL,
  created_by_email TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  locked_until TEXT,
  submitted_at TEXT,
  revoked_at TEXT,
  revoked_by_email TEXT,
  reference_label TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_intake_links_status_created_at
  ON intake_links (status, created_at);

CREATE INDEX IF NOT EXISTS idx_intake_links_expires_at
  ON intake_links (expires_at);
