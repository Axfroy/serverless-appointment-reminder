CREATE TABLE IF NOT EXISTS reminder_replies_next (
  id TEXT PRIMARY KEY,
  meta_message_id TEXT NOT NULL UNIQUE,
  phone_hash TEXT NOT NULL,
  received_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('confirmation', 'absence', 'opt_out', 'other')),
  reply_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

INSERT OR IGNORE INTO reminder_replies_next (
  id,
  meta_message_id,
  phone_hash,
  received_at,
  kind,
  reply_text,
  created_at
)
SELECT
  id,
  meta_message_id,
  phone_hash,
  received_at,
  kind,
  '',
  created_at
FROM reminder_replies;

DROP TABLE reminder_replies;

ALTER TABLE reminder_replies_next RENAME TO reminder_replies;

CREATE INDEX IF NOT EXISTS idx_reminder_replies_phone_hash_received_at
  ON reminder_replies (phone_hash, received_at);
