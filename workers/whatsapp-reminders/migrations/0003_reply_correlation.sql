ALTER TABLE reminder_replies ADD COLUMN referenced_message_id TEXT;

ALTER TABLE reminder_replies ADD COLUMN reminder_id TEXT REFERENCES reminder_messages(id);

CREATE INDEX IF NOT EXISTS idx_reminder_replies_referenced_message_id
  ON reminder_replies (referenced_message_id)
  WHERE referenced_message_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reminder_replies_reminder_id_received_at
  ON reminder_replies (reminder_id, received_at)
  WHERE reminder_id IS NOT NULL;
