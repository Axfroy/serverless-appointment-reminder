import {
  APPOINTMENTS_RPC_CONTRACT_VERSION,
  parseAppointmentRange,
  type AppointmentDeliveryStatus,
  type AppointmentIntegrityStatus,
  type AppointmentListResponse,
  type AppointmentRange,
  type AppointmentSummary,
} from '../../../../src/utils/appointments.ts';
import { getGoogleAccessToken, listCalendarEvents } from '../calendar/google-calendar.ts';
import { isReminderAutomationEnabled } from '../config.ts';
import { assertPhoneHashPepperIdentity, hashPhone } from '../db/phone-hash-identity.ts';
import { hasReminderSafetyHold } from '../db/safety-holds.ts';
import { ARGENTINA_UTC_OFFSET } from '../domain/argentina-time.ts';
import { inspectReminderFields } from '../domain/calendar-fields.ts';
import { deriveAppointmentReplyStatus, type ReplyKind } from '../domain/replies.ts';
import { isStaleSendingReminder } from '../domain/reminders.ts';
import type { CalendarConfig, DateWindow, Env, GoogleCalendarEvent, ReminderMessageStatus } from '../types.ts';

interface OperationalReminderRow {
  calendar_event_id: string;
  event_start_at: string;
  id: string;
  recipient_phone_hash: string;
  status: ReminderMessageStatus;
  updated_at: string;
}

interface OperationalReplyRow {
  kind: string;
  received_at: string;
  reminder_id: string;
}

export interface AppointmentOperationsDependencies {
  getAccessToken?: typeof getGoogleAccessToken;
  listEvents?: typeof listCalendarEvents;
  now?: () => Date;
}

export interface BuildAppointmentSummariesInput {
  events: readonly GoogleCalendarEvent[];
  messages: readonly OperationalReminderRow[];
  now?: Date;
  phoneHashPepper: string;
  replies: readonly OperationalReplyRow[];
}

function requireSetting(value: string | undefined, name: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) throw new Error(`${name} is required.`);
  return normalized;
}

function readOperationsConfig(
  env: Pick<Env, 'GOOGLE_CALENDAR_ID' | 'GOOGLE_PRIVATE_KEY' | 'GOOGLE_SERVICE_ACCOUNT_EMAIL' | 'PHONE_HASH_PEPPER'>,
): CalendarConfig & { phoneHashPepper: string } {
  return {
    googleCalendarId: requireSetting(env.GOOGLE_CALENDAR_ID, 'GOOGLE_CALENDAR_ID'),
    googlePrivateKey: requireSetting(env.GOOGLE_PRIVATE_KEY, 'GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n'),
    googleServiceAccountEmail: requireSetting(env.GOOGLE_SERVICE_ACCOUNT_EMAIL, 'GOOGLE_SERVICE_ACCOUNT_EMAIL'),
    phoneHashPepper: requireSetting(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER'),
  };
}

function toCalendarWindow(range: AppointmentRange): DateWindow {
  return {
    targetDate: range.from,
    timeMax: `${range.to}T00:00:00${ARGENTINA_UTC_OFFSET}`,
    timeMin: `${range.from}T00:00:00${ARGENTINA_UTC_OFFSET}`,
  };
}

function toUtcRange(range: AppointmentRange): AppointmentRange {
  return {
    from: new Date(`${range.from}T00:00:00${ARGENTINA_UTC_OFFSET}`).toISOString(),
    to: new Date(`${range.to}T00:00:00${ARGENTINA_UTC_OFFSET}`).toISOString(),
  };
}

function occurrenceKey(calendarEventId: string, eventStartAt: string): string {
  return JSON.stringify([calendarEventId, eventStartAt]);
}

function isOperationalReplyKind(value: string): value is ReplyKind {
  return value === 'confirmation' || value === 'absence' || value === 'opt_out';
}

function newestMessage(messages: readonly OperationalReminderRow[]): OperationalReminderRow | null {
  return messages.toSorted((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? null;
}

async function listOperationalReminderRows(db: D1Database, range: AppointmentRange): Promise<OperationalReminderRow[]> {
  const utcRange = toUtcRange(range);
  const result = await db
    .prepare(
      `SELECT id, calendar_event_id, event_start_at, recipient_phone_hash, status, updated_at
       FROM reminder_messages
       WHERE event_start_at >= ? AND event_start_at < ?
       ORDER BY event_start_at, updated_at DESC`,
    )
    .bind(utcRange.from, utcRange.to)
    .all<OperationalReminderRow>();

  return result.results ?? [];
}

async function listOperationalReplyRows(db: D1Database, range: AppointmentRange): Promise<OperationalReplyRow[]> {
  const utcRange = toUtcRange(range);
  const result = await db
    .prepare(
      `SELECT replies.reminder_id, replies.kind, replies.received_at
       FROM reminder_replies AS replies
       INNER JOIN reminder_messages AS messages ON messages.id = replies.reminder_id
       WHERE messages.event_start_at >= ? AND messages.event_start_at < ?
       ORDER BY replies.received_at`,
    )
    .bind(utcRange.from, utcRange.to)
    .all<OperationalReplyRow>();

  return result.results ?? [];
}

export async function buildAppointmentSummaries(input: BuildAppointmentSummariesInput): Promise<AppointmentSummary[]> {
  const now = input.now ?? new Date();
  const messagesByOccurrence = new Map<string, OperationalReminderRow[]>();
  const repliesByReminder = new Map<string, OperationalReplyRow[]>();

  for (const message of input.messages) {
    const key = occurrenceKey(message.calendar_event_id, message.event_start_at);
    const rows = messagesByOccurrence.get(key) ?? [];
    rows.push(message);
    messagesByOccurrence.set(key, rows);
  }

  for (const reply of input.replies) {
    const rows = repliesByReminder.get(reply.reminder_id) ?? [];
    rows.push(reply);
    repliesByReminder.set(reply.reminder_id, rows);
  }

  const appointments: AppointmentSummary[] = [];
  for (const event of input.events) {
    if (!event.id || event.status === 'cancelled' || !event.start?.dateTime) continue;
    const startDate = new Date(event.start.dateTime);
    if (Number.isNaN(startDate.getTime())) continue;
    const startAt = startDate.toISOString();

    const inspection = inspectReminderFields(event.description);
    const fields = inspection.fields;
    const occurrenceMessages = messagesByOccurrence.get(occurrenceKey(event.id, startAt)) ?? [];
    let integrityStatus: AppointmentIntegrityStatus = inspection.issue ?? 'ok';
    let message = newestMessage(occurrenceMessages);

    if (fields && occurrenceMessages.length > 0) {
      const currentPhoneHash = await hashPhone(fields.phone, input.phoneHashPepper);
      const matchingMessage = newestMessage(
        occurrenceMessages.filter((candidate) => candidate.recipient_phone_hash === currentPhoneHash),
      );
      if (matchingMessage) {
        message = matchingMessage;
      } else {
        integrityStatus = 'recipient_changed';
        message = null;
      }
    }

    const replies = message
      ? (repliesByReminder.get(message.id) ?? [])
          .filter((reply) => isOperationalReplyKind(reply.kind))
          .map((reply) => ({ kind: reply.kind as ReplyKind, receivedAt: reply.received_at }))
      : [];
    const replyStatus = deriveAppointmentReplyStatus(replies);
    const deliveryStatus: AppointmentDeliveryStatus = message?.status ?? 'not_scheduled';
    const staleSending = message ? isStaleSendingReminder(message.status, message.updated_at, now) : false;
    const requiresAttention =
      integrityStatus !== 'ok' ||
      deliveryStatus === 'not_scheduled' ||
      deliveryStatus === 'failed' ||
      deliveryStatus === 'skipped' ||
      staleSending ||
      replyStatus === 'absence' ||
      replyStatus === 'review_required';

    appointments.push({
      delivery_status: deliveryStatus,
      integrity_status: integrityStatus,
      name: fields?.name ?? null,
      reply_status: replyStatus,
      requires_attention: requiresAttention,
      stale_sending: staleSending,
      start_at: startAt,
    });
  }

  return appointments.toSorted((left, right) => left.start_at.localeCompare(right.start_at));
}

export async function listOperationalAppointments(
  env: Pick<
    Env,
    | 'GOOGLE_CALENDAR_ID'
    | 'GOOGLE_PRIVATE_KEY'
    | 'GOOGLE_SERVICE_ACCOUNT_EMAIL'
    | 'PHONE_HASH_PEPPER'
    | 'REMINDER_AUTOMATION_ENABLED'
    | 'REMINDERS_DB'
  >,
  input: Partial<AppointmentRange>,
  dependencies: AppointmentOperationsDependencies = {},
): Promise<AppointmentListResponse> {
  const range = parseAppointmentRange(input);
  const config = readOperationsConfig(env);
  const getAccessToken = dependencies.getAccessToken ?? getGoogleAccessToken;
  const listEvents = dependencies.listEvents ?? listCalendarEvents;
  const now = dependencies.now ?? (() => new Date());
  await assertPhoneHashPepperIdentity(env.REMINDERS_DB, config.phoneHashPepper);
  const accessToken = await getAccessToken(config);
  const [events, messages, replies, safetyHoldActive] = await Promise.all([
    listEvents(config, accessToken, toCalendarWindow(range)),
    listOperationalReminderRows(env.REMINDERS_DB, range),
    listOperationalReplyRows(env.REMINDERS_DB, range),
    hasReminderSafetyHold(env.REMINDERS_DB),
  ]);
  const generatedAt = now();

  return {
    appointments: await buildAppointmentSummaries({
      events,
      messages,
      now: generatedAt,
      phoneHashPepper: config.phoneHashPepper,
      replies,
    }),
    contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
    generated_at: generatedAt.toISOString(),
    operations: {
      automation_enabled: isReminderAutomationEnabled(env),
      safety_hold_active: safetyHoldActive,
    },
    range,
  };
}
