import { getReminderOnlyPhone, isReminderAutomationEnabled, normalizeRequired, readReminderConfig } from '../config.ts';
import { hasOptOut } from '../db/opt-outs.ts';
import {
  claimQueuedReminder,
  getReminderMessage,
  hasPersistedProviderConfirmation,
  holdQueuePayloadMismatch,
  updateReminderStatus,
} from '../db/reminder-messages.ts';
import type { ReminderMessageRow } from '../db/reminder-messages.ts';
import { assertPhoneHashPepperIdentity, hashPhone } from '../db/phone-hash-identity.ts';
import { createReminderSafetyHold, hasReminderSafetyHold } from '../db/safety-holds.ts';
import { normalizeWhatsAppPhone } from '../domain/phones.ts';
import { hashReminderQueueMessage } from '../domain/queue-messages.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import { getSendFailureClassification, sendWhatsAppTemplate } from '../providers/send.ts';
import type { Env, ReminderQueueMessage } from '../types.ts';

export async function queueMessageMatchesReminder(
  row: ReminderMessageRow,
  message: ReminderQueueMessage,
  phoneHashPepper: string,
): Promise<boolean> {
  return (
    row.calendar_event_id === message.calendar_event_id &&
    row.event_start_at === message.event_start_at &&
    row.template_name === message.template_name &&
    row.template_language === message.template_language &&
    row.recipient_phone_hash === (await hashPhone(message.recipient_phone, phoneHashPepper)) &&
    row.queue_payload_hash === (await hashReminderQueueMessage(message, phoneHashPepper))
  );
}

export async function sendQueuedReminder(env: Env, message: ReminderQueueMessage): Promise<void> {
  const row = await getReminderMessage(env.REMINDERS_DB, message.reminder_id);
  const now = new Date();

  if (!row) {
    await createReminderSafetyHold(
      env.REMINDERS_DB,
      'A Queue payload referenced a missing reminder. Review D1 and Queue integrity before resuming sends.',
      now,
    );
    logOperationalEvent('error', 'reminder.send.blocked', {
      reminder_id: message.reminder_id,
      result: 'missing_reminder',
    });
    return;
  }
  if (row.status !== 'queued') return;

  if (!isReminderAutomationEnabled(env)) {
    await updateReminderStatus(env.REMINDERS_DB, {
      failureCode: 'automation_disabled',
      failureMessage: 'Reminder automation is disabled. Message was not sent.',
      reminderId: message.reminder_id,
      status: 'skipped',
      updatedAt: now,
    });
    logOperationalEvent('info', 'reminder.send.skipped', {
      automation_enabled: false,
      reminder_id: message.reminder_id,
      result: 'automation_disabled',
    });
    return;
  }

  const phoneHashPepper = normalizeRequired(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER');
  await assertPhoneHashPepperIdentity(env.REMINDERS_DB, phoneHashPepper, { now });

  if (!(await queueMessageMatchesReminder(row, message, phoneHashPepper))) {
    await holdQueuePayloadMismatch(env.REMINDERS_DB, message.reminder_id, now);
    logOperationalEvent('error', 'reminder.send.blocked', {
      reminder_id: message.reminder_id,
      result: 'queue_payload_mismatch',
    });
    return;
  }

  const onlyPhone = getReminderOnlyPhone(env);
  if (onlyPhone && normalizeWhatsAppPhone(message.recipient_phone) !== onlyPhone) {
    await updateReminderStatus(env.REMINDERS_DB, {
      failureCode: 'phone_not_allowed',
      failureMessage: 'Recipient is not allowed during controlled deployment.',
      reminderId: message.reminder_id,
      status: 'skipped',
      updatedAt: now,
    });
    logOperationalEvent('warn', 'reminder.send.skipped', {
      reminder_id: message.reminder_id,
      result: 'phone_not_allowed',
    });
    return;
  }

  const config = readReminderConfig(env);

  if (await hasReminderSafetyHold(env.REMINDERS_DB)) {
    await updateReminderStatus(env.REMINDERS_DB, {
      failureCode: 'safety_hold',
      failureMessage: 'Safety hold active. Message was not sent.',
      reminderId: message.reminder_id,
      status: 'skipped',
      updatedAt: now,
    });
    logOperationalEvent('warn', 'reminder.send.skipped', {
      reminder_id: message.reminder_id,
      result: 'safety_hold',
    });
    return;
  }

  if (await hasOptOut(env.REMINDERS_DB, row.recipient_phone_hash)) {
    await updateReminderStatus(env.REMINDERS_DB, {
      failureCode: 'opt_out',
      failureMessage: 'Recipient opted out before queued message was sent.',
      reminderId: message.reminder_id,
      status: 'skipped',
      updatedAt: now,
    });
    logOperationalEvent('info', 'reminder.send.skipped', {
      reminder_id: message.reminder_id,
      result: 'opt_out',
    });
    return;
  }

  const claim = await claimQueuedReminder(env.REMINDERS_DB, message.reminder_id, row.recipient_phone_hash, now);
  if (claim !== 'sending') return;

  let providerMessageId: string;
  logOperationalEvent('info', 'reminder.send.started', {
    provider: config.whatsappProvider,
    reminder_id: message.reminder_id,
  });
  try {
    providerMessageId = await sendWhatsAppTemplate(config, message);
  } catch (error) {
    const classification = getSendFailureClassification(error);
    await updateReminderStatus(env.REMINDERS_DB, {
      failureCode: classification.code,
      failureMessage: classification.message,
      reminderId: message.reminder_id,
      status: 'failed',
      updatedAt: new Date(),
    });

    if (classification.fatal) {
      await createReminderSafetyHold(env.REMINDERS_DB, classification.message, new Date());
    }
    logOperationalEvent('error', 'reminder.send.failed', {
      failure_code: classification.code,
      provider: config.whatsappProvider,
      reminder_id: message.reminder_id,
      result: classification.fatal ? 'safety_hold_created' : 'provider_failure',
      status: 'failed',
    });
    return;
  }

  try {
    const persisted = await updateReminderStatus(env.REMINDERS_DB, {
      metaMessageId: providerMessageId,
      reminderId: message.reminder_id,
      sentAt: config.whatsappProvider === 'meta' ? new Date() : undefined,
      status: config.whatsappProvider === 'meta' ? 'sent' : 'sending',
      updatedAt: new Date(),
    });
    if (!persisted) {
      const current = await getReminderMessage(env.REMINDERS_DB, message.reminder_id);
      if (!hasPersistedProviderConfirmation(current, providerMessageId, config.whatsappProvider)) {
        throw new Error('Provider confirmation was not persisted locally.');
      }
    }
    logOperationalEvent('info', 'reminder.send.accepted', {
      provider: config.whatsappProvider,
      reminder_id: message.reminder_id,
      status: config.whatsappProvider === 'meta' ? 'sent' : 'sending',
    });
  } catch (error) {
    try {
      await createReminderSafetyHold(
        env.REMINDERS_DB,
        'Provider accepted a reminder but local confirmation could not be persisted.',
        new Date(),
      );
    } catch {
      // Preserve the original persistence failure for Worker and Queue observability.
    }
    logOperationalEvent('error', 'reminder.send.persistence_failed', {
      provider: config.whatsappProvider,
      reminder_id: message.reminder_id,
      result: 'safety_hold_created',
    });
    throw error;
  }
}
