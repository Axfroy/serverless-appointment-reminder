import { REMINDER_STATUS_PREDECESSORS } from '../domain/reminders.ts';
import type { ReminderMessageStatus, WhatsAppProvider } from '../types.ts';
import { REMINDER_SAFETY_HOLD_ID } from './safety-holds.ts';

export interface ReminderMessageRow {
  calendar_event_id: string;
  event_start_at: string;
  id: string;
  meta_message_id: string | null;
  queue_payload_hash: string | null;
  recipient_phone_hash: string;
  status: ReminderMessageStatus;
  template_language: string;
  template_name: string;
}

export type ReminderClaimResult = 'sending' | 'skipped' | 'not_claimed';

export async function insertQueuedReminder(
  db: D1Database,
  input: {
    calendarEventEtag: string;
    calendarEventId: string;
    eventDate: string;
    eventStartAt: string;
    phoneHash: string;
    queuePayloadHash: string;
    reminderId: string;
    runId: string;
    templateLanguage: string;
    templateName: string;
    queuedAt: Date;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT OR IGNORE INTO reminder_messages (
        id, run_id, calendar_event_id, calendar_event_etag, event_start_at, event_date,
        recipient_phone_hash, queue_payload_hash, template_name, template_language, status, queued_at, updated_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
    )
    .bind(
      input.reminderId,
      input.runId,
      input.calendarEventId,
      input.calendarEventEtag,
      input.eventStartAt,
      input.eventDate,
      input.phoneHash,
      input.queuePayloadHash,
      input.templateName,
      input.templateLanguage,
      input.queuedAt.toISOString(),
      input.queuedAt.toISOString(),
    )
    .run();

  return (result.meta.changes ?? 0) > 0;
}

export async function getReminderMessage(db: D1Database, reminderId: string): Promise<ReminderMessageRow | null> {
  return await db
    .prepare(
      `SELECT id, calendar_event_id, event_start_at, recipient_phone_hash, queue_payload_hash, status, meta_message_id,
        template_name, template_language
       FROM reminder_messages
       WHERE id = ?`,
    )
    .bind(reminderId)
    .first<ReminderMessageRow>();
}

export function hasPersistedProviderConfirmation(
  row: ReminderMessageRow | null,
  providerMessageId: string,
  provider: WhatsAppProvider,
): boolean {
  if (!row || row.meta_message_id !== providerMessageId) return false;
  if (provider === 'meta') {
    return row.status === 'sent' || row.status === 'delivered' || row.status === 'read' || row.status === 'failed';
  }

  return (
    row.status === 'sending' ||
    row.status === 'sent' ||
    row.status === 'delivered' ||
    row.status === 'read' ||
    row.status === 'failed'
  );
}

export async function holdQueuePayloadMismatch(db: D1Database, reminderId: string, now: Date): Promise<void> {
  const timestamp = now.toISOString();
  const failureMessage = 'Queue payload did not match the persisted reminder. Message was not sent.';
  const holdReason =
    'Queue payload did not match the persisted reminder. Review D1 and Queue integrity before resuming sends.';

  await db.batch([
    db
      .prepare(
        `UPDATE reminder_messages
         SET status = 'skipped', failure_code = 'queue_payload_mismatch', failure_message = ?, updated_at = MAX(updated_at, ?)
         WHERE id = ? AND status = 'queued'`,
      )
      .bind(failureMessage, timestamp, reminderId),
    db
      .prepare(
        `INSERT OR IGNORE INTO reminder_safety_holds (id, reason, created_at)
         VALUES (?, ?, ?)`,
      )
      .bind(REMINDER_SAFETY_HOLD_ID, holdReason, timestamp),
  ]);
}

export async function hasReminderMessageByProviderId(db: D1Database, providerMessageId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT id FROM reminder_messages WHERE meta_message_id = ?')
    .bind(providerMessageId)
    .first<{ id: string }>();
  return Boolean(row);
}

export async function claimQueuedReminder(
  db: D1Database,
  reminderId: string,
  recipientPhoneHash: string,
  updatedAt: Date,
): Promise<ReminderClaimResult> {
  const timestamp = updatedAt.toISOString();
  const result = await db
    .prepare(
      `UPDATE reminder_messages
       SET status = CASE
         WHEN EXISTS (SELECT 1 FROM reminder_safety_holds WHERE id = ?) THEN 'skipped'
         WHEN EXISTS (
           SELECT 1 FROM reminder_opt_outs
           WHERE phone_hash = reminder_messages.recipient_phone_hash
         ) THEN 'skipped'
         ELSE 'sending'
       END,
       failure_code = CASE
         WHEN EXISTS (SELECT 1 FROM reminder_safety_holds WHERE id = ?) THEN 'safety_hold'
         WHEN EXISTS (
           SELECT 1 FROM reminder_opt_outs
           WHERE phone_hash = reminder_messages.recipient_phone_hash
         ) THEN 'opt_out'
         ELSE NULL
       END,
       failure_message = CASE
         WHEN EXISTS (SELECT 1 FROM reminder_safety_holds WHERE id = ?)
           THEN 'Safety hold active. Message was not sent.'
         WHEN EXISTS (
           SELECT 1 FROM reminder_opt_outs
           WHERE phone_hash = reminder_messages.recipient_phone_hash
         ) THEN 'Recipient opted out before queued message was sent.'
         ELSE NULL
       END,
       updated_at = MAX(updated_at, ?)
       WHERE id = ? AND recipient_phone_hash = ? AND status = 'queued'
       RETURNING status`,
    )
    .bind(
      REMINDER_SAFETY_HOLD_ID,
      REMINDER_SAFETY_HOLD_ID,
      REMINDER_SAFETY_HOLD_ID,
      timestamp,
      reminderId,
      recipientPhoneHash,
    )
    .first<{ status: ReminderMessageStatus }>();

  return result?.status === 'sending' || result?.status === 'skipped' ? result.status : 'not_claimed';
}

export async function updateReminderStatus(
  db: D1Database,
  input: {
    failureCode?: string;
    failureMessage?: string;
    metaMessageId?: string;
    reminderId: string;
    sentAt?: Date;
    status: ReminderMessageStatus;
    updatedAt: Date;
  },
): Promise<boolean> {
  const predecessors = REMINDER_STATUS_PREDECESSORS[input.status];
  const predecessorPlaceholders = predecessors.map(() => '?').join(', ');
  const transitionClause = predecessors.length > 0 ? `status IN (${predecessorPlaceholders}) OR ` : '';
  const updatedAt = input.updatedAt.toISOString();

  const result = await db
    .prepare(
      `UPDATE reminder_messages
       SET status = ?, meta_message_id = COALESCE(?, meta_message_id), failure_code = ?,
        failure_message = ?, sent_at = COALESCE(?, sent_at), updated_at = MAX(updated_at, ?)
       WHERE id = ?
        AND (? IS NULL OR meta_message_id IS NULL OR meta_message_id = ?)
        AND (${transitionClause}(status = ? AND updated_at <= ?))`,
    )
    .bind(
      input.status,
      input.metaMessageId ?? null,
      input.failureCode ?? null,
      input.failureMessage?.slice(0, 500) ?? null,
      input.sentAt?.toISOString() ?? null,
      updatedAt,
      input.reminderId,
      input.metaMessageId ?? null,
      input.metaMessageId ?? null,
      ...predecessors,
      input.status,
      updatedAt,
    )
    .run();

  return (result.meta?.changes ?? 0) > 0;
}

export async function updateReminderStatusByProviderId(
  db: D1Database,
  input: {
    failureCode?: string;
    failureMessage?: string;
    metaMessageId: string;
    status: ReminderMessageStatus;
    updatedAt: Date;
  },
): Promise<boolean> {
  const predecessors = REMINDER_STATUS_PREDECESSORS[input.status];
  const predecessorPlaceholders = predecessors.map(() => '?').join(', ');
  const transitionClause = predecessors.length > 0 ? `status IN (${predecessorPlaceholders}) OR ` : '';
  const updatedAt = input.updatedAt.toISOString();

  const result = await db
    .prepare(
      `UPDATE reminder_messages
       SET status = ?, failure_code = ?, failure_message = ?, updated_at = MAX(updated_at, ?)
       WHERE meta_message_id = ?
        AND (${transitionClause}(status = ? AND updated_at <= ?))`,
    )
    .bind(
      input.status,
      input.failureCode ?? null,
      input.failureMessage?.slice(0, 500) ?? null,
      updatedAt,
      input.metaMessageId,
      ...predecessors,
      input.status,
      updatedAt,
    )
    .run();

  return (result.meta?.changes ?? 0) > 0;
}

export async function promoteYCloudProviderMessageId(
  db: D1Database,
  input: {
    failureCode?: string;
    failureMessage?: string;
    previousProviderMessageId: string;
    providerMessageId: string;
    reminderId: string;
    status: ReminderMessageStatus;
    updatedAt: Date;
  },
): Promise<boolean> {
  const predecessors = REMINDER_STATUS_PREDECESSORS[input.status];
  const predecessorPlaceholders = predecessors.map(() => '?').join(', ');
  const transitionClause = predecessors.length > 0 ? `status IN (${predecessorPlaceholders}) OR ` : '';
  const updatedAt = input.updatedAt.toISOString();

  const result = await db
    .prepare(
      `UPDATE reminder_messages
       SET status = ?, meta_message_id = ?, failure_code = ?, failure_message = ?, updated_at = MAX(updated_at, ?)
       WHERE id = ? AND meta_message_id = ?
        AND (${transitionClause}(status = ? AND updated_at <= ?))`,
    )
    .bind(
      input.status,
      input.providerMessageId,
      input.failureCode ?? null,
      input.failureMessage?.slice(0, 500) ?? null,
      updatedAt,
      input.reminderId,
      input.previousProviderMessageId,
      ...predecessors,
      input.status,
      updatedAt,
    )
    .run();

  return (result.meta?.changes ?? 0) > 0;
}

export async function updateReminderStatusFromYCloud(
  db: D1Database,
  input: {
    failureCode?: string;
    failureMessage?: string;
    previousProviderMessageId?: string;
    providerMessageId?: string;
    reminderId?: string;
    status: ReminderMessageStatus;
    updatedAt: Date;
  },
): Promise<boolean> {
  if (input.providerMessageId) {
    const updatedByProviderId = await updateReminderStatusByProviderId(db, {
      failureCode: input.failureCode,
      failureMessage: input.failureMessage,
      metaMessageId: input.providerMessageId,
      status: input.status,
      updatedAt: input.updatedAt,
    });
    if (updatedByProviderId) return true;
    if (await hasReminderMessageByProviderId(db, input.providerMessageId)) return false;
  }

  if (
    input.providerMessageId &&
    input.previousProviderMessageId &&
    input.reminderId &&
    input.providerMessageId !== input.previousProviderMessageId
  ) {
    const promoted = await promoteYCloudProviderMessageId(db, {
      failureCode: input.failureCode,
      failureMessage: input.failureMessage,
      previousProviderMessageId: input.previousProviderMessageId,
      providerMessageId: input.providerMessageId,
      reminderId: input.reminderId,
      status: input.status,
      updatedAt: input.updatedAt,
    });
    if (promoted) return true;
  }

  if (input.reminderId) {
    return await updateReminderStatus(db, {
      failureCode: input.failureCode,
      failureMessage: input.failureMessage,
      metaMessageId: input.providerMessageId,
      reminderId: input.reminderId,
      status: input.status,
      updatedAt: input.updatedAt,
    });
  }

  return false;
}

export async function deleteQueuedReminder(db: D1Database, reminderId: string): Promise<void> {
  await db.prepare('DELETE FROM reminder_messages WHERE id = ? AND status = ?').bind(reminderId, 'queued').run();
}
