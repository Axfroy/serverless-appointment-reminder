CREATE UNIQUE INDEX IF NOT EXISTS idx_reminder_messages_occurrence
  ON reminder_messages (calendar_event_id, event_start_at);
