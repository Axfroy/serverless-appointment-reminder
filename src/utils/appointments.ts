export const MAX_APPOINTMENT_RANGE_DAYS = 31;
export const DEFAULT_APPOINTMENT_RANGE_DAYS = 8;
export const MAX_APPOINTMENTS_PER_RESPONSE = 500;
export const APPOINTMENTS_RPC_CONTRACT_VERSION = 1;

const MAX_APPOINTMENT_NAME_LENGTH = 60;
const MAX_ISO_TIMESTAMP_LENGTH = 40;

const APPOINTMENT_DELIVERY_STATUSES = new Set<AppointmentDeliveryStatus>([
  'not_scheduled',
  'queued',
  'sending',
  'sent',
  'delivered',
  'read',
  'failed',
  'skipped',
]);
const APPOINTMENT_INTEGRITY_STATUSES = new Set<AppointmentIntegrityStatus>([
  'duplicate_whatsapp_data',
  'invalid_operational_name',
  'invalid_whatsapp_phone',
  'ok',
  'missing_whatsapp_data',
  'recipient_changed',
]);
const APPOINTMENT_REPLY_STATUSES = new Set<AppointmentReplyStatus>(['confirmed', 'absence', 'review_required', 'none']);

export type AppointmentDeliveryStatus =
  | 'not_scheduled'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'skipped';

export type AppointmentIntegrityStatus =
  | 'duplicate_whatsapp_data'
  | 'invalid_operational_name'
  | 'invalid_whatsapp_phone'
  | 'ok'
  | 'missing_whatsapp_data'
  | 'recipient_changed';
export type AppointmentReplyStatus = 'confirmed' | 'absence' | 'review_required' | 'none';

export interface AppointmentRange {
  from: string;
  to: string;
}

export interface AppointmentSummary {
  delivery_status: AppointmentDeliveryStatus;
  integrity_status: AppointmentIntegrityStatus;
  name: string | null;
  reply_status: AppointmentReplyStatus;
  requires_attention: boolean;
  stale_sending: boolean;
  start_at: string;
}

export interface AppointmentOperationsStatus {
  automation_enabled: boolean;
  safety_hold_active: boolean;
}

export interface AppointmentListResponse {
  appointments: AppointmentSummary[];
  contract_version: typeof APPOINTMENTS_RPC_CONTRACT_VERSION;
  generated_at: string;
  operations: AppointmentOperationsStatus;
  range: AppointmentRange;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected boolean.');
  return value;
}

function requireBoundedString(value: unknown, maxLength: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && value.length === 0)) {
    throw new Error('Expected bounded string.');
  }
  return value;
}

function requireIsoTimestamp(value: unknown): string {
  const timestamp = requireBoundedString(value, MAX_ISO_TIMESTAMP_LENGTH);
  const parts = ISO_TIMESTAMP_PATTERN.exec(timestamp);
  if (
    !parts ||
    !Number.isFinite(parseIsoDate(parts[1])) ||
    Number(parts[2]) > 23 ||
    Number(parts[3]) > 59 ||
    Number(parts[4]) > 59 ||
    !Number.isFinite(Date.parse(timestamp))
  ) {
    throw new Error('Expected ISO timestamp.');
  }
  return timestamp;
}

function requireEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>): T {
  if (typeof value !== 'string' || !allowed.has(value as T)) throw new Error('Expected known enum value.');
  return value as T;
}

function parseIsoDate(value: string): number {
  if (!ISO_DATE_PATTERN.test(value)) return Number.NaN;
  const timestamp = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(value) ? timestamp : Number.NaN;
}

function formatDateFromUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getArgentinaDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    day: '2-digit',
    month: '2-digit',
    timeZone: 'America/Argentina/Buenos_Aires',
    year: 'numeric',
  }).formatToParts(now);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  return `${byType.get('year')}-${byType.get('month')}-${byType.get('day')}`;
}

export function parseAppointmentRange(input: Partial<AppointmentRange>): AppointmentRange {
  const from = input.from?.trim() ?? '';
  const to = input.to?.trim() ?? '';
  const fromTimestamp = parseIsoDate(from);
  const toTimestamp = parseIsoDate(to);
  const days = (toTimestamp - fromTimestamp) / 86_400_000;

  if (
    !Number.isFinite(fromTimestamp) ||
    !Number.isFinite(toTimestamp) ||
    days < 1 ||
    days > MAX_APPOINTMENT_RANGE_DAYS
  ) {
    throw new Error(`Appointment range must use valid dates and span 1-${MAX_APPOINTMENT_RANGE_DAYS} days.`);
  }

  return { from, to };
}

export function getDefaultAppointmentRange(now = new Date()): AppointmentRange {
  const from = getArgentinaDate(now);
  const fromTimestamp = parseIsoDate(from);
  const to = formatDateFromUtc(new Date(fromTimestamp + DEFAULT_APPOINTMENT_RANGE_DAYS * 86_400_000));
  return { from, to };
}

export function projectAppointmentListResponse(
  value: unknown,
  expectedRange?: AppointmentRange,
): AppointmentListResponse {
  if (!isRecord(value) || !Array.isArray(value.appointments) || !isRecord(value.operations) || !isRecord(value.range)) {
    throw new Error('Invalid appointments response.');
  }
  if (value.appointments.length > MAX_APPOINTMENTS_PER_RESPONSE) {
    throw new Error('Appointments response exceeds the allowed size.');
  }
  if (value.contract_version !== APPOINTMENTS_RPC_CONTRACT_VERSION) {
    throw new Error('Unsupported appointments RPC contract.');
  }

  const range = parseAppointmentRange({
    from: typeof value.range.from === 'string' ? value.range.from : undefined,
    to: typeof value.range.to === 'string' ? value.range.to : undefined,
  });
  if (expectedRange && (range.from !== expectedRange.from || range.to !== expectedRange.to)) {
    throw new Error('Appointments response range does not match the request.');
  }
  const operations: AppointmentOperationsStatus = {
    automation_enabled: requireBoolean(value.operations.automation_enabled),
    safety_hold_active: requireBoolean(value.operations.safety_hold_active),
  };
  const appointments = value.appointments.map((appointment): AppointmentSummary => {
    if (!isRecord(appointment)) throw new Error('Invalid appointment.');

    return {
      delivery_status: requireEnum(appointment.delivery_status, APPOINTMENT_DELIVERY_STATUSES),
      integrity_status: requireEnum(appointment.integrity_status, APPOINTMENT_INTEGRITY_STATUSES),
      name:
        appointment.name === null ? null : requireBoundedString(appointment.name, MAX_APPOINTMENT_NAME_LENGTH, true),
      reply_status: requireEnum(appointment.reply_status, APPOINTMENT_REPLY_STATUSES),
      requires_attention: requireBoolean(appointment.requires_attention),
      stale_sending: requireBoolean(appointment.stale_sending),
      start_at: requireIsoTimestamp(appointment.start_at),
    };
  });

  return {
    appointments,
    contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
    generated_at: requireIsoTimestamp(value.generated_at),
    operations,
    range,
  };
}
