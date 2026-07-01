import {
  REMINDER_OPERATIONAL_ERROR_MESSAGES,
  REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
  type ReminderDiscoveryRunResult,
  type ReminderOperationalError,
  type ReminderOperationalErrorCode,
  type ReminderOperationalMessageCounts,
  type ReminderOperationalStatusResponse,
  type ReminderOperationalSystemStatus,
} from '../../../../src/utils/reminder-operational-status.ts';
import { isReminderAutomationEnabled, isReminderRetentionEnabled } from '../config.ts';
import { REMINDER_SAFETY_HOLD_ID } from '../db/safety-holds.ts';
import type { Env, ReminderMessageStatus } from '../types.ts';

interface ReminderRunStatusRow {
  completed_at: string | null;
  failure_message: string | null;
  id: string;
  queued_messages: number;
  scanned_events: number;
  skipped_messages: number;
  started_at: string;
  status: 'completed' | 'failed' | 'held' | 'running';
}

interface ReminderMessageCountRow {
  ambiguous: number | null;
  failed: number | null;
  pending: number | null;
  sent: number | null;
}

interface ReminderMessageIssueRow {
  failure_code: string | null;
  status: ReminderMessageStatus;
  updated_at: string;
}

interface ReminderSafetyHoldStatusRow {
  created_at: string;
}

interface ErrorCandidate {
  code: ReminderOperationalErrorCode;
  occurred_at: string;
}

function asOperationalCount(value: number | null | undefined): number {
  return Math.max(0, Math.trunc(Number(value ?? 0)));
}

function toDiscoveryResult(status: ReminderRunStatusRow['status']): ReminderDiscoveryRunResult {
  if (status === 'completed' || status === 'failed' || status === 'held' || status === 'running') return status;
  return 'failed';
}

function classifyMessageIssue(row: ReminderMessageIssueRow): ReminderOperationalErrorCode {
  if (row.failure_code === 'safety_hold' || row.failure_code === 'queue_payload_mismatch') return 'safety_hold';
  if (row.failure_code === 'queue_delivery_failed' || row.failure_code === 'queue_payload_unverifiable') {
    return 'queue_failed';
  }
  if (row.status === 'sending') return 'ambiguous_delivery';
  if (row.status === 'failed') return 'provider_failed';
  return 'unknown';
}

function toLastError(candidates: readonly ErrorCandidate[]): ReminderOperationalError | null {
  const latest = candidates.toSorted((left, right) => right.occurred_at.localeCompare(left.occurred_at))[0];
  if (!latest) return null;

  return {
    code: latest.code,
    message: REMINDER_OPERATIONAL_ERROR_MESSAGES[latest.code],
    occurred_at: latest.occurred_at,
  };
}

async function getLatestReminderRun(db: D1Database): Promise<ReminderRunStatusRow | null> {
  return await db
    .prepare(
      `SELECT id, started_at, completed_at, status, scanned_events, queued_messages, skipped_messages, failure_message
       FROM reminder_runs
       ORDER BY started_at DESC
       LIMIT 1`,
    )
    .first<ReminderRunStatusRow>();
}

async function getMessageCountsForRun(db: D1Database, runId: string | null): Promise<ReminderOperationalMessageCounts> {
  if (!runId) return { ambiguous: 0, failed: 0, pending: 0, sent: 0 };

  const row = await db
    .prepare(
      `SELECT
        SUM(CASE WHEN status = 'sending' THEN 1 ELSE 0 END) AS ambiguous,
        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
        SUM(CASE WHEN status = 'queued' THEN 1 ELSE 0 END) AS pending,
        SUM(CASE WHEN status IN ('sent', 'delivered', 'read') THEN 1 ELSE 0 END) AS sent
       FROM reminder_messages
       WHERE run_id = ?`,
    )
    .bind(runId)
    .first<ReminderMessageCountRow>();

  return {
    ambiguous: asOperationalCount(row?.ambiguous),
    failed: asOperationalCount(row?.failed),
    pending: asOperationalCount(row?.pending),
    sent: asOperationalCount(row?.sent),
  };
}

async function getLatestMessageIssue(db: D1Database, runId: string | null): Promise<ReminderMessageIssueRow | null> {
  if (!runId) return null;

  return await db
    .prepare(
      `SELECT status, failure_code, updated_at
       FROM reminder_messages
       WHERE run_id = ?
        AND (
          status IN ('failed', 'sending')
          OR failure_code IN ('queue_delivery_failed', 'queue_payload_mismatch', 'queue_payload_unverifiable', 'safety_hold')
        )
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
    .bind(runId)
    .first<ReminderMessageIssueRow>();
}

async function getActiveSafetyHold(db: D1Database): Promise<ReminderSafetyHoldStatusRow | null> {
  return await db
    .prepare('SELECT created_at FROM reminder_safety_holds WHERE id = ?')
    .bind(REMINDER_SAFETY_HOLD_ID)
    .first<ReminderSafetyHoldStatusRow>();
}

function getSystemStatus(input: {
  automationEnabled: boolean;
  latestRun: ReminderRunStatusRow | null;
  messageCounts: ReminderOperationalMessageCounts;
  safetyHoldActive: boolean;
}): ReminderOperationalSystemStatus {
  if (input.safetyHoldActive) return 'needs_attention';
  if (input.latestRun?.status === 'failed' || input.latestRun?.status === 'held') return 'needs_attention';
  if (input.messageCounts.failed > 0 || input.messageCounts.ambiguous > 0) return 'needs_attention';
  if (input.automationEnabled && !input.latestRun) return 'needs_attention';
  return 'healthy';
}

export async function getReminderOperationalStatus(
  env: Pick<Env, 'REMINDER_AUTOMATION_ENABLED' | 'REMINDER_RETENTION_ENABLED' | 'REMINDERS_DB'>,
  now = new Date(),
): Promise<ReminderOperationalStatusResponse> {
  const [latestRun, safetyHold] = await Promise.all([
    getLatestReminderRun(env.REMINDERS_DB),
    getActiveSafetyHold(env.REMINDERS_DB),
  ]);
  const [messageCounts, messageIssue] = await Promise.all([
    getMessageCountsForRun(env.REMINDERS_DB, latestRun?.id ?? null),
    getLatestMessageIssue(env.REMINDERS_DB, latestRun?.id ?? null),
  ]);
  const automationEnabled = isReminderAutomationEnabled(env);
  const safetyHoldActive = Boolean(safetyHold);
  const errorCandidates: ErrorCandidate[] = [];

  if (safetyHold) {
    errorCandidates.push({ code: 'safety_hold', occurred_at: safetyHold.created_at });
  }
  if (latestRun?.status === 'held') {
    errorCandidates.push({ code: 'safety_hold', occurred_at: latestRun.completed_at ?? latestRun.started_at });
  }
  if (latestRun?.status === 'failed') {
    errorCandidates.push({ code: 'discovery_failed', occurred_at: latestRun.completed_at ?? latestRun.started_at });
  }
  if (messageIssue) {
    errorCandidates.push({ code: classifyMessageIssue(messageIssue), occurred_at: messageIssue.updated_at });
  }

  return {
    contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
    generated_at: now.toISOString(),
    last_discovery_run: latestRun
      ? {
          completed_at: latestRun.completed_at,
          queued_reminders: asOperationalCount(latestRun.queued_messages),
          result: toDiscoveryResult(latestRun.status),
          scanned_appointments: asOperationalCount(latestRun.scanned_events),
          skipped_reminders: asOperationalCount(latestRun.skipped_messages),
          started_at: latestRun.started_at,
        }
      : null,
    last_error: toLastError(errorCandidates),
    message_counts: messageCounts,
    operations: {
      automation_enabled: automationEnabled,
      retention_enabled: isReminderRetentionEnabled(env),
      safety_hold_active: safetyHoldActive,
    },
    system_status: getSystemStatus({
      automationEnabled,
      latestRun,
      messageCounts,
      safetyHoldActive,
    }),
  };
}
