import { isReminderRetentionEnabled } from '../config.ts';
import { scheduleReminderDiscovery } from '../jobs/discover-reminders.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import type { Env } from '../types.ts';
import { purgeExpiredReminderData, runReminderMaintenance } from './maintenance.ts';

export const REMINDER_DISCOVERY_CRON = '0 13 * * *';
export const REMINDER_MAINTENANCE_CRON = '*/15 * * * *';
export const REMINDER_RETENTION_CRON = '30 12 * * *';

export interface ReminderScheduleDependencies {
  discover?: typeof scheduleReminderDiscovery;
  maintain?: typeof runReminderMaintenance;
  purge?: typeof purgeExpiredReminderData;
}

export async function runScheduledReminderJob(
  env: Env,
  cron: string,
  scheduledAt: Date,
  dependencies: ReminderScheduleDependencies = {},
): Promise<void> {
  if (cron === REMINDER_MAINTENANCE_CRON) {
    const result = await (dependencies.maintain ?? runReminderMaintenance)(env.REMINDERS_DB, { now: scheduledAt });
    if (result.staleSendingCount > 0) {
      logOperationalEvent('warn', 'reminder.maintenance.stale_sending_detected', {
        cron,
        scheduled_at: scheduledAt.toISOString(),
        stale_sending_count: result.staleSendingCount,
      });
    }
    return;
  }

  if (cron === REMINDER_RETENTION_CRON) {
    if (!isReminderRetentionEnabled(env)) return;

    const result = await (dependencies.purge ?? purgeExpiredReminderData)(env.REMINDERS_DB, scheduledAt);
    const deletedTotal = Object.values(result).reduce((total, value) => total + value, 0);
    if (deletedTotal > 0) {
      logOperationalEvent('info', 'reminder.retention.completed', {
        cron,
        deleted_incidents: result.deletedIncidents,
        deleted_messages: result.deletedMessages,
        deleted_replies: result.deletedReplies,
        deleted_runs: result.deletedRuns,
        scheduled_at: scheduledAt.toISOString(),
      });
    }
    return;
  }

  if (cron === REMINDER_DISCOVERY_CRON) {
    await (dependencies.discover ?? scheduleReminderDiscovery)(env, scheduledAt);
    return;
  }

  logOperationalEvent('warn', 'reminder.schedule.ignored', {
    cron,
    result: 'unknown_cron',
    scheduled_at: scheduledAt.toISOString(),
  });
}
