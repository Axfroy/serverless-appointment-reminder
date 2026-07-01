export const REMINDER_OBSERVABILITY_SCHEMA_VERSION = 1;
export const REMINDER_OBSERVABILITY_SERVICE = 'appointment-reminders-whatsapp-reminders';

export type OperationalLogLevel = 'debug' | 'error' | 'info' | 'warn';

export interface OperationalLogFields {
  automation_enabled?: boolean;
  correlated?: boolean;
  cron?: string;
  deleted_incidents?: number;
  deleted_messages?: number;
  deleted_replies?: number;
  deleted_runs?: number;
  duration_ms?: number;
  failure_code?: string;
  provider?: 'meta' | 'ycloud';
  queue?: string;
  queued_messages?: number;
  reminder_id?: string;
  result?: string;
  run_id?: string;
  scanned_events?: number;
  scheduled_at?: string;
  skipped_messages?: number;
  stale_sending_count?: number;
  status?: string;
  target_date?: string;
}

export interface OperationalLogEntry extends OperationalLogFields {
  event: string;
  observed_at: string;
  schema_version: typeof REMINDER_OBSERVABILITY_SCHEMA_VERSION;
  service: typeof REMINDER_OBSERVABILITY_SERVICE;
}

export function createOperationalLogEntry(
  event: string,
  fields: OperationalLogFields = {},
  observedAt = new Date(),
): OperationalLogEntry {
  const definedFields = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

  return {
    event,
    observed_at: observedAt.toISOString(),
    schema_version: REMINDER_OBSERVABILITY_SCHEMA_VERSION,
    service: REMINDER_OBSERVABILITY_SERVICE,
    ...definedFields,
  };
}

export function logOperationalEvent(
  level: OperationalLogLevel,
  event: string,
  fields: OperationalLogFields = {},
): void {
  console[level](createOperationalLogEntry(event, fields));
}
