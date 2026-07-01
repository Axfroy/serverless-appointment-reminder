ALTER TABLE reminder_messages
  ADD COLUMN queue_payload_hash TEXT
  CHECK (queue_payload_hash IS NULL OR length(queue_payload_hash) = 43);

UPDATE reminder_messages
SET status = 'skipped',
  failure_code = 'queue_payload_unverifiable',
  failure_message = 'Queued before payload integrity protection. Message was not sent.',
  updated_at = MAX(updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
WHERE status = 'queued';

CREATE TRIGGER IF NOT EXISTS reminder_messages_queue_payload_hash_insert
BEFORE INSERT ON reminder_messages
WHEN NEW.status = 'queued' AND NEW.queue_payload_hash IS NULL
BEGIN
  SELECT RAISE(ABORT, 'queued reminder requires queue payload hash');
END;

CREATE TRIGGER IF NOT EXISTS reminder_messages_queue_payload_hash_update
BEFORE UPDATE OF queue_payload_hash ON reminder_messages
WHEN OLD.queue_payload_hash IS NOT NEW.queue_payload_hash
BEGIN
  SELECT RAISE(ABORT, 'queue payload hash is immutable');
END;
