CREATE INDEX IF NOT EXISTS idx_reminder_messages_status_updated_at
  ON reminder_messages (status, updated_at);

CREATE INDEX IF NOT EXISTS idx_reminder_messages_event_start_at
  ON reminder_messages (event_start_at);

CREATE INDEX IF NOT EXISTS idx_reminder_replies_received_at
  ON reminder_replies (received_at);

CREATE INDEX IF NOT EXISTS idx_reminder_runs_completed_at
  ON reminder_runs (completed_at);
