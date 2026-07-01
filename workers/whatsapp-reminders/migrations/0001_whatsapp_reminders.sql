CREATE TABLE IF NOT EXISTS reminder_runs (
  id TEXT PRIMARY KEY,
  target_date TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'held')),
  scanned_events INTEGER NOT NULL DEFAULT 0,
  queued_messages INTEGER NOT NULL DEFAULT 0,
  skipped_messages INTEGER NOT NULL DEFAULT 0,
  failure_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_reminder_runs_target_date
  ON reminder_runs (target_date, started_at);

CREATE TABLE IF NOT EXISTS reminder_messages (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  calendar_event_id TEXT NOT NULL,
  calendar_event_etag TEXT NOT NULL DEFAULT '',
  event_start_at TEXT NOT NULL,
  event_date TEXT NOT NULL,
  recipient_phone_hash TEXT NOT NULL,
  template_name TEXT NOT NULL,
  template_language TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'skipped')),
  meta_message_id TEXT,
  failure_code TEXT,
  failure_message TEXT,
  queued_at TEXT NOT NULL,
  sent_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (run_id) REFERENCES reminder_runs (id),
  UNIQUE (calendar_event_id, event_start_at, template_name, recipient_phone_hash)
);

CREATE INDEX IF NOT EXISTS idx_reminder_messages_status_queued_at
  ON reminder_messages (status, queued_at);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_messages_meta_message_id
  ON reminder_messages (meta_message_id)
  WHERE meta_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS reminder_opt_outs (
  phone_hash TEXT PRIMARY KEY,
  source_meta_message_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminder_replies (
  id TEXT PRIMARY KEY,
  meta_message_id TEXT NOT NULL UNIQUE,
  phone_hash TEXT NOT NULL,
  received_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('confirmation', 'opt_out', 'other')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_replies_phone_hash_received_at
  ON reminder_replies (phone_hash, received_at);

CREATE TABLE IF NOT EXISTS reminder_safety_holds (
  id TEXT PRIMARY KEY CHECK (id = 'meta_sending_hold'),
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
