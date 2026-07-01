import type { ReminderMessageStatus } from '../types.ts';

export const REMINDER_RETENTION_DAYS = 180;
export const REMINDER_SENDING_STALE_AFTER_MINUTES = 30;

const MILLISECONDS_PER_MINUTE = 60_000;
const MILLISECONDS_PER_DAY = 86_400_000;

export const REMINDER_STATUS_PREDECESSORS: Record<ReminderMessageStatus, readonly ReminderMessageStatus[]> = {
  queued: [],
  sending: ['queued'],
  sent: ['queued', 'sending'],
  delivered: ['queued', 'sending', 'sent'],
  read: ['queued', 'sending', 'sent', 'delivered'],
  failed: ['queued', 'sending', 'sent'],
  skipped: ['queued'],
};

export function canTransitionReminderStatus(
  currentStatus: ReminderMessageStatus,
  nextStatus: ReminderMessageStatus,
): boolean {
  return currentStatus === nextStatus || REMINDER_STATUS_PREDECESSORS[nextStatus].includes(currentStatus);
}

export function getQueueDelaySeconds(index: number, sendDelayMs: number, jitterMs: number): number {
  const jitter = jitterMs > 0 ? Math.floor(Math.random() * (jitterMs + 1)) : 0;
  return Math.ceil((index * sendDelayMs + jitter) / 1000);
}

export function getProviderDeliveryStatus(status: string | undefined): ReminderMessageStatus | null {
  if (status === 'sent' || status === 'delivered' || status === 'read' || status === 'failed') return status;
  return null;
}

export function getReminderRetentionCutoff(now: Date, retentionDays = REMINDER_RETENTION_DAYS): string {
  return new Date(now.getTime() - retentionDays * MILLISECONDS_PER_DAY).toISOString();
}

export function getReminderSendingStaleCutoff(
  now: Date,
  staleAfterMinutes = REMINDER_SENDING_STALE_AFTER_MINUTES,
): string {
  return new Date(now.getTime() - staleAfterMinutes * MILLISECONDS_PER_MINUTE).toISOString();
}

export function isStaleSendingReminder(
  status: string,
  updatedAt: string,
  now: Date,
  staleAfterMinutes = REMINDER_SENDING_STALE_AFTER_MINUTES,
): boolean {
  if (status !== 'sending') return false;

  const updatedAtTimestamp = Date.parse(updatedAt);
  return (
    Number.isFinite(updatedAtTimestamp) &&
    updatedAtTimestamp <= now.getTime() - staleAfterMinutes * MILLISECONDS_PER_MINUTE
  );
}
