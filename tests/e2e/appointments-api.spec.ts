import { expect, test } from '@playwright/test';

import { callAppointmentsBinding, onRequestGet as listAppointments } from '../../functions/api/admin/appointments';
import { onRequest as routeRootMiddleware } from '../../functions/_middleware';
import {
  APPOINTMENTS_RPC_CONTRACT_VERSION,
  getDefaultAppointmentRange,
  type AppointmentListResponse,
  type AppointmentRange,
} from '../../src/utils/appointments';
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
    listAppointments(input: Partial<AppointmentRange>): Promise<AppointmentListResponse>;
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

test('appointments admin API rejects calls without authorized middleware data', async () => {
  let calls = 0;
  const response = await listAppointments(
    createContext(new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09'), {
      REMINDERS_OPERATIONS: {
        listAppointments: async () => {
          calls += 1;
          throw new Error('must not be called');
        },
      },
    }),
  );

  expect(response.status).toBe(401);
  expect(calls).toBe(0);
});

test('root middleware connects an authorized local request to the private RPC and blocks remote fail-closed access', async () => {
  const request = new Request('http://127.0.0.1:4321/api/admin/appointments?from=2026-06-08&to=2026-06-09');
  const data: DataShape = {};
  let rpcCalls = 0;
  const env: EnvShape = {
    REMINDERS_OPERATIONS: {
      listAppointments: async () => {
        rpcCalls += 1;
        return {
          appointments: [],
          contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
          generated_at: '2026-06-08T12:00:00.000Z',
          operations: { automation_enabled: false, safety_hold_active: false },
          range: { from: '2026-06-08', to: '2026-06-09' },
        };
      },
    },
  };
  const localResponse = await routeRootMiddleware(
    createRootContext(request, env, data, async () => await listAppointments(createContext(request, env, data))),
  );

  expect(localResponse.status).toBe(200);
  expect(localResponse.headers.get('Cache-Control')).toBe('no-store');
  expect(data.adminEmail).toBe('local-admin@example.test');
  expect(rpcCalls).toBe(1);

  let remoteNextCalls = 0;
  const remoteRequest = new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09');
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

test('appointments admin API validates range and binding availability', async () => {
  const data = { adminEmail: 'admin@example.test' };
  const missingBinding = await listAppointments(
    createContext(new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09'), {}, data),
  );
  const invalidRange = await listAppointments(
    createContext(
      new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-07-20'),
      {
        REMINDERS_OPERATIONS: {
          listAppointments: async () => {
            throw new Error('must not be called');
          },
        },
      },
      data,
    ),
  );

  expect(missingBinding.status).toBe(503);
  expect(invalidRange.status).toBe(400);
});

test('appointments admin API calls the private binding and returns no-store JSON', async () => {
  const calls: Partial<AppointmentRange>[] = [];
  const payload: AppointmentListResponse = {
    appointments: [
      {
        delivery_status: 'delivered',
        integrity_status: 'ok',
        name: 'Ana',
        reply_status: 'confirmed',
        requires_attention: false,
        stale_sending: false,
        start_at: '2026-06-08T13:00:00.000Z',
      },
    ],
    contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
    generated_at: '2026-06-08T12:00:00.000Z',
    operations: { automation_enabled: true, safety_hold_active: false },
    range: { from: '2026-06-08', to: '2026-06-09' },
  };
  const response = await listAppointments(
    createContext(
      new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09'),
      {
        REMINDERS_OPERATIONS: {
          listAppointments: async (input) => {
            calls.push(input);
            return payload;
          },
        },
      },
      { adminEmail: 'admin@example.test' },
    ),
  );

  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(calls).toEqual([{ from: '2026-06-08', to: '2026-06-09' }]);
  await expect(response.json()).resolves.toEqual(payload);
});

test('appointments admin API strips unexpected RPC fields at the Pages egress boundary', async () => {
  const payload = {
    appointments: [
      {
        appointment_id: 'event-1',
        delivery_status: 'delivered',
        description: 'Contenido interno',
        integrity_status: 'ok',
        name: 'Ana',
        phone: '+5491100000000',
        reply_status: 'confirmed',
        requires_attention: false,
        stale_sending: false,
        start_at: '2026-06-08T13:00:00.000Z',
      },
    ],
    contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
    generated_at: '2026-06-08T12:00:00.000Z',
    internal_reason: 'No debe salir',
    operations: { automation_enabled: true, safety_hold_active: false, reason: 'internal' },
    range: { from: '2026-06-08', to: '2026-06-09', internal: true },
  };
  const response = await listAppointments(
    createContext(
      new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09'),
      {
        REMINDERS_OPERATIONS: {
          listAppointments: async () => payload as AppointmentListResponse,
        },
      },
      { adminEmail: 'admin@example.test' },
    ),
  );
  const body = await response.json();

  expect(response.status).toBe(200);
  expect(body).toEqual({
    appointments: [
      {
        delivery_status: 'delivered',
        integrity_status: 'ok',
        name: 'Ana',
        reply_status: 'confirmed',
        requires_attention: false,
        stale_sending: false,
        start_at: '2026-06-08T13:00:00.000Z',
      },
    ],
    contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
    generated_at: '2026-06-08T12:00:00.000Z',
    operations: { automation_enabled: true, safety_hold_active: false },
    range: { from: '2026-06-08', to: '2026-06-09' },
  });
  expect(JSON.stringify(body)).not.toContain('+549');
  expect(JSON.stringify(body)).not.toContain('Contenido interno');
  expect(JSON.stringify(body)).not.toContain('internal');
});

test('appointments admin API returns a generic error for a malformed RPC response', async () => {
  const response = await listAppointments(
    createContext(
      new Request('https://example.com/api/admin/appointments?from=2026-06-08&to=2026-06-09'),
      {
        REMINDERS_OPERATIONS: {
          listAppointments: async () =>
            ({
              appointments: [],
              contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
              generated_at: 'not-a-timestamp',
              operations: { automation_enabled: true, safety_hold_active: false },
              range: { from: '2026-06-08', to: '2026-06-09' },
            }) as AppointmentListResponse,
        },
      },
      { adminEmail: 'admin@example.test' },
    ),
  );

  expect(response.status).toBe(502);
  await expect(response.json()).resolves.toEqual({ error: 'No se pudieron consultar los turnos.' });
});

test('appointments RPC wrapper enforces an application timeout', async () => {
  await expect(
    callAppointmentsBinding(
      {
        listAppointments: async () => await new Promise<never>(() => undefined),
      },
      { from: '2026-06-08', to: '2026-06-09' },
      1,
    ),
  ).rejects.toThrow('timed out');
});

test('appointments dashboard renders operational states and filters attention without exposing phones', async ({
  page,
}) => {
  const range = getDefaultAppointmentRange();
  const testNow = new Date(`${range.from}T09:00:00-03:00`);
  const startAt = new Date(`${range.from}T12:00:00-03:00`);
  await page.clock.setFixedTime(testNow);

  const appointments: AppointmentListResponse['appointments'] = [
    {
      delivery_status: 'delivered',
      integrity_status: 'ok',
      name: 'Ana Confirmada',
      reply_status: 'confirmed',
      requires_attention: false,
      stale_sending: false,
      start_at: startAt.toISOString(),
    },
    {
      delivery_status: 'read',
      integrity_status: 'ok',
      name: 'Bea Ausente',
      reply_status: 'absence',
      requires_attention: true,
      stale_sending: false,
      start_at: new Date(startAt.getTime() + 3_600_000).toISOString(),
    },
    {
      delivery_status: 'sent',
      integrity_status: 'ok',
      name: 'Carla Sin Respuesta',
      reply_status: 'none',
      requires_attention: false,
      stale_sending: false,
      start_at: new Date(startAt.getTime() + 86_400_000).toISOString(),
    },
    {
      delivery_status: 'sending',
      integrity_status: 'ok',
      name: 'Diana Envío Pendiente',
      reply_status: 'none',
      requires_attention: true,
      stale_sending: true,
      start_at: new Date(startAt.getTime() + 3 * 86_400_000).toISOString(),
    },
    {
      delivery_status: 'not_scheduled',
      integrity_status: 'invalid_operational_name',
      name: null,
      reply_status: 'none',
      requires_attention: true,
      stale_sending: false,
      start_at: new Date(startAt.getTime() + 2 * 3_600_000).toISOString(),
    },
  ];
  await page.route('**/api/admin/appointments', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        appointments,
        contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
        generated_at: testNow.toISOString(),
        operations: { automation_enabled: true, safety_hold_active: true },
        range,
      }),
    });
  });
  const reminderStatus: ReminderOperationalStatusResponse = {
    contract_version: REMINDER_OPERATIONAL_STATUS_CONTRACT_VERSION,
    generated_at: testNow.toISOString(),
    last_discovery_run: {
      completed_at: new Date(testNow.getTime() - 60_000).toISOString(),
      queued_reminders: 4,
      result: 'held',
      scanned_appointments: 6,
      skipped_reminders: 2,
      started_at: new Date(testNow.getTime() - 120_000).toISOString(),
    },
    last_error: {
      code: 'safety_hold',
      message: REMINDER_OPERATIONAL_ERROR_MESSAGES.safety_hold,
      occurred_at: testNow.toISOString(),
    },
    message_counts: {
      ambiguous: 1,
      failed: 1,
      pending: 0,
      sent: 2,
    },
    operations: {
      automation_enabled: true,
      retention_enabled: true,
      safety_hold_active: true,
    },
    system_status: 'needs_attention',
  };
  await page.route('**/api/admin/reminders/status', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(reminderStatus),
    });
  });

  await page.goto('/admin/turnos/');

  await expect(page.getByRole('heading', { name: 'Los turnos que necesitan una mirada.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Revisar recordatorios' })).toBeVisible();
  await expect(page.locator('#reminderStatusBadge')).toHaveText('Requiere atención');
  await expect(page.getByText('Hay un safety hold activo. Conviene revisar antes del próximo envío.')).toBeVisible();
  await expect(page.locator('#reminderAutomationFact')).toHaveText('Activa');
  await expect(page.locator('#reminderLastRunFact')).toContainText('Detenida por safety hold');
  await expect(page.locator('#reminderMessagesFact')).toHaveText('2 enviados · 0 pendientes');
  await expect(page.locator('#reminderReviewNotice')).toHaveText('2 mensajes para revisar: 1 fallido · 1 ambiguo');
  await expect(page.locator('#reminderScannedAppointments')).toBeHidden();
  await expect(page.locator('#reminderQueuedCount')).toBeHidden();
  await expect(page.locator('#reminderSkippedCount')).toBeHidden();

  await page.getByText('Ver detalle operativo').click();
  await expect(page.locator('#reminderSafetyHoldStatus')).toHaveText('Activo');
  await expect(page.locator('#reminderLastRunResult')).toHaveText('Detenida por safety hold');
  await expect(page.locator('#reminderScannedAppointments')).toHaveText('6');
  await expect(page.locator('#reminderQueuedCount')).toHaveText('4');
  await expect(page.locator('#reminderSkippedCount')).toHaveText('2');
  await expect(page.locator('#reminderSentCount')).toHaveText('2');
  await expect(page.locator('#reminderFailedCount')).toHaveText('1');
  await expect(page.locator('#reminderAmbiguousCount')).toHaveText('1');
  await expect(page.getByText('Los envíos automáticos están detenidos por una revisión de seguridad.')).toBeVisible();
  await expect(page.getByText('Ana Confirmada')).toBeVisible();
  await expect(page.getByText('No puede asistir')).toBeVisible();
  await expect(page.getByText('Nombre operativo inválido')).toBeVisible();
  await expect(page.locator('#appointmentsConfirmedCount')).toHaveText('1');
  await expect(page.locator('#appointmentsAttentionCount')).toHaveText('3');
  await expect(page.locator('body')).not.toContainText('+549');

  await page.getByRole('button', { name: 'Requieren atención' }).click();
  await expect(page.getByText('Bea Ausente')).toBeVisible();
  await expect(page.getByText('Diana Envío Pendiente')).toBeVisible();
  await expect(page.getByText('Nombre operativo inválido')).toBeVisible();
  await expect(page.getByText('Revisar envío')).toBeVisible();
  await expect(page.getByText('Ana Confirmada')).toBeHidden();
  await expect(page.getByText('Carla Sin Respuesta')).toBeHidden();

  await page.getByRole('button', { name: 'Todos' }).click();
  await page.locator('#appointmentDayFilter').selectOption('today');
  await expect(page.getByText('Ana Confirmada')).toBeVisible();
  await expect(page.getByText('Carla Sin Respuesta')).toBeHidden();

  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole('link', { name: 'Turnos', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Los turnos que necesitan una mirada.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});

test('appointments dashboard shows a compact reminder status error without exposing provider details', async ({
  page,
}) => {
  const range = getDefaultAppointmentRange();
  const testNow = new Date(`${range.from}T09:00:00-03:00`);
  await page.clock.setFixedTime(testNow);

  await page.route('**/api/admin/appointments', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        appointments: [],
        contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
        generated_at: testNow.toISOString(),
        operations: { automation_enabled: true, safety_hold_active: false },
        range,
      }),
    });
  });
  await page.route('**/api/admin/reminders/status', async (route) => {
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({
        error: 'Proveedor falló para Ana +5491100000000 con payload raw_provider_payload',
      }),
    });
  });

  await page.goto('/admin/turnos/');

  await expect(page.locator('#reminderStatusBadge')).toHaveText('No pude consultar');
  await expect(page.getByRole('heading', { name: 'No pude consultar recordatorios' })).toBeVisible();
  await expect(page.getByText('La agenda sigue disponible.')).toBeVisible();
  await expect(page.locator('#refreshReminderStatusButton')).toBeVisible();
  await expect(page.locator('#reminderStatusBody')).toBeHidden();
  await expect(page.locator('#reminderSystemStatus')).toBeHidden();
  await expect(page.locator('body')).not.toContainText('+549');
  await expect(page.locator('body')).not.toContainText('raw_provider_payload');

  await page.setViewportSize({ width: 320, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});
