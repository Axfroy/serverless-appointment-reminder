import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  APPOINTMENTS_RPC_CONTRACT_VERSION,
  MAX_APPOINTMENTS_PER_RESPONSE,
  getDefaultAppointmentRange,
  parseAppointmentRange,
  projectAppointmentListResponse,
} from '../../src/utils/appointments.ts';
import { buildAppointmentSummaries } from '../../workers/whatsapp-reminders/src/operations/appointments.ts';
import { hashPhone } from '../../workers/whatsapp-reminders/src/db/phone-hash-identity.ts';

describe('appointments operations contract', () => {
  it('keeps read-only appointment operations independent from the reminder orchestration module', () => {
    const source = readFileSync(resolve('workers/whatsapp-reminders/src/operations/appointments.ts'), 'utf8');

    assert.doesNotMatch(source, /from ['"]\.\.\/reminders(?:\.ts)?['"]/);
    assert.doesNotMatch(source, /const ARGENTINA_UTC_OFFSET/);
    assert.match(source, /from ['"]\.\.\/db\/phone-hash-identity\.ts['"]/);
    assert.match(source, /from ['"]\.\.\/domain\/argentina-time\.ts['"]/);
    assert.match(source, /from ['"]\.\.\/domain\/calendar-fields\.ts['"]/);
  });

  it('validates bounded exclusive date ranges and derives an Argentina default', () => {
    assert.deepEqual(parseAppointmentRange({ from: '2026-06-08', to: '2026-06-09' }), {
      from: '2026-06-08',
      to: '2026-06-09',
    });
    assert.deepEqual(getDefaultAppointmentRange(new Date('2026-06-08T15:00:00.000Z')), {
      from: '2026-06-08',
      to: '2026-06-16',
    });
    assert.throws(() => parseAppointmentRange({ from: '2026-06-08', to: '2026-06-08' }));
    assert.throws(() => parseAppointmentRange({ from: '2026-06-08', to: '2026-07-10' }));
    assert.throws(() => parseAppointmentRange({ from: 'invalid', to: '2026-06-09' }));
  });

  it('projects the RPC response through a strict privacy allowlist', () => {
    const projected = projectAppointmentListResponse({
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
      operations: { automation_enabled: true, safety_hold_active: false, safety_hold_reason: 'internal' },
      range: { from: '2026-06-08', to: '2026-06-09', internal: true },
    });

    assert.deepEqual(projected, {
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
    assert.equal(JSON.stringify(projected).includes('+549'), false);
    assert.equal(JSON.stringify(projected).includes('internal'), false);
  });

  it('rejects malformed or unbounded RPC responses', () => {
    const validBase = {
      appointments: [],
      contract_version: APPOINTMENTS_RPC_CONTRACT_VERSION,
      generated_at: '2026-06-08T12:00:00.000Z',
      operations: { automation_enabled: true, safety_hold_active: false },
      range: { from: '2026-06-08', to: '2026-06-09' },
    };

    assert.throws(() =>
      projectAppointmentListResponse({
        ...validBase,
        appointments: [
          {
            delivery_status: 'unknown',
            integrity_status: 'ok',
            name: null,
            reply_status: 'none',
            requires_attention: false,
            stale_sending: false,
            start_at: '2026-06-08T13:00:00.000Z',
          },
        ],
      }),
    );
    assert.throws(() =>
      projectAppointmentListResponse({
        ...validBase,
        appointments: Array.from({ length: MAX_APPOINTMENTS_PER_RESPONSE + 1 }, () => ({})),
      }),
    );
    assert.throws(() =>
      projectAppointmentListResponse({
        ...validBase,
        generated_at: '2026-02-31T12:00:00.000Z',
      }),
    );
    assert.throws(() => projectAppointmentListResponse({ ...validBase, contract_version: 2 }));
    assert.throws(() => projectAppointmentListResponse(validBase, { from: '2026-06-09', to: '2026-06-10' }));
  });

  it('builds a minimal DTO and flags recipient changes conservatively', async () => {
    const pepper = 'appointments-phone-pepper';
    const currentPhoneHash = await hashPhone('+5491100000000', pepper);
    const oldPhoneHash = await hashPhone('+5491122334455', pepper);
    const appointments = await buildAppointmentSummaries({
      events: [
        {
          description: 'WA_PHONE: +54 9 11 0000-0000\nWA_NAME: Ana',
          id: 'event-confirmed',
          start: { dateTime: '2026-06-08T10:00:00-03:00' },
          summary: 'Contenido que no debe exponerse',
        },
        {
          description: 'WA_PHONE: +54 9 11 0000-0000\nWA_NAME: Bea',
          id: 'event-changed',
          start: { dateTime: '2026-06-08T11:00:00-03:00' },
        },
      ],
      messages: [
        {
          calendar_event_id: 'event-confirmed',
          event_start_at: '2026-06-08T13:00:00.000Z',
          id: 'reminder-confirmed',
          recipient_phone_hash: currentPhoneHash,
          status: 'delivered',
          updated_at: '2026-06-07T14:00:00.000Z',
        },
        {
          calendar_event_id: 'event-changed',
          event_start_at: '2026-06-08T14:00:00.000Z',
          id: 'reminder-old-phone',
          recipient_phone_hash: oldPhoneHash,
          status: 'sent',
          updated_at: '2026-06-07T14:00:00.000Z',
        },
      ],
      phoneHashPepper: pepper,
      replies: [
        {
          kind: 'confirmation',
          received_at: '2026-06-07T15:00:00.000Z',
          reminder_id: 'reminder-confirmed',
        },
        {
          kind: 'confirmation',
          received_at: '2026-06-07T15:05:00.000Z',
          reminder_id: 'reminder-old-phone',
        },
      ],
    });

    assert.deepEqual(appointments, [
      {
        delivery_status: 'delivered',
        integrity_status: 'ok',
        name: 'Ana',
        reply_status: 'confirmed',
        requires_attention: false,
        stale_sending: false,
        start_at: '2026-06-08T13:00:00.000Z',
      },
      {
        delivery_status: 'not_scheduled',
        integrity_status: 'recipient_changed',
        name: 'Bea',
        reply_status: 'none',
        requires_attention: true,
        stale_sending: false,
        start_at: '2026-06-08T14:00:00.000Z',
      },
    ]);
    const serialized = JSON.stringify(appointments);
    assert.equal(serialized.includes('+549'), false);
    assert.equal(serialized.includes('Contenido que no debe exponerse'), false);
    assert.equal(serialized.includes('description'), false);
    assert.equal(serialized.includes('summary'), false);
  });

  it('marks a sending reminder as stale without exposing operational identifiers', async () => {
    const pepper = 'appointments-phone-pepper';
    const phoneHash = await hashPhone('+5491100000000', pepper);
    const appointments = await buildAppointmentSummaries({
      events: [
        {
          description: 'WA_PHONE: +54 9 11 0000-0000\nWA_NAME: Ana',
          id: 'event-stale',
          start: { dateTime: '2026-06-09T10:00:00-03:00' },
        },
      ],
      messages: [
        {
          calendar_event_id: 'event-stale',
          event_start_at: '2026-06-09T13:00:00.000Z',
          id: 'reminder-stale',
          recipient_phone_hash: phoneHash,
          status: 'sending',
          updated_at: '2026-06-08T12:00:00.000Z',
        },
      ],
      now: new Date('2026-06-08T13:00:00.000Z'),
      phoneHashPepper: pepper,
      replies: [],
    });

    assert.deepEqual(appointments, [
      {
        delivery_status: 'sending',
        integrity_status: 'ok',
        name: 'Ana',
        reply_status: 'none',
        requires_attention: true,
        stale_sending: true,
        start_at: '2026-06-09T13:00:00.000Z',
      },
    ]);
    assert.equal(JSON.stringify(appointments).includes('reminder-stale'), false);
  });
});
