import { createReminderSafetyHold, REMINDER_SAFETY_HOLD_ID } from '../db/safety-holds.ts';
import { isReminderQueueMessage } from '../domain/queue-messages.ts';
import { sendQueuedReminder } from '../jobs/send-reminder.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import type { Env, ReminderQueueMessage } from '../types.ts';

export const REMINDER_QUEUE_NAME = 'appointment-reminders-whatsapp-reminders';
export const REMINDER_DLQ_NAME = 'appointment-reminders-whatsapp-reminders-dlq';

const DLQ_SAFETY_HOLD_REASON =
  'A Queue delivery failed and was quarantined. Review D1 and the provider before any resend.';
const INVALID_QUEUE_PAYLOAD_HOLD_REASON =
  'An invalid Queue payload was rejected. Review Queue integrity before resuming sends.';

export interface ReminderQueueDependencies {
  quarantine?: typeof quarantineReminderQueueFailure;
  send?: typeof sendQueuedReminder;
}

export async function quarantineReminderQueueFailure(
  db: D1Database,
  message: Pick<ReminderQueueMessage, 'reminder_id'>,
  queueMessageId: string,
  now = new Date(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO reminder_incidents (id, reminder_id, kind, created_at)
         VALUES (?, ?, 'queue_quarantine', ?)`,
      )
      .bind(`queue_quarantine:${queueMessageId}`, message.reminder_id, now.toISOString()),
    db
      .prepare(
        `UPDATE reminder_messages
       SET status = 'failed', failure_code = 'queue_delivery_failed',
        failure_message = 'Queue delivery failed before the reminder was claimed.',
        updated_at = MAX(updated_at, ?)
       WHERE id = ? AND status = 'queued'`,
      )
      .bind(now.toISOString(), message.reminder_id),
    db
      .prepare(
        `INSERT OR IGNORE INTO reminder_safety_holds (id, reason, created_at)
         VALUES (?, ?, ?)`,
      )
      .bind(REMINDER_SAFETY_HOLD_ID, DLQ_SAFETY_HOLD_REASON, now.toISOString()),
  ]);
  logOperationalEvent('error', 'reminder.queue.quarantined', {
    queue: REMINDER_DLQ_NAME,
    reminder_id: message.reminder_id,
    result: 'safety_hold_created',
  });
}

export async function handleReminderQueueBatch(
  batch: Pick<MessageBatch<ReminderQueueMessage>, 'messages' | 'queue'>,
  env: Env,
  dependencies: ReminderQueueDependencies = {},
): Promise<void> {
  if (batch.queue === REMINDER_DLQ_NAME) {
    const quarantine = dependencies.quarantine ?? quarantineReminderQueueFailure;
    for (const message of batch.messages) {
      if (!isReminderQueueMessage(message.body)) {
        await createReminderSafetyHold(env.REMINDERS_DB, INVALID_QUEUE_PAYLOAD_HOLD_REASON, new Date());
        logOperationalEvent('error', 'reminder.queue.invalid_payload', {
          queue: batch.queue,
          result: 'safety_hold_created',
        });
        continue;
      }
      await quarantine(env.REMINDERS_DB, message.body, message.id);
    }
    return;
  }

  if (batch.queue === REMINDER_QUEUE_NAME) {
    const send = dependencies.send ?? sendQueuedReminder;
    for (const message of batch.messages) {
      if (!isReminderQueueMessage(message.body)) {
        await createReminderSafetyHold(env.REMINDERS_DB, INVALID_QUEUE_PAYLOAD_HOLD_REASON, new Date());
        logOperationalEvent('error', 'reminder.queue.invalid_payload', {
          queue: batch.queue,
          result: 'safety_hold_created',
        });
        throw new Error('Invalid reminder Queue payload.');
      }
      await send(env, message.body);
    }
    return;
  }

  logOperationalEvent('error', 'reminder.queue.unsupported', {
    queue: batch.queue,
    result: 'unsupported_queue',
  });
  throw new Error('Unsupported reminder queue.');
}
