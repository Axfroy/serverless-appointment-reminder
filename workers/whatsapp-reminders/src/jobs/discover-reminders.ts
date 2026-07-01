import { getGoogleAccessToken, listCalendarEvents } from '../calendar/google-calendar.ts';
import { getReminderOnlyPhone, isReminderAutomationEnabled, readReminderConfig } from '../config.ts';
import { assertPhoneHashPepperIdentity, hashPhone } from '../db/phone-hash-identity.ts';
import { hasOptOut } from '../db/opt-outs.ts';
import { deleteQueuedReminder, insertQueuedReminder } from '../db/reminder-messages.ts';
import { createReminderRun, finishReminderRun } from '../db/reminder-runs.ts';
import { hasReminderSafetyHold } from '../db/safety-holds.ts';
import { formatSessionDateLabel, formatSessionTimeLabel, getArgentinaDateWindow } from '../domain/argentina-time.ts';
import { extractReminderFields } from '../domain/calendar-fields.ts';
import { hashReminderQueueMessage } from '../domain/queue-messages.ts';
import { getQueueDelaySeconds } from '../domain/reminders.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import type { Env, GoogleCalendarEvent, ReminderConfig, ReminderFields, ReminderQueueMessage } from '../types.ts';

export interface ReminderDiscoveryDependencies {
  getAccessToken?: typeof getGoogleAccessToken;
  listEvents?: typeof listCalendarEvents;
}

function toQueueMessage(input: {
  config: ReminderConfig;
  event: GoogleCalendarEvent;
  eventStartAt: string;
  fields: ReminderFields;
  reminderId: string;
}): ReminderQueueMessage {
  return {
    calendar_event_id: input.event.id ?? '',
    date_label: formatSessionDateLabel(input.eventStartAt),
    event_start_at: input.eventStartAt,
    recipient_name: input.fields.name,
    recipient_phone: input.fields.phone,
    reminder_id: input.reminderId,
    template_language: input.config.whatsappTemplateLanguage,
    template_name: input.config.whatsappTemplateName,
    time_label: formatSessionTimeLabel(input.eventStartAt),
  };
}

export async function scheduleReminderDiscovery(
  env: Env,
  scheduledAt = new Date(),
  dependencies: ReminderDiscoveryDependencies = {},
) {
  if (!isReminderAutomationEnabled(env)) {
    logOperationalEvent('info', 'reminder.discovery.skipped', {
      automation_enabled: false,
      result: 'automation_disabled',
      scheduled_at: scheduledAt.toISOString(),
    });
    return;
  }

  const config = readReminderConfig(env);
  await assertPhoneHashPepperIdentity(env.REMINDERS_DB, config.phoneHashPepper, { now: scheduledAt });
  const onlyPhone = getReminderOnlyPhone(env);
  const window = getArgentinaDateWindow(scheduledAt);
  const runId = crypto.randomUUID();
  let queuedMessages = 0;
  let scannedEvents = 0;
  let skippedMessages = 0;

  await createReminderRun(env.REMINDERS_DB, runId, window.targetDate, scheduledAt);
  logOperationalEvent('info', 'reminder.discovery.started', {
    automation_enabled: true,
    run_id: runId,
    scheduled_at: scheduledAt.toISOString(),
    target_date: window.targetDate,
  });

  try {
    if (await hasReminderSafetyHold(env.REMINDERS_DB)) {
      await finishReminderRun(env.REMINDERS_DB, {
        completedAt: new Date(),
        failureMessage: 'Safety hold active. Remove reminder_safety_holds row after manual review.',
        queuedMessages,
        runId,
        scannedEvents,
        skippedMessages,
        status: 'held',
      });
      logOperationalEvent('warn', 'reminder.discovery.completed', {
        queued_messages: queuedMessages,
        result: 'safety_hold',
        run_id: runId,
        scanned_events: scannedEvents,
        skipped_messages: skippedMessages,
        status: 'held',
        target_date: window.targetDate,
      });
      return;
    }

    const accessToken = await (dependencies.getAccessToken ?? getGoogleAccessToken)(config);
    const events = await (dependencies.listEvents ?? listCalendarEvents)(config, accessToken, window);

    for (const event of events) {
      scannedEvents += 1;

      if (queuedMessages >= config.maxMessagesPerRun) {
        skippedMessages += 1;
        continue;
      }

      if (event.status === 'cancelled' || !event.id || !event.start?.dateTime) {
        skippedMessages += 1;
        continue;
      }

      const fields = extractReminderFields(event.description);
      if (!fields) {
        skippedMessages += 1;
        continue;
      }

      if (onlyPhone && fields.phone !== onlyPhone) {
        skippedMessages += 1;
        continue;
      }

      const phoneHash = await hashPhone(fields.phone, config.phoneHashPepper);
      if (await hasOptOut(env.REMINDERS_DB, phoneHash)) {
        skippedMessages += 1;
        continue;
      }

      const reminderId = crypto.randomUUID();
      const eventStartAt = new Date(event.start.dateTime).toISOString();
      const queueMessage = toQueueMessage({ config, event, eventStartAt, fields, reminderId });
      const inserted = await insertQueuedReminder(env.REMINDERS_DB, {
        calendarEventEtag: event.etag ?? '',
        calendarEventId: event.id,
        eventDate: window.targetDate,
        eventStartAt,
        phoneHash,
        queuePayloadHash: await hashReminderQueueMessage(queueMessage, config.phoneHashPepper),
        queuedAt: new Date(),
        reminderId,
        runId,
        templateLanguage: config.whatsappTemplateLanguage,
        templateName: config.whatsappTemplateName,
      });

      if (!inserted) {
        skippedMessages += 1;
        continue;
      }

      try {
        await env.REMINDER_QUEUE.send(queueMessage, {
          delaySeconds: getQueueDelaySeconds(queuedMessages, config.sendDelayMs, config.sendJitterMs),
        });
      } catch (error) {
        await deleteQueuedReminder(env.REMINDERS_DB, reminderId);
        throw error;
      }

      queuedMessages += 1;
    }

    await finishReminderRun(env.REMINDERS_DB, {
      completedAt: new Date(),
      queuedMessages,
      runId,
      scannedEvents,
      skippedMessages,
      status: 'completed',
    });
    logOperationalEvent('info', 'reminder.discovery.completed', {
      queued_messages: queuedMessages,
      result: 'completed',
      run_id: runId,
      scanned_events: scannedEvents,
      skipped_messages: skippedMessages,
      status: 'completed',
      target_date: window.targetDate,
    });
  } catch (error) {
    await finishReminderRun(env.REMINDERS_DB, {
      completedAt: new Date(),
      failureMessage: 'Reminder discovery failed. Review Worker configuration and provider availability.',
      queuedMessages,
      runId,
      scannedEvents,
      skippedMessages,
      status: 'failed',
    });
    logOperationalEvent('error', 'reminder.discovery.failed', {
      queued_messages: queuedMessages,
      result: 'failed',
      run_id: runId,
      scanned_events: scannedEvents,
      skipped_messages: skippedMessages,
      status: 'failed',
      target_date: window.targetDate,
    });
    throw error;
  }
}
