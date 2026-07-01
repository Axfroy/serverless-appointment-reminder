import type { RecognizedReply, ReplyKind } from '../domain/replies.ts';

type CanonicalReplyText = RecognizedReply['canonicalText'];

const CANONICAL_REPLY_TEXT_BY_KIND: Record<ReplyKind, CanonicalReplyText> = {
  absence: 'NO_PUEDO_ASISTIR',
  confirmation: 'CONFIRMO',
  opt_out: 'BAJA',
};

function assertCanonicalReply(kind: ReplyKind, replyText: CanonicalReplyText): void {
  if (CANONICAL_REPLY_TEXT_BY_KIND[kind] !== replyText) {
    throw new Error('Refusing to persist a non-canonical operational reply.');
  }
}

export async function findCorrelatedReminderId(
  db: D1Database,
  referencedMessageId: string,
  phoneHash: string,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id
       FROM reminder_messages
       WHERE meta_message_id = ? AND recipient_phone_hash = ?
       LIMIT 1`,
    )
    .bind(referencedMessageId, phoneHash)
    .first<{ id: string }>();

  return row?.id ?? null;
}

export async function recordReply(
  db: D1Database,
  input: {
    kind: ReplyKind;
    metaMessageId: string;
    phoneHash: string;
    receivedAt: Date;
    referencedMessageId?: string;
    reminderId?: string;
    replyText: CanonicalReplyText;
  },
): Promise<void> {
  assertCanonicalReply(input.kind, input.replyText);

  await db
    .prepare(
      `INSERT INTO reminder_replies (
        id, meta_message_id, phone_hash, received_at, kind, reply_text, referenced_message_id, reminder_id, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(meta_message_id) DO UPDATE SET
         referenced_message_id = COALESCE(reminder_replies.referenced_message_id, excluded.referenced_message_id),
         reminder_id = excluded.reminder_id
       WHERE reminder_replies.reminder_id IS NULL
         AND excluded.reminder_id IS NOT NULL
         AND reminder_replies.phone_hash = excluded.phone_hash
         AND reminder_replies.kind = excluded.kind
         AND reminder_replies.reply_text = excluded.reply_text
         AND (
           reminder_replies.referenced_message_id IS NULL
           OR reminder_replies.referenced_message_id = excluded.referenced_message_id
         )`,
    )
    .bind(
      crypto.randomUUID(),
      input.metaMessageId,
      input.phoneHash,
      input.receivedAt.toISOString(),
      input.kind,
      input.replyText,
      input.referencedMessageId ?? null,
      input.reminderId ?? null,
      new Date().toISOString(),
    )
    .run();
}
