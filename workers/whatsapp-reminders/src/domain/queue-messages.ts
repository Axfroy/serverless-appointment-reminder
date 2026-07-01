import { hmacBase64Url } from '../security/hmac.ts';
import type { ReminderQueueMessage } from '../types.ts';

const QUEUE_MESSAGE_HASH_VERSION = 1;
const QUEUE_MESSAGE_FIELDS = [
  'calendar_event_id',
  'date_label',
  'event_start_at',
  'recipient_name',
  'recipient_phone',
  'reminder_id',
  'template_language',
  'template_name',
  'time_label',
] as const satisfies readonly (keyof ReminderQueueMessage)[];
const QUEUE_MESSAGE_MAX_LENGTHS: Record<keyof ReminderQueueMessage, number> = {
  calendar_event_id: 2048,
  date_label: 64,
  event_start_at: 64,
  recipient_name: 60,
  recipient_phone: 32,
  reminder_id: 64,
  template_language: 32,
  template_name: 128,
  time_label: 64,
};

function isStringRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isReminderQueueMessage(value: unknown): value is ReminderQueueMessage {
  if (!isStringRecord(value)) return false;

  const keys = Object.keys(value).sort();
  const requiredKeys = [...QUEUE_MESSAGE_FIELDS].sort();
  if (keys.length !== requiredKeys.length || keys.some((key, index) => key !== requiredKeys[index])) return false;

  return QUEUE_MESSAGE_FIELDS.every((field) => {
    const fieldValue = value[field];
    return (
      typeof fieldValue === 'string' && fieldValue.length > 0 && fieldValue.length <= QUEUE_MESSAGE_MAX_LENGTHS[field]
    );
  });
}

export async function hashReminderQueueMessage(message: ReminderQueueMessage, pepper: string): Promise<string> {
  const canonicalPayload = JSON.stringify([
    QUEUE_MESSAGE_HASH_VERSION,
    message.calendar_event_id,
    message.date_label,
    message.event_start_at,
    message.recipient_name,
    message.recipient_phone,
    message.reminder_id,
    message.template_language,
    message.template_name,
    message.time_label,
  ]);

  return await hmacBase64Url(pepper, canonicalPayload);
}
