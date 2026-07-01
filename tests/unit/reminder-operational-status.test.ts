import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MAX_REMINDER_OPERATIONAL_COUNT,
  REMINDER_OPERATIONAL_ERROR_MESSAGES,
  REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
  projectReminderOperationalStatusResponse,
} from '../../src/utils/reminder-operational-status.ts';

describe('reminder operational status contract', () => {
  it('projects the status response through a strict privacy allowlist', () => {
    const projected = projectReminderOperationalStatusResponse({
      contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
      generated_at: '2026-06-08T12:00:00.000Z',
      internal_phone: '+5491100000000',
      last_discovery_run: {
        completed_at: '2026-06-08T12:01:00.000Z',
        failure_message: 'Ana ansiedad +5491100000000',
        queued_reminders: 2,
        result: 'completed',
        scanned_appointments: 3,
        skipped_reminders: 1,
        started_at: '2026-06-08T12:00:00.000Z',
      },
      last_error: {
        code: 'provider_failed',
        message: REMINDER_OPERATIONAL_ERROR_MESSAGES.provider_failed,
        raw_payload: { text: 'contenido clinico' },
        occurred_at: '2026-06-08T12:02:00.000Z',
      },
      message_counts: {
        ambiguous: 0,
        failed: 1,
        pending: 0,
        sent: 1,
      },
      operations: {
        automation_enabled: true,
        retention_enabled: true,
        safety_hold_active: false,
      },
      system_status: 'needs_attention',
    });

    assert.deepEqual(projected, {
      contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
      generated_at: '2026-06-08T12:00:00.000Z',
      last_discovery_run: {
        completed_at: '2026-06-08T12:01:00.000Z',
        queued_reminders: 2,
        result: 'completed',
        scanned_appointments: 3,
        skipped_reminders: 1,
        started_at: '2026-06-08T12:00:00.000Z',
      },
      last_error: {
        code: 'provider_failed',
        message: REMINDER_OPERATIONAL_ERROR_MESSAGES.provider_failed,
        occurred_at: '2026-06-08T12:02:00.000Z',
      },
      message_counts: {
        ambiguous: 0,
        failed: 1,
        pending: 0,
        sent: 1,
      },
      operations: {
        automation_enabled: true,
        retention_enabled: true,
        safety_hold_active: false,
      },
      system_status: 'needs_attention',
    });
    const serialized = JSON.stringify(projected);
    assert.equal(serialized.includes('+549'), false);
    assert.equal(serialized.includes('Ana'), false);
    assert.equal(serialized.includes('ansiedad'), false);
    assert.equal(serialized.includes('contenido clinico'), false);
  });

  it('rejects malformed, oversized or semantically unsafe responses', () => {
    const validBase = {
      contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
      generated_at: '2026-06-08T12:00:00.000Z',
      last_discovery_run: null,
      last_error: null,
      message_counts: { ambiguous: 0, failed: 0, pending: 0, sent: 0 },
      operations: { automation_enabled: true, retention_enabled: false, safety_hold_active: false },
      system_status: 'healthy',
    };

    assert.throws(() =>
      projectReminderOperationalStatusResponse({
        ...validBase,
        last_error: {
          code: 'provider_failed',
          message: 'Falló el envío a Ana +5491100000000.',
          occurred_at: '2026-06-08T12:02:00.000Z',
        },
      }),
    );
    assert.throws(() =>
      projectReminderOperationalStatusResponse({
        ...validBase,
        message_counts: { ambiguous: 0, failed: MAX_REMINDER_OPERATIONAL_COUNT + 1, pending: 0, sent: 0 },
      }),
    );
    assert.throws(() =>
      projectReminderOperationalStatusResponse({
        ...validBase,
        operations: { automation_enabled: true, retention_enabled: false, safety_hold_active: true },
      }),
    );
    assert.throws(() => projectReminderOperationalStatusResponse({ ...validBase, contract_version: 2 }));
  });
});
