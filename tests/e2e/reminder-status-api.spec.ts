import { expect, test } from '@playwright/test';

import {
  callReminderStatusBinding,
  onRequestGet as getReminderStatus,
} from '../../functions/api/admin/reminders/status';
import { onRequest as routeRootMiddleware } from '../../functions/_middleware';
import {
  REMINDER_OPERATIONAL_ERROR_MESSAGES,
  REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
  type ReminderOperationalStatusResponse,
} from '../../src/utils/reminder-operational-status';

type DataShape = {
  adminEmail?: string;
};

type EnvShape = {
  REMINDERS_OPERATIONS?: {
    getReminderOperationalStatus(): Promise<ReminderOperationalStatusResponse>;
  };
};

function createContext(request: Request, env: EnvShape = {}, data: DataShape = {}) {
  return {
    request,
    env,
    data,
    params: {},
    functionPath: '',
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next: async () => new Response(null, { status: 404 }),
  } as never;
}

function createRootContext(request: Request, env: EnvShape, data: DataShape, next: () => Promise<Response>) {
  return {
    request,
    env,
    data,
    params: {},
    functionPath: '',
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    next,
  } as never;
}

function createStatusPayload(): ReminderOperationalStatusResponse {
  return {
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
  };
}

test('reminder status admin API rejects calls without authorized middleware data', async () => {
  let calls = 0;
  const response = await getReminderStatus(
    createContext(new Request('https://example.com/api/admin/reminders/status'), {
      REMINDERS_OPERATIONS: {
        getReminderOperationalStatus: async () => {
          calls += 1;
          throw new Error('must not be called');
        },
      },
    }),
  );

  expect(response.status).toBe(401);
  expect(calls).toBe(0);
});

test('root middleware connects local access and blocks remote fail-closed reminder status access', async () => {
  const request = new Request('http://127.0.0.1:4321/api/admin/reminders/status');
  const data: DataShape = {};
  let rpcCalls = 0;
  const env: EnvShape = {
    REMINDERS_OPERATIONS: {
      getReminderOperationalStatus: async () => {
        rpcCalls += 1;
        return createStatusPayload();
      },
    },
  };
  const localResponse = await routeRootMiddleware(
    createRootContext(request, env, data, async () => await getReminderStatus(createContext(request, env, data))),
  );

  expect(localResponse.status).toBe(200);
  expect(localResponse.headers.get('Cache-Control')).toBe('no-store');
  expect(data.adminEmail).toBe('local-admin@example.test');
  expect(rpcCalls).toBe(1);

  const remoteRequest = new Request('https://example.com/api/admin/reminders/status');
  let remoteNextCalls = 0;
  const remoteResponse = await routeRootMiddleware(
    createRootContext(remoteRequest, env, {}, async () => {
      remoteNextCalls += 1;
      return new Response(null, { status: 200 });
    }),
  );

  expect(remoteResponse.status).toBe(503);
  expect(remoteNextCalls).toBe(0);
  expect(rpcCalls).toBe(1);
});

test('reminder status admin API validates binding availability and returns no-store JSON', async () => {
  const missingBinding = await getReminderStatus(
    createContext(new Request('https://example.com/api/admin/reminders/status'), {}, { adminEmail: 'admin@test' }),
  );
  const response = await getReminderStatus(
    createContext(
      new Request('https://example.com/api/admin/reminders/status'),
      {
        REMINDERS_OPERATIONS: {
          getReminderOperationalStatus: async () => createStatusPayload(),
        },
      },
      { adminEmail: 'admin@test' },
    ),
  );

  expect(missingBinding.status).toBe(503);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  await expect(response.json()).resolves.toEqual(createStatusPayload());
});

test('reminder status admin API strips unexpected RPC fields and fails closed on raw error messages', async () => {
  const basePayload = createStatusPayload();
  const payload = {
    ...basePayload,
    internal_phone: '+5491100000000',
    last_discovery_run: {
      ...basePayload.last_discovery_run!,
      raw_calendar_description: 'Motivo: ansiedad',
    },
    last_error: {
      ...basePayload.last_error!,
      raw_provider_payload: 'Ana +5491100000000',
    },
  };
  const response = await getReminderStatus(
    createContext(
      new Request('https://example.com/api/admin/reminders/status'),
      {
        REMINDERS_OPERATIONS: {
          getReminderOperationalStatus: async () => payload as ReminderOperationalStatusResponse,
        },
      },
      { adminEmail: 'admin@test' },
    ),
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(JSON.stringify(body)).not.toContain('+549');
  expect(JSON.stringify(body)).not.toContain('ansiedad');
  expect(JSON.stringify(body)).not.toContain('raw_provider_payload');

  const rawErrorResponse = await getReminderStatus(
    createContext(
      new Request('https://example.com/api/admin/reminders/status'),
      {
        REMINDERS_OPERATIONS: {
          getReminderOperationalStatus: async () =>
            ({
              ...createStatusPayload(),
              last_error: {
                code: 'provider_failed',
                message: 'Falló el envío a Ana +5491100000000.',
                occurred_at: '2026-06-08T12:02:00.000Z',
              },
            }) as ReminderOperationalStatusResponse,
        },
      },
      { adminEmail: 'admin@test' },
    ),
  );

  expect(rawErrorResponse.status).toBe(502);
  await expect(rawErrorResponse.json()).resolves.toEqual({
    error: 'No se pudo consultar el estado de recordatorios.',
  });
});

test('reminder status RPC wrapper enforces an application timeout', async () => {
  await expect(
    callReminderStatusBinding(
      {
        getReminderOperationalStatus: async () => await new Promise<never>(() => undefined),
      },
      1,
    ),
  ).rejects.toThrow('timed out');
});
