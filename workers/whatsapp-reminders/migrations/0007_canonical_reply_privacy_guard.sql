UPDATE reminder_replies
SET reply_text = CASE kind
  WHEN 'confirmation' THEN 'CONFIRMO'
  WHEN 'absence' THEN 'NO_PUEDO_ASISTIR'
  WHEN 'opt_out' THEN 'BAJA'
END
WHERE kind IN ('confirmation', 'absence', 'opt_out');

DELETE FROM reminder_replies
WHERE kind = 'other';

CREATE TRIGGER IF NOT EXISTS reminder_replies_canonical_insert
BEFORE INSERT ON reminder_replies
WHEN NOT (
  (NEW.kind = 'confirmation' AND NEW.reply_text = 'CONFIRMO')
  OR (NEW.kind = 'absence' AND NEW.reply_text = 'NO_PUEDO_ASISTIR')
  OR (NEW.kind = 'opt_out' AND NEW.reply_text = 'BAJA')
)
BEGIN
  SELECT RAISE(ABORT, 'non-canonical reminder reply');
END;

CREATE TRIGGER IF NOT EXISTS reminder_replies_canonical_update
BEFORE UPDATE OF kind, reply_text ON reminder_replies
WHEN NOT (
  (NEW.kind = 'confirmation' AND NEW.reply_text = 'CONFIRMO')
  OR (NEW.kind = 'absence' AND NEW.reply_text = 'NO_PUEDO_ASISTIR')
  OR (NEW.kind = 'opt_out' AND NEW.reply_text = 'BAJA')
)
BEGIN
  SELECT RAISE(ABORT, 'non-canonical reminder reply');
END;
