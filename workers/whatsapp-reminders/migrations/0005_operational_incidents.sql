CREATE TABLE IF NOT EXISTS reminder_incidents (
  id TEXT PRIMARY KEY,
  reminder_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('stale_sending', 'queue_quarantine')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_incidents_reminder_id_created_at
  ON reminder_incidents (reminder_id, created_at);

CREATE INDEX IF NOT EXISTS idx_reminder_incidents_created_at
  ON reminder_incidents (created_at);
