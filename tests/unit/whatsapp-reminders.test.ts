import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  buildYCloudTemplatePayload,
  canTransitionReminderStatus,
  classifyMetaSendFailure,
  classifyYCloudSendFailure,
  createOperationalLogEntry,
  createYCloudSignature,
  deriveAppointmentReplyStatus,
  type Env,
  extractReminderFields,
  formatWhatsAppCloudRecipient,
  formatYCloudPhone,
  getArgentinaDateWindow,
  getGoogleAccessToken,
  getQueueDelaySeconds,
  getRecognizedReply,
  getReminderOnlyPhone,
  getYCloudMessageReference,
  getInboundMessageReference,
  getProviderDeliveryStatus,
  handleFetch,
  inspectReminderFields,
  isAbsenceText,
  isConfirmationText,
  isOptOutText,
  isReminderAutomationEnabled,
  isReminderRetentionEnabled,
  listCalendarEvents,
  MAX_CALENDAR_EVENT_PAGES,
  MAX_WEBHOOK_BODY_BYTES,
  normalizeWhatsAppPhone,
  readWebhookBody,
  readWebhookPayload,
  sendQueuedReminder,
  verifyMetaSignature,
  verifyYCloudSignature,
} from '../../workers/whatsapp-reminders/src/reminders.ts';
import { isStaleSendingReminder } from '../../workers/whatsapp-reminders/src/domain/reminders.ts';
import {
  handleReminderQueueBatch,
  REMINDER_DLQ_NAME,
  REMINDER_QUEUE_NAME,
} from '../../workers/whatsapp-reminders/src/operations/queue.ts';
import {
  REMINDER_DISCOVERY_CRON,
  REMINDER_MAINTENANCE_CRON,
  REMINDER_RETENTION_CRON,
  runScheduledReminderJob,
} from '../../workers/whatsapp-reminders/src/operations/schedule.ts';
import {
  dateFromProviderIsoTimestamp,
  dateFromProviderUnixSeconds,
} from '../../workers/whatsapp-reminders/src/webhooks/timestamps.ts';

const UNIT_RECIPIENT_PHONE_HASH = 'kfiUMOEtQ17GTmeAjgU4DDuWReSgU70X9RdAB1N4MOU';
const UNIT_PHONE_HASH_PEPPER_FINGERPRINT = 'hnIxupsbW9rXG37V13w_KTtF_KKud4NhRwQGUtGw8ik';
const UNIT_QUEUE_PAYLOAD_HASH = 'ubitiM8N_HC3hnyyETwWn1luH-6K1kZqGPmR0b5qJW8';

function createYCloudWebhookEnv(run: () => Promise<unknown>): Env {
  return {
    GOOGLE_CALENDAR_ID: 'calendar@example.test',
    GOOGLE_PRIVATE_KEY: 'unused-test-key',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'service@example.test',
    PHONE_HASH_PEPPER: 'phone-pepper',
    REMINDER_QUEUE: {} as Queue<never>,
    REMINDERS_DB: {
      prepare: () =>
        ({
          bind: () => ({
            first: async () => null,
            run: async () => {
              const result = await run();
              return result && typeof result === 'object' && 'meta' in result ? result : { meta: { changes: 1 } };
            },
          }),
        }) as never,
    } as unknown as D1Database,
    WHATSAPP_PROVIDER: 'ycloud',
    WHATSAPP_TEMPLATE_NAME: 'recordatorio_turno_v1',
    YCLOUD_API_KEY: 'ycloud-api-key',
    YCLOUD_SENDER_PHONE: '+541100000000',
    YCLOUD_WEBHOOK_SECRET: 'ycloud-webhook-secret',
  };
}

function createPhoneHashIdentityDb(): D1Database {
  let storedValue = '';

  return {
    prepare: (query: string) =>
      ({
        bind: (...args: unknown[]) => ({
          first: async () => {
            if (!query.startsWith('SELECT value') || !storedValue) return null;
            return { value: storedValue };
          },
          run: async () => {
            if (query.includes('INSERT OR IGNORE') && !storedValue) {
              storedValue = String(args[1] ?? '');
            }
            return { meta: { changes: 1 } };
          },
        }),
      }) as never,
  } as unknown as D1Database;
}

async function createYCloudWebhookRequest(body: unknown): Promise<Request> {
  const rawBody = JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await createYCloudSignature(rawBody, 'ycloud-webhook-secret', timestamp);

  return new Request('https://worker.example.test/webhooks/ycloud', {
    body: rawBody,
    headers: {
      'Content-Type': 'application/json',
      'YCloud-Signature': signature,
    },
    method: 'POST',
  });
}

describe('whatsapp reminder helpers', () => {
  it('creates structured operational logs without patient data fields', () => {
    const entry = createOperationalLogEntry(
      'reminder.send.failed',
      {
        failure_code: 'http_403',
        provider: 'ycloud',
        reminder_id: 'reminder-1',
        result: 'safety_hold_created',
      },
      new Date('2026-06-21T13:00:00.000Z'),
    );

    assert.deepEqual(entry, {
      event: 'reminder.send.failed',
      failure_code: 'http_403',
      observed_at: '2026-06-21T13:00:00.000Z',
      provider: 'ycloud',
      reminder_id: 'reminder-1',
      result: 'safety_hold_created',
      schema_version: 1,
      service: 'appointment-reminders-whatsapp-reminders',
    });
    for (const forbiddenField of ['body', 'message', 'name', 'payload', 'phone']) {
      assert.equal(forbiddenField in entry, false);
    }
    assert.equal(
      'failure_code' in
        createOperationalLogEntry('reminder.webhook.delivery_updated', {
          failure_code: undefined,
        }),
      false,
    );
  });

  it('extracts required Calendar fields without consent metadata', () => {
    const fields = extractReminderFields(`
      WA_PHONE: +54 9 11 2233-4455
      WA_NAME: Valen
    `);

    assert.deepEqual(fields, {
      name: 'Valen',
      phone: '+5491122334455',
    });
  });

  it('ignores events without a valid WhatsApp phone or name', () => {
    assert.equal(extractReminderFields('WA_PHONE: 1122334455'), null);
    assert.equal(extractReminderFields('WA_NAME: Valen'), null);
  });

  it('accepts only bounded operational names and rejects ambiguous Calendar metadata', () => {
    const phone = 'WA_PHONE: +54 9 11 2233-4455\n';

    assert.equal(extractReminderFields(`${phone}WA_NAME: María José`)?.name, 'María José');
    assert.equal(extractReminderFields(`${phone}WA_NAME: Ana-María`)?.name, 'Ana-María');
    assert.equal(extractReminderFields(`${phone}WA_NAME: D'Angelo`)?.name, "D'Angelo");

    assert.equal(extractReminderFields(`${phone}WA_NAME: Motivo: ansiedad`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: Ana 123`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: ana@example.com`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: https://example.test`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: Esta entrada parece una oración completa`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: ${'A'.repeat(61)}`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: Ana\nWA_NAME: Bea`), null);
    assert.equal(extractReminderFields(`${phone}WA_NAME: Ana\nWA_PHONE: +54 9 11 0000-0000`), null);
  });

  it('reports only closed operational causes for rejected Calendar metadata', () => {
    assert.deepEqual(inspectReminderFields(undefined), {
      fields: null,
      issue: 'missing_whatsapp_data',
    });
    assert.deepEqual(inspectReminderFields('WA_PHONE: invalid\nWA_NAME: Ana'), {
      fields: null,
      issue: 'invalid_whatsapp_phone',
    });
    assert.deepEqual(inspectReminderFields('WA_PHONE: +54 9 11 2233-4455\nWA_NAME: Motivo: ansiedad'), {
      fields: null,
      issue: 'invalid_operational_name',
    });
    assert.deepEqual(inspectReminderFields('WA_PHONE: +54 9 11 2233-4455\nWA_NAME: Ana\nWA_NAME: Bea'), {
      fields: null,
      issue: 'duplicate_whatsapp_data',
    });
    assert.deepEqual(inspectReminderFields('WA_PHONE: +54 9 11 2233-4455\nWA_PHONE:\nWA_NAME: Ana'), {
      fields: null,
      issue: 'duplicate_whatsapp_data',
    });
    assert.deepEqual(inspectReminderFields('WA_PHONE: +54 9 11 2233-4455\nWA_NAME:\nWA_NAME: Ana'), {
      fields: null,
      issue: 'duplicate_whatsapp_data',
    });
  });

  it('normalizes Argentine WhatsApp phones conservatively', () => {
    assert.equal(normalizeWhatsAppPhone('+5491122334455'), '+5491122334455');
    assert.equal(normalizeWhatsAppPhone('+54 9 11 0000 0000'), '+5491100000000');
    assert.equal(normalizeWhatsAppPhone('541122334455'), '+5491122334455');
    assert.equal(normalizeWhatsAppPhone('+1 555 123 4567'), null);
  });

  it('formats Argentine recipients for WhatsApp Cloud API', () => {
    assert.equal(formatWhatsAppCloudRecipient('+54 9 11 0000 0000'), '541100000000');
    assert.equal(formatWhatsAppCloudRecipient('+5491122334455'), '541122334455');
    assert.equal(formatYCloudPhone('+54 9 11 0000 0000'), '+5491100000000');
    assert.equal(formatYCloudPhone('+5491122334455'), '+5491122334455');
  });

  it('builds the next-day Argentina calendar window', () => {
    const window = getArgentinaDateWindow(new Date('2026-05-25T13:00:00.000Z'));

    assert.equal(window.targetDate, '2026-05-26');
    assert.equal(window.timeMin, '2026-05-26T00:00:00-03:00');
    assert.equal(window.timeMax, '2026-05-27T00:00:00-03:00');
  });

  it('paginates Calendar events and refuses to truncate a response silently', async () => {
    const originalFetch = globalThis.fetch;
    const config = {
      googleCalendarId: 'calendar@example.test',
      googlePrivateKey: 'unused',
      googleServiceAccountEmail: 'service@example.test',
    };
    const window = {
      targetDate: '2026-06-08',
      timeMin: '2026-06-08T00:00:00-03:00',
      timeMax: '2026-06-09T00:00:00-03:00',
    };

    try {
      let successfulCalls = 0;
      globalThis.fetch = async () => {
        successfulCalls += 1;
        return new Response(
          JSON.stringify({
            items: [{ id: `event-${successfulCalls}`, start: { dateTime: '2026-06-08T10:00:00-03:00' } }],
            nextPageToken: successfulCalls === 1 ? 'page-2' : undefined,
          }),
          { status: 200 },
        );
      };

      const events = await listCalendarEvents(config, 'access-token', window);
      assert.deepEqual(
        events.map((event) => event.id),
        ['event-1', 'event-2'],
      );

      let overflowingCalls = 0;
      globalThis.fetch = async () => {
        overflowingCalls += 1;
        return new Response(
          JSON.stringify({
            items: [{ id: `event-${overflowingCalls}`, start: { dateTime: '2026-06-08T10:00:00-03:00' } }],
            nextPageToken: `page-${overflowingCalls + 1}`,
          }),
          { status: 200 },
        );
      };

      await assert.rejects(() => listCalendarEvents(config, 'access-token', window), /exceeded the safe page limit/);
      assert.equal(overflowingCalls, MAX_CALENDAR_EVENT_PAGES);

      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error: { message: 'calendar@example.test must remain private' } }), {
          status: 403,
        });
      await assert.rejects(
        () => listCalendarEvents(config, 'access-token', window),
        (error: unknown) => {
          assert.equal(error instanceof Error, true);
          assert.match((error as Error).message, /status 403/);
          assert.equal((error as Error).message.includes('calendar@example.test'), false);
          return true;
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('keeps Google OAuth provider details out of thrown errors', async () => {
    const originalFetch = globalThis.fetch;
    const keyPair = await crypto.subtle.generateKey(
      {
        hash: 'SHA-256',
        modulusLength: 1024,
        name: 'RSASSA-PKCS1-v1_5',
        publicExponent: new Uint8Array([1, 0, 1]),
      },
      true,
      ['sign', 'verify'],
    );
    const exportedKey = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
    const base64Key =
      Buffer.from(exportedKey)
        .toString('base64')
        .match(/.{1,64}/g)
        ?.join('\n') ?? '';

    try {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ error_description: 'service@example.test must remain private' }), {
          status: 401,
        });

      await assert.rejects(
        () =>
          getGoogleAccessToken({
            googleCalendarId: 'calendar@example.test',
            googlePrivateKey: `-----BEGIN PRIVATE KEY-----\n${base64Key}\n-----END PRIVATE KEY-----`,
            googleServiceAccountEmail: 'service@example.test',
          }),
        (error: unknown) => {
          assert.equal(error instanceof Error, true);
          assert.match((error as Error).message, /status 401/);
          assert.equal((error as Error).message.includes('service@example.test'), false);
          return true;
        },
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('spaces queued messages by the configured base delay', () => {
    const originalRandom = Math.random;
    Math.random = () => 0;

    try {
      assert.equal(getQueueDelaySeconds(0, 30_000, 5_000), 0);
      assert.equal(getQueueDelaySeconds(1, 30_000, 5_000), 30);
      assert.equal(getQueueDelaySeconds(2, 30_000, 5_000), 60);
    } finally {
      Math.random = originalRandom;
    }
  });

  it('keeps reminder automation disabled unless explicitly enabled', () => {
    assert.equal(isReminderAutomationEnabled({}), false);
    assert.equal(isReminderAutomationEnabled({ REMINDER_AUTOMATION_ENABLED: 'false' }), false);
    assert.equal(isReminderAutomationEnabled({ REMINDER_AUTOMATION_ENABLED: 'TRUE' }), true);
    assert.equal(isReminderRetentionEnabled({}), false);
    assert.equal(isReminderRetentionEnabled({ REMINDER_RETENTION_ENABLED: 'false' }), false);
    assert.equal(isReminderRetentionEnabled({ REMINDER_RETENTION_ENABLED: 'TRUE' }), true);
  });

  it('derives stale sending conservatively at the exact policy boundary', () => {
    const now = new Date('2026-06-08T13:00:00.000Z');

    assert.equal(isStaleSendingReminder('sending', '2026-06-08T12:30:00.000Z', now), true);
    assert.equal(isStaleSendingReminder('sending', '2026-06-08T12:30:00.001Z', now), false);
    assert.equal(isStaleSendingReminder('sent', '2026-06-08T12:00:00.000Z', now), false);
    assert.equal(isStaleSendingReminder('sending', 'invalid', now), false);
  });

  it('preserves delayed provider timestamps but clamps invalid or future values to receipt time', () => {
    const receivedAt = new Date('2026-06-08T13:00:00.000Z');

    assert.equal(
      dateFromProviderIsoTimestamp('2026-06-08T12:00:00.000Z', receivedAt).toISOString(),
      '2026-06-08T12:00:00.000Z',
    );
    assert.equal(dateFromProviderIsoTimestamp('2099-01-01T00:00:00.000Z', receivedAt), receivedAt);
    assert.equal(dateFromProviderIsoTimestamp('invalid', receivedAt), receivedAt);
    assert.equal(
      dateFromProviderUnixSeconds(String(Date.parse('2026-06-08T12:00:00.000Z') / 1000), receivedAt).toISOString(),
      '2026-06-08T12:00:00.000Z',
    );
    assert.equal(
      dateFromProviderUnixSeconds(String(Date.parse('2099-01-01T00:00:00.000Z') / 1000), receivedAt),
      receivedAt,
    );
    assert.equal(dateFromProviderUnixSeconds(undefined, receivedAt), receivedAt);
  });

  it('routes only known cron triggers to maintenance and discovery', async () => {
    const calls: string[] = [];
    const env = createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } }));
    const scheduledAt = new Date('2026-06-08T13:00:00.000Z');
    const dependencies = {
      discover: async () => {
        calls.push('discover');
      },
      maintain: async () => {
        calls.push('maintain');
        return { staleSendingCount: 0 };
      },
      purge: async () => {
        calls.push('purge');
        return { deletedIncidents: 0, deletedMessages: 0, deletedReplies: 0, deletedRuns: 0 };
      },
    };

    await runScheduledReminderJob(env, REMINDER_MAINTENANCE_CRON, scheduledAt, dependencies);
    await runScheduledReminderJob(env, REMINDER_RETENTION_CRON, scheduledAt, dependencies);
    await runScheduledReminderJob(env, REMINDER_DISCOVERY_CRON, scheduledAt, dependencies);
    await runScheduledReminderJob(env, 'unknown cron', scheduledAt, dependencies);
    env.REMINDER_RETENTION_ENABLED = 'true';
    await runScheduledReminderJob(env, REMINDER_RETENTION_CRON, scheduledAt, dependencies);

    assert.deepEqual(calls, ['maintain', 'discover', 'purge']);
  });

  it('keeps scheduled job and Queue routing names aligned with Wrangler configuration', () => {
    const config = readFileSync(resolve('workers/whatsapp-reminders/wrangler.jsonc'), 'utf8');

    assert.equal(config.includes(JSON.stringify(REMINDER_DISCOVERY_CRON)), true);
    assert.equal(config.includes(JSON.stringify(REMINDER_MAINTENANCE_CRON)), true);
    assert.equal(config.includes(JSON.stringify(REMINDER_RETENTION_CRON)), true);
    assert.equal(config.includes(JSON.stringify(REMINDER_QUEUE_NAME)), true);
    assert.equal(config.includes(JSON.stringify(REMINDER_DLQ_NAME)), true);
    assert.equal(config.includes('appointment-reminders-whatsapp-reminders-quarantine-failures'), false);
  });

  it('routes the primary Queue to sending and the DLQ only to quarantine', async () => {
    const calls: string[] = [];
    const env = createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } }));
    const body = {
      calendar_event_id: 'event-1',
      date_label: 'lunes 08-06',
      event_start_at: '2026-06-08T13:00:00.000Z',
      recipient_name: 'Test',
      recipient_phone: '+5491100000000',
      reminder_id: 'reminder-1',
      template_language: 'es_AR',
      template_name: 'recordatorio_turno_v1',
      time_label: '10:00',
    };
    const dependencies = {
      quarantine: async () => {
        calls.push('quarantine');
      },
      send: async () => {
        calls.push('send');
      },
    };

    await handleReminderQueueBatch({ messages: [{ body }] as never, queue: REMINDER_QUEUE_NAME }, env, dependencies);
    await handleReminderQueueBatch({ messages: [{ body }] as never, queue: REMINDER_DLQ_NAME }, env, dependencies);
    await assert.rejects(
      () => handleReminderQueueBatch({ messages: [{ body }] as never, queue: 'unknown' }, env, dependencies),
      /Unsupported reminder queue/,
    );

    assert.deepEqual(calls, ['send', 'quarantine']);
  });

  it('rejects malformed Queue payloads before sending or quarantining their contents', async () => {
    const calls: string[] = [];
    let safetyHolds = 0;
    const env = createYCloudWebhookEnv(async () => {
      safetyHolds += 1;
      return { meta: { changes: 1 } };
    });
    const dependencies = {
      quarantine: async () => {
        calls.push('quarantine');
      },
      send: async () => {
        calls.push('send');
      },
    };
    const malformed = { reminder_id: 'reminder-1' };

    await assert.rejects(
      () =>
        handleReminderQueueBatch(
          { messages: [{ body: malformed }] as never, queue: REMINDER_QUEUE_NAME },
          env,
          dependencies,
        ),
      /Invalid reminder Queue payload/u,
    );
    await handleReminderQueueBatch(
      { messages: [{ body: malformed }] as never, queue: REMINDER_DLQ_NAME },
      env,
      dependencies,
    );

    assert.deepEqual(calls, []);
    assert.equal(safetyHolds, 2);
  });

  it('normalizes the controlled deployment phone allowlist', () => {
    assert.equal(getReminderOnlyPhone({}), null);
    assert.equal(getReminderOnlyPhone({ REMINDER_ONLY_PHONE: '+54 9 11 0000 0000' }), '+5491100000000');
    assert.throws(() => getReminderOnlyPhone({ REMINDER_ONLY_PHONE: 'invalid' }));
  });

  it('classifies rate limits, template failures, and quality problems as fatal', () => {
    assert.equal(classifyMetaSendFailure(429, null).fatal, true);
    assert.equal(
      classifyMetaSendFailure(400, { error: { code: 132001, message: 'Template does not exist' } }).fatal,
      true,
    );
    assert.equal(
      classifyMetaSendFailure(400, { error: { code: 131026, message: 'Message undeliverable' } }).fatal,
      false,
    );
  });

  it('classifies YCloud authentication and template errors as fatal', () => {
    assert.equal(classifyYCloudSendFailure(401, null).fatal, true);
    assert.equal(classifyYCloudSendFailure(400, { errorMessage: 'Template is paused' }).fatal, true);
    assert.equal(classifyYCloudSendFailure(400, { whatsappApiError: { code: 132001 } }).fatal, true);
    assert.equal(classifyYCloudSendFailure(400, { errorMessage: 'Recipient is unsubscribed' }).fatal, false);
  });

  it('keeps persisted provider failure messages free of provider-supplied details', () => {
    const meta = classifyMetaSendFailure(400, {
      error: { code: 132001, message: 'Template for María +5491122334455 does not exist' },
    });
    const ycloud = classifyYCloudSendFailure(400, {
      errorMessage: 'Template for María +5491122334455 is paused',
    });

    assert.equal(meta.message, 'Meta WhatsApp send failure (code 132001, HTTP 400).');
    assert.equal(ycloud.message, 'YCloud WhatsApp send failure (code http_400, HTTP 400).');
    assert.equal(meta.message.includes('María'), false);
    assert.equal(ycloud.message.includes('+5491122334455'), false);
    assert.equal(classifyYCloudSendFailure(400, { errorCode: 'patient-5491122334455' }).code, 'http_400');
  });

  it('allows only monotonic or explicitly terminal reminder status transitions', () => {
    assert.equal(canTransitionReminderStatus('queued', 'sending'), true);
    assert.equal(canTransitionReminderStatus('sending', 'sent'), true);
    assert.equal(canTransitionReminderStatus('sent', 'delivered'), true);
    assert.equal(canTransitionReminderStatus('delivered', 'read'), true);
    assert.equal(canTransitionReminderStatus('sent', 'failed'), true);
    assert.equal(canTransitionReminderStatus('queued', 'skipped'), true);
    assert.equal(canTransitionReminderStatus('delivered', 'sent'), false);
    assert.equal(canTransitionReminderStatus('read', 'delivered'), false);
    assert.equal(canTransitionReminderStatus('failed', 'sent'), false);
    assert.equal(canTransitionReminderStatus('skipped', 'sending'), false);
  });

  it('maps only provider delivery states shared by Meta and YCloud', () => {
    assert.equal(getProviderDeliveryStatus('sent'), 'sent');
    assert.equal(getProviderDeliveryStatus('delivered'), 'delivered');
    assert.equal(getProviderDeliveryStatus('read'), 'read');
    assert.equal(getProviderDeliveryStatus('failed'), 'failed');
    assert.equal(getProviderDeliveryStatus('sending'), null);
    assert.equal(getProviderDeliveryStatus(undefined), null);
  });

  it('builds a YCloud template payload with safety filters and canonical button payloads', () => {
    const payload = buildYCloudTemplatePayload('+54 9 11 0000-0000', {
      calendar_event_id: 'calendar-event',
      date_label: 'jueves 04-06',
      event_start_at: '2026-06-04T19:00:00-03:00',
      recipient_name: 'Test nombre',
      recipient_phone: '+54 9 11 0000-0000',
      reminder_id: 'reminder-123',
      template_language: 'es_AR',
      template_name: 'recordatorio_turno_v1',
      time_label: '19:00',
    });

    assert.deepEqual(payload, {
      externalId: 'reminder-123',
      filterBlocked: true,
      filterUnsubscribed: true,
      from: '+5491100000000',
      template: {
        components: [
          {
            parameters: [
              { text: 'Test nombre', type: 'text' },
              { text: 'jueves 04-06', type: 'text' },
              { text: '19:00', type: 'text' },
            ],
            type: 'body',
          },
          {
            index: 0,
            parameters: [{ payload: 'CONFIRMO', type: 'payload' }],
            sub_type: 'quick_reply',
            type: 'button',
          },
          {
            index: 1,
            parameters: [{ payload: 'NO_PUEDO_ASISTIR', type: 'payload' }],
            sub_type: 'quick_reply',
            type: 'button',
          },
        ],
        language: { code: 'es_AR', policy: 'deterministic' },
        name: 'recordatorio_turno_v1',
      },
      to: '+5491100000000',
      type: 'template',
    });
  });

  it('validates YCloud signatures and rejects invalid or stale timestamps', async () => {
    const body = '{"type":"whatsapp.message.updated"}';
    const secret = 'test-signing-secret';
    const now = 1_780_000_000;
    const signature = `t=${now},s=${createHmac('sha256', secret).update(`${now}.${body}`).digest('hex')}`;

    assert.equal(await createYCloudSignature(body, secret, now), signature);
    assert.equal(await verifyYCloudSignature(body, signature, secret, now), true);
    assert.equal(await verifyYCloudSignature(`${body} `, signature, secret, now), false);
    assert.equal(await verifyYCloudSignature(body, signature, secret, now + 301), false);
    assert.equal(await verifyYCloudSignature(body, `${signature},s=duplicate`, secret, now), false);
    assert.equal(await verifyYCloudSignature(body, `${signature},unexpected=value`, secret, now), false);
    assert.equal(await verifyYCloudSignature(body, `t=${now},s=not-hex`, secret, now), false);
  });

  it('verifies YCloud signatures against the exact request bytes', async () => {
    const body = '{"type":"ignored"}';
    const encodedBody = new TextEncoder().encode(body);
    const rawBody = new Uint8Array(encodedBody.byteLength + 3);
    rawBody.set([0xef, 0xbb, 0xbf]);
    rawBody.set(encodedBody, 3);
    const secret = 'test-signing-secret';
    const now = 1_780_000_000;
    const signedPayload = new Uint8Array(new TextEncoder().encode(`${now}.`).byteLength + rawBody.byteLength);
    signedPayload.set(new TextEncoder().encode(`${now}.`));
    signedPayload.set(rawBody, new TextEncoder().encode(`${now}.`).byteLength);
    const signature = `t=${now},s=${createHmac('sha256', secret).update(signedPayload).digest('hex')}`;
    const payload = await readWebhookPayload(
      new Request('https://worker.example.test/webhooks/ycloud', { body: rawBody, method: 'POST' }),
    );

    assert.ok(payload);
    assert.equal(payload.text, body);
    assert.equal(await verifyYCloudSignature(payload.bytes, signature, secret, now), true);
    assert.equal(await verifyYCloudSignature(payload.text, signature, secret, now), false);
  });

  it('validates Meta signatures and rejects malformed or mismatched digests', async () => {
    const body = '{"entry":[]}';
    const secret = 'meta-app-secret';
    const signature = createHmac('sha256', secret).update(body).digest('hex');
    const request = new Request('https://worker.example.test/webhooks/meta', {
      headers: { 'X-Hub-Signature-256': `sha256=${signature}` },
    });

    assert.equal(await verifyMetaSignature(request, secret, body), true);
    assert.equal(await verifyMetaSignature(request, secret, `${body} `), false);
    assert.equal(
      await verifyMetaSignature(
        new Request(request.url, { headers: { 'X-Hub-Signature-256': 'sha256=not-hex' } }),
        secret,
        body,
      ),
      false,
    );
  });

  it('enforces webhook limits using UTF-8 bytes and declared content length', async () => {
    const boundaryBody = 'x'.repeat(MAX_WEBHOOK_BODY_BYTES);
    assert.equal(
      await readWebhookBody(
        new Request('https://worker.example.test/webhooks/ycloud', {
          body: boundaryBody,
          method: 'POST',
        }),
      ),
      boundaryBody,
    );
    assert.equal(
      await readWebhookBody(
        new Request('https://worker.example.test/webhooks/ycloud', {
          body: 'ok',
          headers: { 'Content-Length': String(MAX_WEBHOOK_BODY_BYTES + 1) },
          method: 'POST',
        }),
      ),
      null,
    );
    assert.equal(
      await readWebhookBody(
        new Request('https://worker.example.test/webhooks/ycloud', {
          body: 'á'.repeat(MAX_WEBHOOK_BODY_BYTES / 2 + 1),
          method: 'POST',
        }),
      ),
      null,
    );
  });

  it('prefers YCloud externalId and falls back to wamid or provider id', () => {
    assert.deepEqual(getYCloudMessageReference({ externalId: 'reminder-1', id: 'ycloud-1', wamid: 'wamid-1' }), {
      previousProviderMessageId: 'ycloud-1',
      providerMessageId: 'wamid-1',
      reminderId: 'reminder-1',
    });
    assert.deepEqual(getYCloudMessageReference({ id: 'ycloud-2' }), {
      providerMessageId: 'ycloud-2',
      reminderId: undefined,
    });
  });

  it('recognizes only canonical operational replies and discards free text', () => {
    assert.equal(isOptOutText('BAJA'), true);
    assert.equal(isOptOutText('baja'), true);
    assert.equal(isOptOutText('no puedo'), false);
    assert.equal(isAbsenceText('No puedo asistir'), true);
    assert.equal(isAbsenceText('NO_PUEDO_ASISTIR'), true);
    assert.equal(isConfirmationText('Confirmo'), true);
    assert.equal(isConfirmationText('👍'), false);
    assert.equal(isConfirmationText('OK'), false);
    assert.equal(isConfirmationText('confirmado'), false);
    assert.deepEqual(getRecognizedReply('Confirmo'), { canonicalText: 'CONFIRMO', kind: 'confirmation' });
    assert.deepEqual(getRecognizedReply('No puedo asistir'), {
      canonicalText: 'NO_PUEDO_ASISTIR',
      kind: 'absence',
    });
    assert.deepEqual(getRecognizedReply('SALIR'), { canonicalText: 'BAJA', kind: 'opt_out' });
    assert.equal(getRecognizedReply('Hola, necesito cambiar el turno'), null);
  });

  it('extracts inbound and referenced provider message ids without inference', () => {
    assert.deepEqual(
      getInboundMessageReference({
        context: { message_id: 'outbound-1' },
        id: 'provider-inbound-fallback',
        wamid: 'inbound-1',
      }),
      {
        inboundMessageId: 'inbound-1',
        referencedMessageId: 'outbound-1',
      },
    );
    assert.deepEqual(getInboundMessageReference({ id: 'inbound-2' }), {
      inboundMessageId: 'inbound-2',
      referencedMessageId: undefined,
    });
    assert.deepEqual(getInboundMessageReference({ context: { id: 'meta-outbound-1' }, id: 'inbound-meta-1' }), {
      inboundMessageId: 'inbound-meta-1',
      referencedMessageId: 'meta-outbound-1',
    });
  });

  it('derives reply precedence conservatively for the future appointments dashboard', () => {
    assert.equal(deriveAppointmentReplyStatus([]), 'none');
    assert.equal(
      deriveAppointmentReplyStatus([
        { kind: 'confirmation', receivedAt: '2026-06-07T12:00:00.000Z' },
        { kind: 'absence', receivedAt: '2026-06-07T13:00:00.000Z' },
      ]),
      'absence',
    );
    assert.equal(
      deriveAppointmentReplyStatus([
        { kind: 'confirmation', receivedAt: '2026-06-07T13:00:00.000Z' },
        { kind: 'absence', receivedAt: '2026-06-07T12:00:00.000Z' },
      ]),
      'review_required',
    );
    assert.equal(
      deriveAppointmentReplyStatus([
        { kind: 'opt_out', receivedAt: '2026-06-07T11:00:00.000Z' },
        { kind: 'confirmation', receivedAt: '2026-06-07T12:00:00.000Z' },
      ]),
      'confirmed',
    );
  });

  it('rejects oversized webhook payloads before reading provider configuration', async () => {
    const response = await handleFetch(
      new Request('https://worker.example.test/webhooks/ycloud', {
        body: 'x'.repeat(MAX_WEBHOOK_BODY_BYTES + 1),
        method: 'POST',
      }),
      {} as Env,
    );

    assert.equal(response.status, 413);
  });

  it('does not expose the administrative RPC through a public Worker route', async () => {
    const response = await handleFetch(new Request('https://worker.example.test/appointments'), {} as Env);

    assert.equal(response.status, 404);
  });

  it('protects the manual reminder discovery test route behind a secret and test phone restriction', async () => {
    const path = 'https://worker.example.test/ops/reminders/test-discovery';
    const missingTokenResponse = await handleFetch(new Request(path, { method: 'POST' }), {
      REMINDER_TEST_TRIGGER_TOKEN: 'trigger-token',
      REMINDER_QUEUE: {} as Queue<never>,
    } as Env);

    assert.equal(missingTokenResponse.status, 404);

    const missingPhoneResponse = await handleFetch(
      new Request(path, {
        headers: { 'X-Appointment-Reminders-Operations-Token': 'trigger-token' },
        method: 'POST',
      }),
      {
        REMINDER_TEST_TRIGGER_TOKEN: 'trigger-token',
        REMINDER_QUEUE: {} as Queue<never>,
      } as Env,
    );

    assert.equal(missingPhoneResponse.status, 409);

    const waitUntilCalls: Promise<unknown>[] = [];
    const acceptedResponse = await handleFetch(
      new Request(path, {
        headers: {
          'X-Appointment-Reminders-Operations-Token': 'trigger-token',
          'X-Appointment-Reminders-Test-Scheduled-At': new Date(Date.now() + 60_000).toISOString(),
        },
        method: 'POST',
      }),
      {
        REMINDER_AUTOMATION_ENABLED: 'false',
        REMINDER_ONLY_PHONE: '+5491100000000',
        REMINDER_TEST_TRIGGER_TOKEN: 'trigger-token',
        REMINDER_QUEUE: {} as Queue<never>,
      } as Env,
      {
        waitUntil: (promise) => {
          waitUntilCalls.push(promise);
        },
      } as ExecutionContext,
    );

    assert.equal(acceptedResponse.status, 200);
    assert.equal(waitUntilCalls.length, 1);
    const acceptedBody = (await acceptedResponse.json()) as {
      accepted?: boolean;
      restricted_to_test_phone?: boolean;
      scheduled_at?: string;
    };
    assert.equal(acceptedBody.accepted, true);
    assert.equal(acceptedBody.restricted_to_test_phone, true);
    assert.equal(typeof acceptedBody.scheduled_at, 'string');
    await Promise.all(waitUntilCalls);

    const invalidScheduleResponse = await handleFetch(
      new Request(path, {
        headers: {
          'X-Appointment-Reminders-Operations-Token': 'trigger-token',
          'X-Appointment-Reminders-Test-Scheduled-At': 'not-a-date',
        },
        method: 'POST',
      }),
      {
        REMINDER_ONLY_PHONE: '+5491100000000',
        REMINDER_TEST_TRIGGER_TOKEN: 'trigger-token',
        REMINDER_QUEUE: {} as Queue<never>,
      } as Env,
    );

    assert.equal(invalidScheduleResponse.status, 400);
  });

  it('reports automation and retention gates without exposing configuration secrets', async () => {
    const remindersDb = createPhoneHashIdentityDb();
    const missingBootstrapResponse = await handleFetch(new Request('https://worker.example.test/health'), {
      PHONE_HASH_PEPPER: 'phone-pepper',
      REMINDER_QUEUE: {} as Queue<never>,
      REMINDERS_DB: remindersDb,
      WHATSAPP_PROVIDER: 'ycloud',
    });
    assert.equal(missingBootstrapResponse.status, 503);

    const unauthorizedBootstrapResponse = await handleFetch(new Request('https://worker.example.test/health'), {
      PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN: 'bootstrap-token',
      PHONE_HASH_PEPPER: 'phone-pepper',
      REMINDER_QUEUE: {} as Queue<never>,
      REMINDERS_DB: remindersDb,
      WHATSAPP_PROVIDER: 'ycloud',
    });
    assert.equal(unauthorizedBootstrapResponse.status, 503);

    const invalidBootstrapResponse = await handleFetch(
      new Request('https://worker.example.test/health', {
        headers: { 'X-Appointment-Reminders-Phone-Hash-Bootstrap': 'wrong-token' },
      }),
      {
        PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN: 'bootstrap-token',
        PHONE_HASH_PEPPER: 'phone-pepper',
        REMINDER_QUEUE: {} as Queue<never>,
        REMINDERS_DB: remindersDb,
        WHATSAPP_PROVIDER: 'ycloud',
      },
    );
    assert.equal(invalidBootstrapResponse.status, 503);

    const response = await handleFetch(
      new Request('https://worker.example.test/health', {
        headers: { 'X-Appointment-Reminders-Phone-Hash-Bootstrap': 'bootstrap-token' },
      }),
      {
        PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN: 'bootstrap-token',
        PHONE_HASH_PEPPER: 'phone-pepper',
        REMINDER_AUTOMATION_ENABLED: 'false',
        REMINDER_ONLY_PHONE: '+5491100000000',
        REMINDER_QUEUE: {} as Queue<never>,
        REMINDER_RETENTION_ENABLED: 'true',
        REMINDERS_DB: remindersDb,
        WHATSAPP_PROVIDER: 'ycloud',
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      automation_enabled: false,
      ok: true,
      phone_hash_identity_ok: true,
      provider: 'ycloud',
      retention_enabled: true,
      restricted_to_test_phone: true,
    });

    const mismatchResponse = await handleFetch(new Request('https://worker.example.test/health'), {
      PHONE_HASH_PEPPER: 'rotated-pepper',
      REMINDER_AUTOMATION_ENABLED: 'false',
      REMINDER_QUEUE: {} as Queue<never>,
      REMINDERS_DB: remindersDb,
      WHATSAPP_PROVIDER: 'ycloud',
    });
    assert.equal(mismatchResponse.status, 503);
    assert.deepEqual(await mismatchResponse.json(), {
      automation_enabled: false,
      ok: false,
      phone_hash_identity_ok: false,
      provider: 'ycloud',
      retention_enabled: false,
      restricted_to_test_phone: false,
    });
  });

  it('waits for YCloud webhook persistence before acknowledging receipt', async () => {
    let markPersisted: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const persisted = new Promise<void>((resolve) => {
      markPersisted = resolve;
    });
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const env = createYCloudWebhookEnv(async () => {
      markStarted?.();
      await persisted;
      return { success: true };
    });
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-1',
        status: 'delivered',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-1',
      },
    });
    let settled = false;
    const responsePromise = handleFetch(request, env, {} as ExecutionContext).then((response) => {
      settled = true;
      return response;
    });

    await started;
    assert.equal(settled, false);
    markPersisted?.();

    const response = await responsePromise;
    assert.equal(response.status, 200);
  });

  it('persists signed YCloud delivery updates without Calendar or sending configuration', async () => {
    let writes = 0;
    const env = createYCloudWebhookEnv(async () => {
      writes += 1;
      return { meta: { changes: 1 } };
    });
    env.GOOGLE_CALENDAR_ID = undefined;
    env.GOOGLE_PRIVATE_KEY = undefined;
    env.GOOGLE_SERVICE_ACCOUNT_EMAIL = undefined;
    env.PHONE_HASH_PEPPER = undefined;
    env.WHATSAPP_TEMPLATE_NAME = undefined;
    env.YCLOUD_API_KEY = undefined;
    env.YCLOUD_SENDER_PHONE = undefined;
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-1',
        status: 'delivered',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-1',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(writes, 1);
  });

  it('ignores signed YCloud delivery updates for a different declared sender', async () => {
    let writes = 0;
    const env = createYCloudWebhookEnv(async () => {
      writes += 1;
      return { meta: { changes: 1 } };
    });
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-1',
        from: '+541199999999',
        status: 'delivered',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-1',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(writes, 0);
  });

  it('does not acknowledge a YCloud webhook when persistence fails', async () => {
    const env = createYCloudWebhookEnv(async () => {
      throw new Error('D1 unavailable');
    });
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-1',
        status: 'delivered',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-1',
      },
    });

    await assert.rejects(() => handleFetch(request, env, {} as ExecutionContext), /D1 unavailable/);
  });

  it('rejects incomplete YCloud inbound events without persisting a reply', async () => {
    let writes = 0;
    const env = createYCloudWebhookEnv(async () => {
      writes += 1;
      return { meta: { changes: 1 } };
    });
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.inbound_message.received',
      whatsappInboundMessage: {
        from: '541100000000',
        id: 'inbound-1',
        text: { body: 'CONFIRMO' },
        type: 'text',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(writes, 0);
  });

  it('falls back from an unmatched YCloud provider id to externalId without exposing a public lookup', async () => {
    const queries: string[] = [];
    const env = createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } }));
    env.REMINDERS_DB = {
      prepare: (query: string) => {
        queries.push(query);
        return {
          bind: () => ({
            first: async () => null,
            run: async () => ({
              meta: { changes: query.includes('WHERE meta_message_id = ?') ? 0 : 1 },
            }),
          }),
        } as never;
      },
    } as unknown as D1Database;
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-1',
        status: 'delivered',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-1',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(queries.length, 3);
    assert.match(queries[0], /WHERE meta_message_id = \?/);
    assert.match(queries[1], /SELECT id FROM reminder_messages WHERE meta_message_id = \?/);
    assert.match(queries[2], /WHERE id = \?/);
    assert.match(queries[2], /meta_message_id IS NULL OR meta_message_id = \?/);
  });

  it('does not fall back to externalId when the provider id already belongs to a reminder', async () => {
    const queries: string[] = [];
    const env = createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } }));
    env.REMINDERS_DB = {
      prepare: (query: string) => {
        queries.push(query);
        return {
          bind: () => ({
            first: async () => (query.startsWith('SELECT id') ? { id: 'reminder-correct' } : null),
            run: async () => ({ meta: { changes: 0 } }),
          }),
        } as never;
      },
    } as unknown as D1Database;
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        externalId: 'reminder-wrong',
        status: 'sent',
        updateTime: new Date().toISOString(),
        wamid: 'wamid-correct',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(queries.length, 2);
    assert.match(queries[0], /WHERE meta_message_id = \?/);
    assert.match(queries[1], /SELECT id FROM reminder_messages WHERE meta_message_id = \?/);
  });

  it('does not create a safety hold for an uncorrelated fatal YCloud event', async () => {
    let safetyHolds = 0;
    const env = createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } }));
    env.REMINDERS_DB = {
      prepare: (query: string) =>
        ({
          bind: () => ({
            first: async () => null,
            run: async () => {
              if (query.includes('INSERT OR IGNORE INTO reminder_safety_holds')) {
                safetyHolds += 1;
              }
              return { meta: { changes: 0 } };
            },
          }),
        }) as never,
    } as unknown as D1Database;
    const request = await createYCloudWebhookRequest({
      type: 'whatsapp.message.updated',
      whatsappMessage: {
        errorMessage: 'Template is paused',
        externalId: 'unknown-reminder',
        status: 'failed',
        updateTime: new Date().toISOString(),
        wamid: 'unknown-wamid',
      },
    });

    const response = await handleFetch(request, env, {} as ExecutionContext);

    assert.equal(response.status, 200);
    assert.equal(safetyHolds, 0);
  });

  it('keeps a provider-confirmed message out of failed when local confirmation persistence fails', async () => {
    const originalFetch = globalThis.fetch;
    const statusUpdates: unknown[][] = [];
    let safetyHolds = 0;
    let messageUpdateCount = 0;
    const db = {
      prepare: (query: string) =>
        ({
          bind: (...args: unknown[]) => ({
            first: async () => {
              if (query.includes('RETURNING status')) return { status: 'sending' };
              if (query.includes('SELECT value FROM reminder_integrity_settings')) {
                return { value: UNIT_PHONE_HASH_PEPPER_FINGERPRINT };
              }
              if (query.includes('FROM reminder_messages')) {
                return {
                  calendar_event_id: 'event-1',
                  event_start_at: '2026-06-08T13:00:00.000Z',
                  id: 'reminder-1',
                  queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                  recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                  status: 'queued',
                  template_language: 'es_AR',
                  template_name: 'recordatorio_turno_v1',
                };
              }
              return null;
            },
            run: async () => {
              if (query.includes('UPDATE reminder_messages')) {
                messageUpdateCount += 1;
                statusUpdates.push(args);
                if (messageUpdateCount === 1) {
                  throw new Error('D1 confirmation write failed');
                }
              }
              if (query.includes('INSERT OR IGNORE INTO reminder_safety_holds')) {
                safetyHolds += 1;
              }
              return { meta: { changes: 1 } };
            },
          }),
        }) as never,
    } as unknown as D1Database;
    const env = {
      ...createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } })),
      REMINDER_AUTOMATION_ENABLED: 'true',
      REMINDERS_DB: db,
    };
    const message = {
      calendar_event_id: 'event-1',
      date_label: 'lunes 08-06',
      event_start_at: '2026-06-08T13:00:00.000Z',
      recipient_name: 'Test',
      recipient_phone: '+5491100000000',
      reminder_id: 'reminder-1',
      template_language: 'es_AR',
      template_name: 'recordatorio_turno_v1',
      time_label: '10:00',
    };
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ id: 'ycloud-message-1', wamid: 'wamid-1' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });

    try {
      await assert.rejects(() => sendQueuedReminder(env, message), /D1 confirmation write failed/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(statusUpdates.length, 1);
    assert.equal(
      statusUpdates.some((args) => args[0] === 'failed'),
      false,
    );
    assert.equal(safetyHolds, 1);
  });

  it('does not send when another consumer already claimed the queued reminder', async () => {
    const originalFetch = globalThis.fetch;
    const queries: string[] = [];
    let fetchCalls = 0;
    const db = {
      prepare: (query: string) => {
        queries.push(query);
        return {
          bind: () => ({
            first: async () => {
              if (query.includes('RETURNING status')) return null;
              if (query.includes('SELECT value FROM reminder_integrity_settings')) {
                return { value: UNIT_PHONE_HASH_PEPPER_FINGERPRINT };
              }
              if (query.includes('FROM reminder_messages')) {
                return {
                  calendar_event_id: 'event-1',
                  event_start_at: '2026-06-08T13:00:00.000Z',
                  id: 'reminder-1',
                  meta_message_id: null,
                  queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                  recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                  status: 'queued',
                  template_language: 'es_AR',
                  template_name: 'recordatorio_turno_v1',
                };
              }
              return null;
            },
            run: async () => ({ meta: { changes: 0 } }),
          }),
        } as never;
      },
    } as unknown as D1Database;
    const env = {
      ...createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } })),
      REMINDER_AUTOMATION_ENABLED: 'true',
      REMINDERS_DB: db,
    };
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 500 });
    };

    try {
      await sendQueuedReminder(env, {
        calendar_event_id: 'event-1',
        date_label: 'lunes 08-06',
        event_start_at: '2026-06-08T13:00:00.000Z',
        recipient_name: 'Test',
        recipient_phone: '+5491100000000',
        reminder_id: 'reminder-1',
        template_language: 'es_AR',
        template_name: 'recordatorio_turno_v1',
        time_label: '10:00',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(fetchCalls, 0);
    assert.equal(
      queries.some((query) => query.includes("WHERE id = ? AND recipient_phone_hash = ? AND status = 'queued'")),
      true,
    );
    assert.equal(
      queries.some(
        (query) =>
          query.includes('FROM reminder_safety_holds') &&
          query.includes('FROM reminder_opt_outs') &&
          query.includes('RETURNING status'),
      ),
      true,
    );
  });

  it('does not send when the atomic claim observes a new safety hold or opt-out', async () => {
    const originalFetch = globalThis.fetch;
    let claimCalls = 0;
    let fetchCalls = 0;
    const db = {
      prepare: (query: string) =>
        ({
          bind: () => ({
            first: async () => {
              if (query.includes('RETURNING status')) {
                claimCalls += 1;
                return { status: 'skipped' };
              }
              if (query.includes('SELECT value FROM reminder_integrity_settings')) {
                return { value: UNIT_PHONE_HASH_PEPPER_FINGERPRINT };
              }
              if (query.includes('FROM reminder_messages')) {
                return {
                  calendar_event_id: 'event-1',
                  event_start_at: '2026-06-08T13:00:00.000Z',
                  id: 'reminder-1',
                  meta_message_id: null,
                  queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                  recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                  status: 'queued',
                  template_language: 'es_AR',
                  template_name: 'recordatorio_turno_v1',
                };
              }
              return null;
            },
            run: async () => ({ meta: { changes: 1 } }),
          }),
        }) as never,
    } as unknown as D1Database;
    const env = {
      ...createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } })),
      REMINDER_AUTOMATION_ENABLED: 'true',
      REMINDERS_DB: db,
    };
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response('{}', { status: 500 });
    };

    try {
      await sendQueuedReminder(env, {
        calendar_event_id: 'event-1',
        date_label: 'lunes 08-06',
        event_start_at: '2026-06-08T13:00:00.000Z',
        recipient_name: 'Test',
        recipient_phone: '+5491100000000',
        reminder_id: 'reminder-1',
        template_language: 'es_AR',
        template_name: 'recordatorio_turno_v1',
        time_label: '10:00',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(claimCalls, 1);
    assert.equal(fetchCalls, 0);
  });

  it('treats zero-row local confirmation as ambiguous unless a matching provider confirmation already exists', async () => {
    const originalFetch = globalThis.fetch;
    const statusUpdates: unknown[][] = [];
    let safetyHolds = 0;
    let messageReads = 0;
    const db = {
      prepare: (query: string) =>
        ({
          bind: (...args: unknown[]) => ({
            first: async () => {
              if (query.includes('RETURNING status')) return { status: 'sending' };
              if (query.includes('SELECT value FROM reminder_integrity_settings')) {
                return { value: UNIT_PHONE_HASH_PEPPER_FINGERPRINT };
              }
              if (query.includes('FROM reminder_messages')) {
                messageReads += 1;
                return {
                  calendar_event_id: 'event-1',
                  event_start_at: '2026-06-08T13:00:00.000Z',
                  id: 'reminder-1',
                  meta_message_id: null,
                  queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                  recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                  status: 'queued',
                  template_language: 'es_AR',
                  template_name: 'recordatorio_turno_v1',
                };
              }
              return null;
            },
            run: async () => {
              if (query.includes('UPDATE reminder_messages')) {
                statusUpdates.push(args);
                return { meta: { changes: 0 } };
              }
              if (query.includes('INSERT OR IGNORE INTO reminder_safety_holds')) {
                safetyHolds += 1;
              }
              return { meta: { changes: 1 } };
            },
          }),
        }) as never,
    } as unknown as D1Database;
    const env = {
      ...createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } })),
      REMINDER_AUTOMATION_ENABLED: 'true',
      REMINDERS_DB: db,
    };
    const message = {
      calendar_event_id: 'event-1',
      date_label: 'lunes 08-06',
      event_start_at: '2026-06-08T13:00:00.000Z',
      recipient_name: 'Test',
      recipient_phone: '+5491100000000',
      reminder_id: 'reminder-1',
      template_language: 'es_AR',
      template_name: 'recordatorio_turno_v1',
      time_label: '10:00',
    };
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ id: 'ycloud-message-1', wamid: 'wamid-1' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });

    try {
      await assert.rejects(() => sendQueuedReminder(env, message), /Provider confirmation was not persisted locally/);
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(messageReads, 2);
    assert.equal(statusUpdates.length, 1);
    assert.equal(
      statusUpdates.some((args) => args[0] === 'failed'),
      false,
    );
    assert.equal(safetyHolds, 1);
  });

  it('accepts a matching failed webhook state as persisted provider confirmation', async () => {
    const originalFetch = globalThis.fetch;
    let messageReads = 0;
    let safetyHolds = 0;
    const db = {
      prepare: (query: string) =>
        ({
          bind: () => ({
            first: async () => {
              if (query.includes('RETURNING status')) return { status: 'sending' };
              if (query.includes('SELECT value FROM reminder_integrity_settings')) {
                return { value: UNIT_PHONE_HASH_PEPPER_FINGERPRINT };
              }
              if (query.includes('FROM reminder_messages')) {
                messageReads += 1;
                return messageReads === 1
                  ? {
                      calendar_event_id: 'event-1',
                      event_start_at: '2026-06-08T13:00:00.000Z',
                      id: 'reminder-1',
                      meta_message_id: null,
                      queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                      recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                      status: 'queued',
                      template_language: 'es_AR',
                      template_name: 'recordatorio_turno_v1',
                    }
                  : {
                      calendar_event_id: 'event-1',
                      event_start_at: '2026-06-08T13:00:00.000Z',
                      id: 'reminder-1',
                      meta_message_id: 'wamid-1',
                      queue_payload_hash: UNIT_QUEUE_PAYLOAD_HASH,
                      recipient_phone_hash: UNIT_RECIPIENT_PHONE_HASH,
                      status: 'failed',
                      template_language: 'es_AR',
                      template_name: 'recordatorio_turno_v1',
                    };
              }
              return null;
            },
            run: async () => {
              if (query.includes('UPDATE reminder_messages')) {
                return { meta: { changes: 0 } };
              }
              if (query.includes('INSERT OR IGNORE INTO reminder_safety_holds')) {
                safetyHolds += 1;
              }
              return { meta: { changes: 1 } };
            },
          }),
        }) as never,
    } as unknown as D1Database;
    const env = {
      ...createYCloudWebhookEnv(async () => ({ meta: { changes: 1 } })),
      REMINDER_AUTOMATION_ENABLED: 'true',
      REMINDERS_DB: db,
    };
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ id: 'ycloud-message-1', wamid: 'wamid-1' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });

    try {
      await sendQueuedReminder(env, {
        calendar_event_id: 'event-1',
        date_label: 'lunes 08-06',
        event_start_at: '2026-06-08T13:00:00.000Z',
        recipient_name: 'Test',
        recipient_phone: '+5491100000000',
        reminder_id: 'reminder-1',
        template_language: 'es_AR',
        template_name: 'recordatorio_turno_v1',
        time_label: '10:00',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(messageReads, 2);
    assert.equal(safetyHolds, 0);
  });
});
