import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { classifyWorkerChanges, parseChangedPaths } from '../../scripts/worker-changes.mjs';
import {
  assertHealthyReminderState,
  assertNoPendingMigrations,
  parseHealthPayload,
  selectActiveVersion,
} from '../../scripts/worker-deployment.mjs';

function healthyState() {
  return {
    automation_enabled: true,
    ok: true,
    phone_hash_identity_ok: true,
    provider: 'ycloud' as const,
    retention_enabled: false,
    restricted_to_test_phone: false,
  };
}

describe('automatic Worker deployment contracts', () => {
  it('deploys only the Worker affected by component paths', () => {
    assert.deepEqual(classifyWorkerChanges(['workers/whatsapp-reminders/src/index.ts']), {
      email: false,
      reminders: true,
    });
    assert.deepEqual(classifyWorkerChanges(['workers/email-service/src/index.ts']), {
      email: true,
      reminders: false,
    });
    assert.deepEqual(
      classifyWorkerChanges(['workers/email-service/src/index.ts', 'workers/whatsapp-reminders/src/index.ts']),
      { email: true, reminders: true },
    );
  });

  it('deploys both Workers for shared toolchain changes', () => {
    for (const path of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json']) {
      assert.deepEqual(classifyWorkerChanges([path]), { email: true, reminders: true });
    }
    assert.deepEqual(classifyWorkerChanges(['src/utils/appointments.ts']), {
      email: false,
      reminders: true,
    });
    assert.deepEqual(classifyWorkerChanges(['src/utils/reminder-operational-status.ts']), {
      email: false,
      reminders: true,
    });
    assert.deepEqual(classifyWorkerChanges(['docs/runbook.md']), { email: false, reminders: false });
  });

  it('parses null-delimited Git paths without platform separators', () => {
    assert.deepEqual(parseChangedPaths('workers\\email-service\\src\\index.ts\0docs/readme.md\0'), [
      'workers/email-service/src/index.ts',
      'docs/readme.md',
    ]);
  });

  it('accepts only complete healthy reminder responses', () => {
    assert.deepEqual(parseHealthPayload(healthyState()), healthyState());
    assert.throws(() => parseHealthPayload({ ...healthyState(), provider: 'unknown' }), /invalid provider/u);
    assert.throws(() => parseHealthPayload({ ...healthyState(), ok: 'true' }), /missing ok/u);
  });

  it('rejects health regressions and operational flag drift', () => {
    const before = healthyState();
    assert.doesNotThrow(() => assertHealthyReminderState(before, before));
    assert.throws(
      () => assertHealthyReminderState({ ...before, automation_enabled: false }, before),
      /changed automation_enabled/u,
    );
    assert.throws(
      () => assertHealthyReminderState({ ...before, phone_hash_identity_ok: false }, before),
      /not operational/u,
    );
  });

  it('selects the newest single active Worker version', () => {
    assert.equal(
      selectActiveVersion([
        {
          created_on: '2026-06-20T10:00:00.000Z',
          versions: [{ percentage: 100, version_id: 'old-version' }],
        },
        {
          created_on: '2026-06-21T10:00:00.000Z',
          versions: [{ percentage: 100, version_id: 'current-version' }],
        },
      ]),
      'current-version',
    );
    assert.throws(
      () =>
        selectActiveVersion([
          {
            created_on: '2026-06-21T10:00:00.000Z',
            versions: [
              { percentage: 50, version_id: 'one' },
              { percentage: 50, version_id: 'two' },
            ],
          },
        ]),
      /exactly one version/u,
    );
  });

  it('blocks automatic deployment whenever D1 reports pending migrations', () => {
    assert.doesNotThrow(() => assertNoPendingMigrations('No migrations to apply!'));
    assert.throws(() => assertNoPendingMigrations('Migrations to be applied:\n0010_new.sql'), /Pending D1/u);
  });
});
