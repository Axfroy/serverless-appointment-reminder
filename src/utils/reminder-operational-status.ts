export const REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION = 1;
export const MAX_REMINDER_OPERATIONAL_COUNT = 10_000;

const MAX_ISO_TIMESTAMP_LENGTH = 40;

export type ReminderOperationalSystemStatus = 'healthy' | 'needs_attention';
export type ReminderDiscoveryRunResult = 'completed' | 'failed' | 'held' | 'running';
export type ReminderOperationalErrorCode =
  | 'ambiguous_delivery'
  | 'discovery_failed'
  | 'provider_failed'
  | 'queue_failed'
  | 'safety_hold'
  | 'unknown';

export interface ReminderOperationalFlags {
  automation_enabled: boolean;
  retention_enabled: boolean;
  safety_hold_active: boolean;
}

export interface ReminderDiscoveryRunStatus {
  completed_at: string | null;
  queued_reminders: number;
  result: ReminderDiscoveryRunResult;
  scanned_appointments: number;
  skipped_reminders: number;
  started_at: string;
}

export interface ReminderOperationalMessageCounts {
  ambiguous: number;
  failed: number;
  pending: number;
  sent: number;
}

export interface ReminderOperationalError {
  code: ReminderOperationalErrorCode;
  message: string;
  occurred_at: string;
}

export interface ReminderOperationalStatusResponse {
  contract_version: typeof REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION;
  generated_at: string;
  last_discovery_run: ReminderDiscoveryRunStatus | null;
  last_error: ReminderOperationalError | null;
  message_counts: ReminderOperationalMessageCounts;
  operations: ReminderOperationalFlags;
  system_status: ReminderOperationalSystemStatus;
}

export const REMINDER_OPERATIONAL_ERROR_MESSAGES: Record<ReminderOperationalErrorCode, string> = {
  ambiguous_delivery: 'Hay un envío pendiente de confirmación del proveedor.',
  discovery_failed: 'La última búsqueda de turnos no terminó correctamente.',
  provider_failed: 'Un envío falló en el proveedor de WhatsApp.',
  queue_failed: 'Un recordatorio no pudo salir de la cola de envíos.',
  safety_hold: 'Los envíos están detenidos por una revisión de seguridad.',
  unknown: 'Hay un error operativo reciente.',
};

const SYSTEM_STATUSES = new Set<ReminderOperationalSystemStatus>(['healthy', 'needs_attention']);
const DISCOVERY_RESULTS = new Set<ReminderDiscoveryRunResult>(['completed', 'failed', 'held', 'running']);
const ERROR_CODES = new Set<ReminderOperationalErrorCode>([
  'ambiguous_delivery',
  'discovery_failed',
  'provider_failed',
  'queue_failed',
  'safety_hold',
  'unknown',
]);

const ISO_TIMESTAMP_PATTERN = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Expected boolean.');
  return value;
}

function requireEnum<T extends string>(value: unknown, allowed: ReadonlySet<T>): T {
  if (typeof value !== 'string' || !allowed.has(value as T)) throw new Error('Expected known enum value.');
  return value as T;
}

function requireIsoTimestamp(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ISO_TIMESTAMP_LENGTH) {
    throw new Error('Expected ISO timestamp.');
  }
  const parts = ISO_TIMESTAMP_PATTERN.exec(value);
  if (!parts || Number(parts[2]) > 23 || Number(parts[3]) > 59 || Number(parts[4]) > 59) {
    throw new Error('Expected ISO timestamp.');
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new Error('Expected ISO timestamp.');
  return value;
}

function requireNullableIsoTimestamp(value: unknown): string | null {
  return value === null ? null : requireIsoTimestamp(value);
}

function requireOperationalCount(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_REMINDER_OPERATIONAL_COUNT ||
    !Number.isSafeInteger(value)
  ) {
    throw new Error('Expected bounded operational count.');
  }
  return value;
}

function projectMessageCounts(value: unknown): ReminderOperationalMessageCounts {
  if (!isRecord(value)) throw new Error('Invalid reminder message counts.');
  return {
    ambiguous: requireOperationalCount(value.ambiguous),
    failed: requireOperationalCount(value.failed),
    pending: requireOperationalCount(value.pending),
    sent: requireOperationalCount(value.sent),
  };
}

function projectOperations(value: unknown): ReminderOperationalFlags {
  if (!isRecord(value)) throw new Error('Invalid reminder operations.');
  return {
    automation_enabled: requireBoolean(value.automation_enabled),
    retention_enabled: requireBoolean(value.retention_enabled),
    safety_hold_active: requireBoolean(value.safety_hold_active),
  };
}

function projectDiscoveryRun(value: unknown): ReminderDiscoveryRunStatus | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error('Invalid reminder discovery run.');
  return {
    completed_at: requireNullableIsoTimestamp(value.completed_at),
    queued_reminders: requireOperationalCount(value.queued_reminders),
    result: requireEnum(value.result, DISCOVERY_RESULTS),
    scanned_appointments: requireOperationalCount(value.scanned_appointments),
    skipped_reminders: requireOperationalCount(value.skipped_reminders),
    started_at: requireIsoTimestamp(value.started_at),
  };
}

function projectLastError(value: unknown): ReminderOperationalError | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error('Invalid reminder operational error.');
  const code = requireEnum(value.code, ERROR_CODES);
  const message = REMINDER_OPERATIONAL_ERROR_MESSAGES[code];
  if (value.message !== message) throw new Error('Unexpected reminder operational error message.');

  return {
    code,
    message,
    occurred_at: requireIsoTimestamp(value.occurred_at),
  };
}

export function projectReminderOperationalStatusResponse(value: unknown): ReminderOperationalStatusResponse {
  if (!isRecord(value)) throw new Error('Invalid reminder operational status response.');
  if (value.contract_version !== REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION) {
    throw new Error('Unsupported reminder operational status contract.');
  }

  const operations = projectOperations(value.operations);
  const systemStatus = requireEnum(value.system_status, SYSTEM_STATUSES);
  if (operations.safety_hold_active && systemStatus !== 'needs_attention') {
    throw new Error('Safety hold must require attention.');
  }

  return {
    contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
    generated_at: requireIsoTimestamp(value.generated_at),
    last_discovery_run: projectDiscoveryRun(value.last_discovery_run),
    last_error: projectLastError(value.last_error),
    message_counts: projectMessageCounts(value.message_counts),
    operations,
    system_status: systemStatus,
  };
}
