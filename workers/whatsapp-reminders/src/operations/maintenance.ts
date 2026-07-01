import { REMINDER_SAFETY_HOLD_ID } from '../db/safety-holds.ts';
import {
  getReminderRetentionCutoff,
  getReminderSendingStaleCutoff,
  REMINDER_RETENTION_DAYS,
  REMINDER_SENDING_STALE_AFTER_MINUTES,
} from '../domain/reminders.ts';

const STALE_SENDING_HOLD_REASON =
  'A reminder remained in sending without provider confirmation. Review D1, the provider and the DLQ before any resend.';
const TERMINAL_RETENTION_STATUSES = ['sent', 'delivered', 'read', 'failed', 'skipped'] as const;

export interface ReminderMaintenanceResult {
  staleSendingCount: number;
}

export interface ReminderRetentionResult {
  deletedIncidents: number;
  deletedMessages: number;
  deletedReplies: number;
  deletedRuns: number;
}

function getChanges(result: D1Result): number {
  return Number(result.meta?.changes ?? 0);
}

export async function detectStaleSendingReminders(
  db: D1Database,
  now = new Date(),
  staleAfterMinutes = REMINDER_SENDING_STALE_AFTER_MINUTES,
): Promise<number> {
  const cutoff = getReminderSendingStaleCutoff(now, staleAfterMinutes);
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO reminder_incidents (id, reminder_id, kind, created_at)
         SELECT 'stale_sending:' || id, id, 'stale_sending', ?
         FROM reminder_messages
         WHERE status = 'sending' AND updated_at <= ?`,
      )
      .bind(now.toISOString(), cutoff),
    db
      .prepare(
        `INSERT OR IGNORE INTO reminder_safety_holds (id, reason, created_at)
       SELECT ?, ?, ?
       WHERE EXISTS (
         SELECT 1
         FROM reminder_messages
         WHERE status = 'sending' AND updated_at <= ?
       )`,
      )
      .bind(REMINDER_SAFETY_HOLD_ID, STALE_SENDING_HOLD_REASON, now.toISOString(), cutoff),
  ]);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM reminder_messages
       WHERE status = 'sending' AND updated_at <= ?`,
    )
    .bind(cutoff)
    .first<{ total: number }>();
  const total = Number(row?.total ?? 0);

  return total;
}

export async function purgeExpiredReminderData(
  db: D1Database,
  now = new Date(),
  retentionDays = REMINDER_RETENTION_DAYS,
): Promise<ReminderRetentionResult> {
  const cutoff = getReminderRetentionCutoff(now, retentionDays);

  const [incidents, replies, messages, runs] = await db.batch([
    db.prepare('DELETE FROM reminder_incidents WHERE created_at < ?').bind(cutoff),
    db
      .prepare(
        `DELETE FROM reminder_replies
       WHERE received_at < ?
        AND (
          reminder_id IS NULL
          OR NOT EXISTS (
            SELECT 1
            FROM reminder_messages
            WHERE reminder_messages.id = reminder_replies.reminder_id
              AND (
                reminder_messages.updated_at >= ?
                OR reminder_messages.status IN ('queued', 'sending')
              )
          )
        )`,
      )
      .bind(cutoff, cutoff),
    db
      .prepare(
        `DELETE FROM reminder_messages
       WHERE updated_at < ?
        AND event_start_at < ?
        AND status IN (${TERMINAL_RETENTION_STATUSES.map(() => '?').join(', ')})
        AND NOT EXISTS (
          SELECT 1 FROM reminder_replies WHERE reminder_replies.reminder_id = reminder_messages.id
        )`,
      )
      .bind(cutoff, now.toISOString(), ...TERMINAL_RETENTION_STATUSES),
    db
      .prepare(
        `DELETE FROM reminder_runs
       WHERE completed_at < ?
        AND status IN ('completed', 'failed', 'held')
        AND NOT EXISTS (
          SELECT 1 FROM reminder_messages WHERE reminder_messages.run_id = reminder_runs.id
        )`,
      )
      .bind(cutoff),
  ]);

  return {
    deletedIncidents: getChanges(incidents),
    deletedMessages: getChanges(messages),
    deletedReplies: getChanges(replies),
    deletedRuns: getChanges(runs),
  };
}

export async function runReminderMaintenance(
  db: D1Database,
  options: { now?: Date } = {},
): Promise<ReminderMaintenanceResult> {
  const now = options.now ?? new Date();
  const staleSendingCount = await detectStaleSendingReminders(db, now);

  return { staleSendingCount };
}
