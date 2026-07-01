import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { createSqliteD1Harness, type SqliteD1Harness } from '../helpers/sqlite-d1.ts';
import {
  assertPhoneHashPepperIdentity,
  type Env,
  handleFetch,
  hashPhone,
  type ReminderQueueMessage,
  scheduleReminderDiscovery,
  sendQueuedReminder,
} from '../../workers/whatsapp-reminders/src/reminders.ts';
import { recordReply } from '../../workers/whatsapp-reminders/src/db/reminder-replies.ts';
import { insertQueuedReminder } from '../../workers/whatsapp-reminders/src/db/reminder-messages.ts';
import { listOperationalAppointments } from '../../workers/whatsapp-reminders/src/operations/appointments.ts';
import { getReminderOperationalStatus } from '../../workers/whatsapp-reminders/src/operations/status.ts';
import {
  purgeExpiredReminderData,
  runReminderMaintenance,
} from '../../workers/whatsapp-reminders/src/operations/maintenance.ts';
import { quarantineReminderQueueFailure } from '../../workers/whatsapp-reminders/src/operations/queue.ts';

const MIGRATIONS = [
  resolve('workers/whatsapp-reminders/migrations/0001_whatsapp_reminders.sql'),
  resolve('workers/whatsapp-reminders/migrations/0002_button_reply_tracking.sql'),
  resolve('workers/whatsapp-reminders/migrations/0003_reply_correlation.sql'),
  resolve('workers/whatsapp-reminders/migrations/0004_operational_maintenance_indexes.sql'),
  resolve('workers/whatsapp-reminders/migrations/0005_operational_incidents.sql'),
  resolve('workers/whatsapp-reminders/migrations/0006_phone_hash_pepper_identity.sql'),
  resolve('workers/whatsapp-reminders/migrations/0007_canonical_reply_privacy_guard.sql'),
  resolve('workers/whatsapp-reminders/migrations/0008_single_reminder_per_occurrence.sql'),
  resolve('workers/whatsapp-reminders/migrations/0009_queue_payload_integrity.sql'),
];
const PHONE_PEPPER = 'integration-phone-pepper';
const RECIPIENT_PHONE_HASH = 'vIK7vo-4aJ_umBTONlZeDgy0hgsCFYC1wQ1WHhgHjqU';
const QUEUE_PAYLOAD_HASH = 'CG97XVr7iScUsxXjDgEKoa5ItQ3fiLREyfQ-Wz_a-us';
const SENDER_PHONE = '+541100000000';

function applyMigrations(harness: SqliteD1Harness, count = MIGRATIONS.length) {
  for (const path of MIGRATIONS.slice(0, count)) {
    harness.applyMigration(path);
  }
}

function createEnv(db: D1Database): Env {
  return {
    GOOGLE_CALENDAR_ID: 'calendar@example.test',
    GOOGLE_PRIVATE_KEY: 'unused-test-key',
    GOOGLE_SERVICE_ACCOUNT_EMAIL: 'service@example.test',
    PHONE_HASH_PEPPER: PHONE_PEPPER,
    REMINDER_AUTOMATION_ENABLED: 'true',
    REMINDER_QUEUE: {} as Queue<ReminderQueueMessage>,
    REMINDERS_DB: db,
    WHATSAPP_PROVIDER: 'ycloud',
    WHATSAPP_TEMPLATE_NAME: 'recordatorio_turno_v1',
    YCLOUD_API_KEY: 'ycloud-api-key',
    YCLOUD_SENDER_PHONE: SENDER_PHONE,
    YCLOUD_WEBHOOK_SECRET: 'ycloud-webhook-secret',
  };
}

function seedRun(harness: SqliteD1Harness) {
  harness.sqlite
    .prepare(
      `INSERT INTO reminder_runs (
        id, target_date, started_at, completed_at, status, scanned_events, queued_messages, skipped_messages
       )
       VALUES (?, ?, ?, ?, 'completed', 1, 1, 0)`,
    )
    .run('run-1', '2026-06-08', '2026-06-07T13:00:00.000Z', '2026-06-07T13:00:01.000Z');
}

function seedMessage(
  harness: SqliteD1Harness,
  input: { phoneHash: string; providerMessageId?: string; queuePayloadHash?: string; status?: string },
) {
  const hasQueuePayloadHash = harness.sqlite
    .prepare('PRAGMA table_info(reminder_messages)')
    .all()
    .some((column) => column.name === 'queue_payload_hash');
  const queuePayloadColumn = hasQueuePayloadHash ? ', queue_payload_hash' : '';
  const queuePayloadPlaceholder = hasQueuePayloadHash ? ', ?' : '';
  const queuePayloadValue = hasQueuePayloadHash ? [input.queuePayloadHash ?? null] : [];

  harness.sqlite
    .prepare(
      `INSERT INTO reminder_messages (
        id, run_id, calendar_event_id, calendar_event_etag, event_start_at, event_date, recipient_phone_hash,
        template_name, template_language, status, meta_message_id, queued_at, updated_at${queuePayloadColumn}
       )
       VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?${queuePayloadPlaceholder})`,
    )
    .run(
      'reminder-1',
      'run-1',
      'event-1',
      '2026-06-08T13:00:00.000Z',
      '2026-06-08',
      input.phoneHash,
      'recordatorio_turno_v1',
      'es_AR',
      input.status ?? 'sent',
      input.providerMessageId ?? null,
      '2026-06-07T13:00:00.000Z',
      '2026-06-07T13:00:00.000Z',
      ...queuePayloadValue,
    );
}

async function createYCloudWebhookRequest(body: unknown): Promise<Request> {
  const rawBody = JSON.stringify(body);
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', 'ycloud-webhook-secret').update(`${timestamp}.${rawBody}`).digest('hex');

  return new Request('https://worker.example.test/webhooks/ycloud', {
    body: rawBody,
    headers: {
      'Content-Type': 'application/json',
      'YCloud-Signature': `t=${timestamp},s=${signature}`,
    },
    method: 'POST',
  });
}

function createMetaWebhookRequest(body: unknown): Request {
  const rawBody = JSON.stringify(body);
  const signature = createHmac('sha256', 'meta-app-secret').update(rawBody).digest('hex');

  return new Request('https://worker.example.test/webhooks/meta', {
    body: rawBody,
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': `sha256=${signature}`,
    },
    method: 'POST',
  });
}

describe('whatsapp reminders D1 integration', () => {
  const harnesses: SqliteD1Harness[] = [];

  afterEach(() => {
    while (harnesses.length > 0) {
      harnesses.pop()?.close();
    }
  });

  function createHarness() {
    const harness = createSqliteD1Harness();
    harnesses.push(harness);
    return harness;
  }

  async function bootstrapPhoneHashIdentity(harness: SqliteD1Harness) {
    await assertPhoneHashPepperIdentity(harness.db, PHONE_PEPPER, {
      allowInitialize: true,
      now: new Date('2026-06-08T12:00:00.000Z'),
    });
  }

  it('applies all migrations without losing existing replies', () => {
    const harness = createHarness();
    applyMigrations(harness, 1);
    harness.sqlite
      .prepare(
        `INSERT INTO reminder_replies (id, meta_message_id, phone_hash, received_at, kind, created_at)
         VALUES (?, ?, ?, ?, 'confirmation', ?)`,
      )
      .run('reply-1', 'inbound-1', 'phone-hash', '2026-06-07T14:00:00.000Z', '2026-06-07T14:00:00.000Z');

    for (const migration of MIGRATIONS.slice(1)) {
      harness.applyMigration(migration);
    }

    const row = harness.sqlite
      .prepare(
        `SELECT id, kind, reply_text, referenced_message_id, reminder_id
         FROM reminder_replies
         WHERE id = ?`,
      )
      .get('reply-1') as Record<string, unknown>;

    assert.deepEqual(
      { ...row },
      {
        id: 'reply-1',
        kind: 'confirmation',
        referenced_message_id: null,
        reminder_id: null,
        reply_text: 'CONFIRMO',
      },
    );
    assert.deepEqual(harness.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
    const messageIndexes = harness.sqlite
      .prepare('PRAGMA index_list(reminder_messages)')
      .all()
      .map((row) => String(row.name));
    const replyIndexes = harness.sqlite
      .prepare('PRAGMA index_list(reminder_replies)')
      .all()
      .map((row) => String(row.name));
    const runIndexes = harness.sqlite
      .prepare('PRAGMA index_list(reminder_runs)')
      .all()
      .map((row) => String(row.name));
    const incidentIndexes = harness.sqlite
      .prepare('PRAGMA index_list(reminder_incidents)')
      .all()
      .map((row) => String(row.name));
    assert.equal(messageIndexes.includes('idx_reminder_messages_status_updated_at'), true);
    assert.equal(replyIndexes.includes('idx_reminder_replies_received_at'), true);
    assert.equal(runIndexes.includes('idx_reminder_runs_completed_at'), true);
    assert.equal(incidentIndexes.includes('idx_reminder_incidents_created_at'), true);
  });

  it('enforces canonical operational replies in D1 even after a code rollback', () => {
    const harness = createHarness();
    applyMigrations(harness, 2);
    harness.sqlite
      .prepare(
        `INSERT INTO reminder_replies (
          id, meta_message_id, phone_hash, received_at, kind, reply_text, created_at
         )
         VALUES (?, ?, ?, ?, 'other', ?, ?)`,
      )
      .run(
        'legacy-other',
        'legacy-inbound',
        'phone-hash',
        '2026-06-07T14:00:00.000Z',
        'mensaje libre',
        '2026-06-07T14:00:00.000Z',
      );

    for (const migration of MIGRATIONS.slice(2)) {
      harness.applyMigration(migration);
    }

    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_replies').get()?.total, 0);
    assert.throws(
      () =>
        harness.sqlite
          .prepare(
            `INSERT OR IGNORE INTO reminder_replies (
              id, meta_message_id, phone_hash, received_at, kind, reply_text, created_at
             )
             VALUES (?, ?, ?, ?, 'other', ?, ?)`,
          )
          .run(
            'invalid-other',
            'invalid-inbound',
            'phone-hash',
            '2026-06-07T14:00:00.000Z',
            'mensaje libre',
            '2026-06-07T14:00:00.000Z',
          ),
      /non-canonical reminder reply/,
    );
    assert.throws(
      () =>
        harness.sqlite
          .prepare(
            `INSERT INTO reminder_replies (
              id, meta_message_id, phone_hash, received_at, kind, reply_text, created_at
             )
             VALUES (?, ?, ?, ?, 'confirmation', ?, ?)`,
          )
          .run(
            'invalid-confirmation',
            'invalid-confirmation-inbound',
            'phone-hash',
            '2026-06-07T14:00:00.000Z',
            'Confirmo',
            '2026-06-07T14:00:00.000Z',
          ),
      /non-canonical reminder reply/,
    );
  });

  it('refuses the occurrence guard migration while historical duplicates remain', () => {
    const harness = createHarness();
    applyMigrations(harness, 7);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'first-phone-hash' });
    harness.sqlite
      .prepare(
        `INSERT INTO reminder_messages (
          id, run_id, calendar_event_id, event_start_at, event_date, recipient_phone_hash,
          template_name, template_language, status, queued_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      )
      .run(
        'reminder-duplicate',
        'run-1',
        'event-1',
        '2026-06-08T13:00:00.000Z',
        '2026-06-08',
        'second-phone-hash',
        'another-template',
        'es_AR',
        '2026-06-07T13:05:00.000Z',
        '2026-06-07T13:05:00.000Z',
      );

    assert.throws(() => harness.applyMigration(MIGRATIONS[7]), /UNIQUE constraint failed/);
  });

  it('allows at most one reminder per Calendar occurrence across recipient and template changes', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    const common = {
      calendarEventEtag: '',
      calendarEventId: 'event-1',
      eventDate: '2026-06-08',
      eventStartAt: '2026-06-08T13:00:00.000Z',
      queuedAt: new Date('2026-06-07T13:00:00.000Z'),
      runId: 'run-1',
      templateLanguage: 'es_AR',
      queuePayloadHash: QUEUE_PAYLOAD_HASH,
    };

    assert.equal(
      await insertQueuedReminder(harness.db, {
        ...common,
        phoneHash: 'first-phone-hash',
        reminderId: 'reminder-first',
        templateName: 'recordatorio_turno_v1',
      }),
      true,
    );
    assert.equal(
      await insertQueuedReminder(harness.db, {
        ...common,
        phoneHash: 'changed-phone-hash',
        reminderId: 'reminder-duplicate',
        templateName: 'changed-template',
      }),
      false,
    );
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_messages').get()?.total, 1);
  });

  it('makes Queue payload integrity mandatory and immutable after migration 0009', async () => {
    const harness = createHarness();
    applyMigrations(harness, 8);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'legacy-phone-hash', status: 'queued' });

    harness.applyMigration(MIGRATIONS[8]);

    assert.deepEqual(
      {
        ...harness.sqlite
          .prepare('SELECT status, failure_code, queue_payload_hash FROM reminder_messages WHERE id = ?')
          .get('reminder-1'),
      },
      { failure_code: 'queue_payload_unverifiable', queue_payload_hash: null, status: 'skipped' },
    );
    assert.throws(
      () =>
        harness.sqlite
          .prepare(
            `INSERT INTO reminder_messages (
              id, run_id, calendar_event_id, event_start_at, event_date, recipient_phone_hash,
              template_name, template_language, status, queued_at, updated_at
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
          )
          .run(
            'missing-hash',
            'run-1',
            'event-2',
            '2026-06-08T14:00:00.000Z',
            '2026-06-08',
            'phone-hash',
            'recordatorio_turno_v1',
            'es_AR',
            '2026-06-07T13:00:00.000Z',
            '2026-06-07T13:00:00.000Z',
          ),
      /queued reminder requires queue payload hash/u,
    );
    assert.throws(
      () =>
        harness.sqlite
          .prepare('UPDATE reminder_messages SET queue_payload_hash = ? WHERE id = ?')
          .run(QUEUE_PAYLOAD_HASH, 'reminder-1'),
      /queue payload hash is immutable/u,
    );
  });

  it('persists a non-secret phone hash pepper identity and rejects accidental rotation', async () => {
    const harness = createHarness();
    applyMigrations(harness);

    await assert.rejects(() => assertPhoneHashPepperIdentity(harness.db, PHONE_PEPPER), /not initialized/);
    await assertPhoneHashPepperIdentity(harness.db, PHONE_PEPPER, {
      allowInitialize: true,
      now: new Date('2026-06-08T12:00:00.000Z'),
    });
    await assertPhoneHashPepperIdentity(harness.db, PHONE_PEPPER, {
      now: new Date('2026-06-08T13:00:00.000Z'),
    });
    await assert.rejects(() => assertPhoneHashPepperIdentity(harness.db, 'rotated-pepper'), /persisted identity/);

    const row = harness.sqlite
      .prepare('SELECT key, value, created_at FROM reminder_integrity_settings')
      .get() as Record<string, unknown>;
    assert.equal(row.key, 'phone_hash_pepper_fingerprint_v1');
    assert.notEqual(row.value, PHONE_PEPPER);
    assert.equal(row.created_at, '2026-06-08T12:00:00.000Z');
  });

  it('correlates a recognized reply only when provider reference and phone hash match', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash, providerMessageId: 'outbound-1' });
    const env = createEnv(harness.db);

    const correlatedResponse = await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
          context: { message_id: 'outbound-1' },
          from: '541100000000',
          id: 'inbound-1',
          sendTime: '2026-06-07T14:00:00.000Z',
          text: { body: 'CONFIRMO' },
          to: SENDER_PHONE,
          type: 'text',
        },
      }),
      env,
    );
    const ambiguousResponse = await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
          context: { message_id: 'outbound-1' },
          from: '541122334455',
          id: 'inbound-2',
          sendTime: '2026-06-07T14:05:00.000Z',
          text: { body: 'NO_PUEDO_ASISTIR' },
          to: SENDER_PHONE,
          type: 'text',
        },
      }),
      env,
    );

    const replies = harness.sqlite
      .prepare(
        `SELECT meta_message_id, kind, reply_text, referenced_message_id, reminder_id
         FROM reminder_replies
         ORDER BY received_at`,
      )
      .all()
      .map((row) => ({ ...row }));

    assert.equal(correlatedResponse.status, 200);
    assert.equal(ambiguousResponse.status, 200);
    assert.deepEqual(replies, [
      {
        kind: 'confirmation',
        meta_message_id: 'inbound-1',
        referenced_message_id: 'outbound-1',
        reminder_id: 'reminder-1',
        reply_text: 'CONFIRMO',
      },
      {
        kind: 'absence',
        meta_message_id: 'inbound-2',
        referenced_message_id: 'outbound-1',
        reminder_id: null,
        reply_text: 'NO_PUEDO_ASISTIR',
      },
    ]);
  });

  it('preserves reply correlation through the signed Meta rollback webhook', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash, providerMessageId: 'outbound-1' });
    const env: Env = {
      ...createEnv(harness.db),
      META_APP_SECRET: 'meta-app-secret',
      WHATSAPP_ACCESS_TOKEN: 'meta-access-token',
      WHATSAPP_PHONE_NUMBER_ID: 'meta-phone-number-id',
      WHATSAPP_PROVIDER: 'meta',
      WHATSAPP_VERIFY_TOKEN: 'meta-verify-token',
    };

    const response = await handleFetch(
      createMetaWebhookRequest({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: 'meta-phone-number-id' },
                  messages: [
                    {
                      context: { id: 'outbound-1' },
                      from: '541100000000',
                      id: 'inbound-meta-1',
                      text: { body: 'CONFIRMO' },
                      timestamp: '1780840800',
                      type: 'text',
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
      env,
    );

    const reply = harness.sqlite
      .prepare(
        `SELECT meta_message_id, referenced_message_id, reminder_id, kind
         FROM reminder_replies
         WHERE meta_message_id = ?`,
      )
      .get('inbound-meta-1') as Record<string, unknown>;

    assert.equal(response.status, 200);
    assert.deepEqual(
      { ...reply },
      {
        kind: 'confirmation',
        meta_message_id: 'inbound-meta-1',
        referenced_message_id: 'outbound-1',
        reminder_id: 'reminder-1',
      },
    );
  });

  it('ignores signed Meta events for another configured phone number', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash, providerMessageId: 'outbound-1' });
    const env: Env = {
      ...createEnv(harness.db),
      META_APP_SECRET: 'meta-app-secret',
      WHATSAPP_PHONE_NUMBER_ID: 'meta-phone-number-id',
      WHATSAPP_PROVIDER: 'meta',
    };

    const response = await handleFetch(
      createMetaWebhookRequest({
        entry: [
          {
            changes: [
              {
                value: {
                  metadata: { phone_number_id: 'another-phone-number-id' },
                  messages: [
                    {
                      context: { id: 'outbound-1' },
                      from: '541100000000',
                      id: 'inbound-meta-other-number',
                      text: { body: 'CONFIRMO' },
                      timestamp: '1780840800',
                      type: 'text',
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
      env,
    );
    const count = harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_replies').get() as { total: number };

    assert.equal(response.status, 200);
    assert.equal(count.total, 0);
  });

  it('keeps recognized replies idempotent and discards free text on real SQLite', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash, providerMessageId: 'outbound-1' });
    const env = createEnv(harness.db);
    const recognized = {
      type: 'whatsapp.inbound_message.received',
      whatsappInboundMessage: {
        context: { message_id: 'outbound-1' },
        from: '541100000000',
        id: 'inbound-1',
        sendTime: '2026-06-07T14:00:00.000Z',
        text: { body: 'CONFIRMO' },
        to: SENDER_PHONE,
        type: 'text',
      },
    };

    await handleFetch(await createYCloudWebhookRequest(recognized), env);
    await handleFetch(await createYCloudWebhookRequest(recognized), env);
    await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
          context: { message_id: 'outbound-1' },
          from: '541100000000',
          id: 'inbound-free-text',
          sendTime: '2026-06-07T14:05:00.000Z',
          text: { body: 'Necesito conversar sobre otro tema' },
          to: SENDER_PHONE,
          type: 'text',
        },
      }),
      env,
    );

    const count = harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_replies').get() as {
      total: number;
    };
    assert.equal(count.total, 1);
  });

  it('rejects non-canonical reply persistence at the D1 repository boundary', async () => {
    const harness = createHarness();
    applyMigrations(harness);

    await assert.rejects(
      () =>
        recordReply(harness.db, {
          kind: 'confirmation',
          metaMessageId: 'inbound-non-canonical',
          phoneHash: 'phone-hash',
          receivedAt: new Date('2026-06-07T14:00:00.000Z'),
          replyText: 'Contenido libre que no debe persistirse' as never,
        }),
      /non-canonical operational reply/u,
    );

    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_replies').get()?.total, 0);
  });

  it('safely correlates an ambiguous reply when an identical provider retry arrives later', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash });
    const env = createEnv(harness.db);
    const recognized = {
      type: 'whatsapp.inbound_message.received',
      whatsappInboundMessage: {
        context: { message_id: 'outbound-late' },
        from: '541100000000',
        id: 'inbound-late-correlation',
        sendTime: '2026-06-07T14:00:00.000Z',
        text: { body: 'CONFIRMO' },
        to: SENDER_PHONE,
        type: 'text',
      },
    };

    await handleFetch(await createYCloudWebhookRequest(recognized), env);
    harness.sqlite
      .prepare('UPDATE reminder_messages SET meta_message_id = ? WHERE id = ?')
      .run('outbound-late', 'reminder-1');
    await handleFetch(await createYCloudWebhookRequest(recognized), env);

    const replies = harness.sqlite
      .prepare(
        `SELECT meta_message_id, referenced_message_id, reminder_id
         FROM reminder_replies`,
      )
      .all()
      .map((row) => ({ ...row }));

    assert.deepEqual(replies, [
      {
        meta_message_id: 'inbound-late-correlation',
        referenced_message_id: 'outbound-late',
        reminder_id: 'reminder-1',
      },
    ]);
  });

  it('keeps delivery states monotonic for duplicate and out-of-order webhooks', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', providerMessageId: 'outbound-1', status: 'sent' });
    const env = createEnv(harness.db);

    await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.message.updated',
        whatsappMessage: {
          status: 'delivered',
          updateTime: '2026-06-07T14:10:00.000Z',
          wamid: 'outbound-1',
        },
      }),
      env,
    );
    await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.message.updated',
        whatsappMessage: {
          status: 'sent',
          updateTime: '2026-06-07T14:00:00.000Z',
          wamid: 'outbound-1',
        },
      }),
      env,
    );

    const row = harness.sqlite
      .prepare('SELECT status, updated_at FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    assert.deepEqual(
      { ...row },
      {
        status: 'delivered',
        updated_at: '2026-06-07T14:10:00.000Z',
      },
    );
  });

  it('does not persist a future provider timestamp that could freeze reminder state', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', providerMessageId: 'outbound-1', status: 'sent' });
    const env = createEnv(harness.db);
    const earliestReceipt = Date.now();

    await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.message.updated',
        whatsappMessage: {
          status: 'delivered',
          updateTime: '2099-01-01T00:00:00.000Z',
          wamid: 'outbound-1',
        },
      }),
      env,
    );
    const latestReceipt = Date.now();
    const row = harness.sqlite
      .prepare('SELECT status, updated_at FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as { status: string; updated_at: string };
    const updatedAt = Date.parse(row.updated_at);

    assert.equal(row.status, 'delivered');
    assert.ok(updatedAt >= earliestReceipt);
    assert.ok(updatedAt <= latestReceipt);
  });

  it('does not update D1 from a YCloud delivery event for a different declared sender', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', providerMessageId: 'outbound-1', status: 'sent' });
    const env = createEnv(harness.db);
    const before = harness.sqlite
      .prepare('SELECT status, updated_at FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    const response = await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.message.updated',
        whatsappMessage: {
          from: '+541199999999',
          status: 'delivered',
          updateTime: '2026-06-07T14:10:00.000Z',
          wamid: 'outbound-1',
        },
      }),
      env,
    );
    const row = harness.sqlite
      .prepare('SELECT status, updated_at FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    assert.equal(response.status, 200);
    assert.deepEqual({ ...row }, { ...before });
  });

  it('promotes an authenticated YCloud id to the definitive wamid', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', providerMessageId: 'ycloud-queue-id', status: 'sending' });
    const env = createEnv(harness.db);

    const response = await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.message.updated',
        whatsappMessage: {
          externalId: 'reminder-1',
          id: 'ycloud-queue-id',
          status: 'sent',
          updateTime: '2026-06-07T14:00:00.000Z',
          wamid: 'wamid-later',
        },
      }),
      env,
    );
    const row = harness.sqlite
      .prepare('SELECT status, meta_message_id FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    assert.equal(response.status, 200);
    assert.deepEqual({ ...row }, { meta_message_id: 'wamid-later', status: 'sent' });
  });

  it('rejects signed provider payloads with invalid runtime shapes without throwing', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    const env = createEnv(harness.db);
    const ycloudResponse = await handleFetch(await createYCloudWebhookRequest(null), env);
    const malformedYCloudResponse = await handleFetch(
      await createYCloudWebhookRequest({
        type: 'whatsapp.inbound_message.received',
        whatsappInboundMessage: {
          from: '541100000000',
          id: 'inbound-malformed',
          text: { body: 'CONFIRMO' },
          to: { unexpected: true },
          type: 'text',
        },
      }),
      env,
    );
    const metaEnv: Env = {
      ...env,
      META_APP_SECRET: 'meta-app-secret',
      WHATSAPP_PHONE_NUMBER_ID: 'meta-phone-number-id',
      WHATSAPP_PROVIDER: 'meta',
    };
    const metaResponse = await handleFetch(createMetaWebhookRequest({ entry: {} }), metaEnv);
    const malformedMetaResponse = await handleFetch(
      createMetaWebhookRequest({
        entry: [
          {
            changes: [
              {
                value: {
                  messages: [{ from: { unexpected: true }, id: 'inbound-malformed', type: 'text' }],
                  metadata: { phone_number_id: 'meta-phone-number-id' },
                },
              },
            ],
          },
        ],
      }),
      metaEnv,
    );

    assert.equal(ycloudResponse.status, 400);
    assert.equal(malformedYCloudResponse.status, 400);
    assert.equal(metaResponse.status, 400);
    assert.equal(malformedMetaResponse.status, 400);
  });

  it('allows only one concurrent consumer to claim and send a queued reminder', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: RECIPIENT_PHONE_HASH, queuePayloadHash: QUEUE_PAYLOAD_HASH, status: 'queued' });
    await bootstrapPhoneHashIdentity(harness);
    const env = createEnv(harness.db);
    const message: ReminderQueueMessage = {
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
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
      return new Response(JSON.stringify({ id: 'ycloud-1', wamid: 'outbound-1' }), {
        headers: { 'Content-Type': 'application/json' },
        status: 200,
      });
    };

    try {
      await Promise.all([sendQueuedReminder(env, message), sendQueuedReminder(env, message)]);
    } finally {
      globalThis.fetch = originalFetch;
    }

    const row = harness.sqlite
      .prepare('SELECT status, meta_message_id FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    assert.equal(sends, 1);
    assert.deepEqual({ ...row }, { meta_message_id: 'outbound-1', status: 'sending' });
  });

  it('refuses to send while the phone hash identity is not initialized', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: RECIPIENT_PHONE_HASH, queuePayloadHash: QUEUE_PAYLOAD_HASH, status: 'queued' });
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
      return new Response('{}', { status: 500 });
    };

    try {
      await assert.rejects(
        () =>
          sendQueuedReminder(createEnv(harness.db), {
            calendar_event_id: 'event-1',
            date_label: 'lunes 08-06',
            event_start_at: '2026-06-08T13:00:00.000Z',
            recipient_name: 'Test',
            recipient_phone: '+5491100000000',
            reminder_id: 'reminder-1',
            template_language: 'es_AR',
            template_name: 'recordatorio_turno_v1',
            time_label: '10:00',
          }),
        /PHONE_HASH_PEPPER identity is not initialized/u,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(sends, 0);
    assert.deepEqual(
      { ...harness.sqlite.prepare('SELECT status FROM reminder_messages WHERE id = ?').get('reminder-1') },
      { status: 'queued' },
    );
  });

  it('creates a safety hold when a valid Queue payload references a missing reminder', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
      return new Response('{}', { status: 500 });
    };

    try {
      await sendQueuedReminder(createEnv(harness.db), {
        calendar_event_id: 'event-1',
        date_label: 'lunes 08-06',
        event_start_at: '2026-06-08T13:00:00.000Z',
        recipient_name: 'Test',
        recipient_phone: '+5491100000000',
        reminder_id: 'missing-reminder',
        template_language: 'es_AR',
        template_name: 'recordatorio_turno_v1',
        time_label: '10:00',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(sends, 0);
    assert.deepEqual(
      {
        ...harness.sqlite.prepare('SELECT id FROM reminder_safety_holds WHERE id = ?').get('meta_sending_hold'),
      },
      { id: 'meta_sending_hold' },
    );
  });

  it('fails closed when Queue payload identity differs from the persisted reminder', async () => {
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
      return new Response('{}', { status: 500 });
    };
    const validMessage: ReminderQueueMessage = {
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
    const mismatches: Partial<ReminderQueueMessage>[] = [
      { recipient_phone: '+5491100000001' },
      { calendar_event_id: 'event-2' },
      { event_start_at: '2026-06-08T14:00:00.000Z' },
      { template_name: 'recordatorio_turno_v2' },
      { template_language: 'es' },
      { recipient_name: 'Otra persona' },
      { date_label: 'martes 09-06' },
      { time_label: '11:00' },
    ];

    try {
      for (const mismatch of mismatches) {
        const harness = createHarness();
        applyMigrations(harness);
        seedRun(harness);
        seedMessage(harness, {
          phoneHash: RECIPIENT_PHONE_HASH,
          queuePayloadHash: QUEUE_PAYLOAD_HASH,
          status: 'queued',
        });
        await bootstrapPhoneHashIdentity(harness);

        await sendQueuedReminder(createEnv(harness.db), { ...validMessage, ...mismatch });

        assert.deepEqual(
          {
            ...harness.sqlite
              .prepare('SELECT status, failure_code FROM reminder_messages WHERE id = ?')
              .get('reminder-1'),
          },
          { failure_code: 'queue_payload_mismatch', status: 'skipped' },
        );
        assert.deepEqual(
          {
            ...harness.sqlite.prepare('SELECT id FROM reminder_safety_holds WHERE id = ?').get('meta_sending_hold'),
          },
          { id: 'meta_sending_hold' },
        );
      }
    } finally {
      globalThis.fetch = originalFetch;
    }

    assert.equal(sends, 0);
  });

  it('atomically skips an opt-out committed after the pre-check and before the claim', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: RECIPIENT_PHONE_HASH, queuePayloadHash: QUEUE_PAYLOAD_HASH, status: 'queued' });
    await bootstrapPhoneHashIdentity(harness);
    let insertedOptOut = false;
    const raceDb = {
      batch: (statements: D1PreparedStatement[]) => harness.db.batch(statements),
      prepare: (query: string) => {
        const statement = harness.db.prepare(query);
        if (!insertedOptOut && query.startsWith('SELECT phone_hash FROM reminder_opt_outs')) {
          return {
            bind: () => ({
              first: async () => {
                harness.sqlite
                  .prepare(
                    `INSERT INTO reminder_opt_outs (phone_hash, source_meta_message_id, created_at)
                     VALUES (?, ?, ?)`,
                  )
                  .run(RECIPIENT_PHONE_HASH, 'race-opt-out', '2026-06-08T13:00:00.000Z');
                insertedOptOut = true;
                return null;
              },
            }),
          } as never;
        }
        return statement;
      },
    } as unknown as D1Database;
    const env = createEnv(raceDb);
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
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

    assert.equal(insertedOptOut, true);
    assert.equal(sends, 0);
    assert.deepEqual(
      {
        ...harness.sqlite.prepare('SELECT status, failure_code FROM reminder_messages WHERE id = ?').get('reminder-1'),
      },
      { failure_code: 'opt_out', status: 'skipped' },
    );
  });

  it('atomically skips a safety hold committed after the pre-check and before the claim', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: RECIPIENT_PHONE_HASH, queuePayloadHash: QUEUE_PAYLOAD_HASH, status: 'queued' });
    await bootstrapPhoneHashIdentity(harness);
    let insertedHold = false;
    const raceDb = {
      batch: (statements: D1PreparedStatement[]) => harness.db.batch(statements),
      prepare: (query: string) => {
        const statement = harness.db.prepare(query);
        if (!insertedHold && query.startsWith('SELECT phone_hash FROM reminder_opt_outs')) {
          return {
            bind: () => ({
              first: async () => {
                harness.sqlite
                  .prepare(
                    `INSERT INTO reminder_safety_holds (id, reason, created_at)
                     VALUES ('meta_sending_hold', 'race hold', ?)`,
                  )
                  .run('2026-06-08T13:00:00.000Z');
                insertedHold = true;
                return null;
              },
            }),
          } as never;
        }
        return statement;
      },
    } as unknown as D1Database;
    const env = createEnv(raceDb);
    const originalFetch = globalThis.fetch;
    let sends = 0;
    globalThis.fetch = async () => {
      sends += 1;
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

    assert.equal(insertedHold, true);
    assert.equal(sends, 0);
    assert.deepEqual(
      {
        ...harness.sqlite.prepare('SELECT status, failure_code FROM reminder_messages WHERE id = ?').get('reminder-1'),
      },
      { failure_code: 'safety_hold', status: 'skipped' },
    );
  });

  it('detects stale sending messages without changing their ambiguous delivery state', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', status: 'sending' });

    const result = await runReminderMaintenance(harness.db, {
      now: new Date('2026-06-08T14:00:00.000Z'),
    });
    const message = harness.sqlite
      .prepare('SELECT status FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;
    const hold = harness.sqlite
      .prepare('SELECT reason FROM reminder_safety_holds WHERE id = ?')
      .get('meta_sending_hold') as Record<string, unknown>;

    assert.equal(result.staleSendingCount, 1);
    assert.deepEqual({ ...message }, { status: 'sending' });
    assert.match(String(hold.reason), /Review D1, the provider and the DLQ/);
    assert.deepEqual(
      {
        ...harness.sqlite
          .prepare('SELECT reminder_id, kind FROM reminder_incidents WHERE id = ?')
          .get('stale_sending:reminder-1'),
      },
      { kind: 'stale_sending', reminder_id: 'reminder-1' },
    );

    harness.sqlite
      .prepare('UPDATE reminder_safety_holds SET reason = ? WHERE id = ?')
      .run('Existing fatal provider incident', 'meta_sending_hold');
    await runReminderMaintenance(harness.db, {
      now: new Date('2026-06-08T14:15:00.000Z'),
    });
    assert.equal(
      harness.sqlite.prepare('SELECT reason FROM reminder_safety_holds WHERE id = ?').get('meta_sending_hold')?.reason,
      'Existing fatal provider incident',
    );
  });

  it('quarantines DLQ messages without replaying or changing an ambiguous sending state', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    seedRun(harness);
    seedMessage(harness, { phoneHash: 'phone-hash', queuePayloadHash: QUEUE_PAYLOAD_HASH, status: 'queued' });

    await quarantineReminderQueueFailure(
      harness.db,
      { reminder_id: 'reminder-1' },
      'queue-message-1',
      new Date('2026-06-08T14:00:00.000Z'),
    );
    const queuedFailure = harness.sqlite
      .prepare('SELECT status, failure_code FROM reminder_messages WHERE id = ?')
      .get('reminder-1') as Record<string, unknown>;

    harness.sqlite
      .prepare(
        `INSERT INTO reminder_messages (
          id, run_id, calendar_event_id, event_start_at, event_date, recipient_phone_hash,
          template_name, template_language, status, queued_at, updated_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sending', ?, ?)`,
      )
      .run(
        'reminder-ambiguous',
        'run-1',
        'event-ambiguous',
        '2026-06-08T14:00:00.000Z',
        '2026-06-08',
        'phone-hash',
        'recordatorio_turno_v1',
        'es_AR',
        '2026-06-07T13:00:00.000Z',
        '2026-06-07T13:00:00.000Z',
      );
    await quarantineReminderQueueFailure(
      harness.db,
      { reminder_id: 'reminder-ambiguous' },
      'queue-message-ambiguous',
      new Date('2026-06-08T14:05:00.000Z'),
    );
    const ambiguous = harness.sqlite
      .prepare('SELECT status, failure_code FROM reminder_messages WHERE id = ?')
      .get('reminder-ambiguous') as Record<string, unknown>;

    assert.deepEqual({ ...queuedFailure }, { failure_code: 'queue_delivery_failed', status: 'failed' });
    assert.deepEqual({ ...ambiguous }, { failure_code: null, status: 'sending' });
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_safety_holds').get()?.total, 1);
    assert.deepEqual(
      harness.sqlite
        .prepare('SELECT reminder_id FROM reminder_incidents ORDER BY reminder_id')
        .all()
        .map((row) => String(row.reminder_id)),
      ['reminder-1', 'reminder-ambiguous'],
    );
  });

  it('purges expired operational data while preserving active messages, opt-outs and safety holds', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    harness.sqlite.exec(`
      INSERT INTO reminder_runs (id, target_date, started_at, completed_at, status)
      VALUES
        ('run-expired', '2025-01-02', '2025-01-01T13:00:00.000Z', '2025-01-01T13:01:00.000Z', 'completed'),
        ('run-active', '2025-01-02', '2025-01-01T13:00:00.000Z', '2025-01-01T13:01:00.000Z', 'completed'),
        ('run-future', '2026-06-09', '2026-06-08T13:00:00.000Z', '2026-06-08T13:01:00.000Z', 'completed');

      INSERT INTO reminder_messages (
        id, run_id, calendar_event_id, event_start_at, event_date, recipient_phone_hash,
        template_name, template_language, status, queued_at, updated_at
      )
      VALUES
        (
          'reminder-expired', 'run-expired', 'event-expired', '2025-01-02T13:00:00.000Z', '2025-01-02',
          'expired-hash', 'recordatorio_turno_v1', 'es_AR', 'delivered',
          '2025-01-01T13:00:00.000Z', '2025-01-01T14:00:00.000Z'
        ),
        (
          'reminder-active', 'run-active', 'event-active', '2025-01-02T14:00:00.000Z', '2025-01-02',
          'active-hash', 'recordatorio_turno_v1', 'es_AR', 'sending',
          '2025-01-01T13:00:00.000Z', '2025-01-01T14:00:00.000Z'
        ),
        (
          'reminder-future', 'run-future', 'event-future', '2026-06-09T13:00:00.000Z', '2026-06-09',
          'future-hash', 'recordatorio_turno_v1', 'es_AR', 'delivered',
          '2026-06-08T13:00:00.000Z', '2026-06-08T14:00:00.000Z'
        );

      INSERT INTO reminder_replies (
        id, meta_message_id, phone_hash, received_at, kind, reply_text, reminder_id, created_at
      )
      VALUES
        (
          'reply-expired', 'inbound-expired', 'expired-hash', '2025-01-02T15:00:00.000Z',
          'confirmation', 'CONFIRMO', 'reminder-expired', '2025-01-02T15:00:00.000Z'
        ),
        (
          'reply-future', 'inbound-future', 'future-hash', '2025-01-02T15:00:00.000Z',
          'confirmation', 'CONFIRMO', 'reminder-future', '2025-01-02T15:00:00.000Z'
        ),
        (
          'reply-active', 'inbound-active', 'active-hash', '2025-01-02T15:00:00.000Z',
          'confirmation', 'CONFIRMO', 'reminder-active', '2025-01-02T15:00:00.000Z'
        );

      INSERT INTO reminder_opt_outs (phone_hash, source_meta_message_id, created_at)
      VALUES ('opt-out-hash', 'opt-out-message', '2025-01-02T15:00:00.000Z');

      INSERT INTO reminder_safety_holds (id, reason, created_at)
      VALUES ('meta_sending_hold', 'manual review', '2025-01-02T15:00:00.000Z');

      INSERT INTO reminder_incidents (id, reminder_id, kind, created_at)
      VALUES
        ('incident-expired', 'reminder-expired', 'queue_quarantine', '2025-01-02T15:00:00.000Z'),
        ('incident-current', 'reminder-active', 'stale_sending', '2026-06-08T13:00:00.000Z');
    `);

    const result = await purgeExpiredReminderData(harness.db, new Date('2026-06-08T14:00:00.000Z'));
    const messages = harness.sqlite
      .prepare('SELECT id FROM reminder_messages ORDER BY id')
      .all()
      .map((row) => String(row.id));
    const replies = harness.sqlite
      .prepare('SELECT id FROM reminder_replies ORDER BY id')
      .all()
      .map((row) => String(row.id));
    const runs = harness.sqlite
      .prepare('SELECT id FROM reminder_runs ORDER BY id')
      .all()
      .map((row) => String(row.id));
    const incidents = harness.sqlite
      .prepare('SELECT id FROM reminder_incidents ORDER BY id')
      .all()
      .map((row) => String(row.id));

    assert.deepEqual(result, { deletedIncidents: 1, deletedMessages: 1, deletedReplies: 1, deletedRuns: 1 });
    assert.deepEqual(incidents, ['incident-current']);
    assert.deepEqual(messages, ['reminder-active', 'reminder-future']);
    assert.deepEqual(replies, ['reply-active', 'reply-future']);
    assert.deepEqual(runs, ['run-active', 'run-future']);
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_opt_outs').get()?.total, 1);
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_safety_holds').get()?.total, 1);
    assert.deepEqual(harness.sqlite.prepare('PRAGMA foreign_key_check').all(), []);
  });

  it('rolls back the full retention batch if any deletion fails', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    harness.sqlite.exec(`
      INSERT INTO reminder_runs (id, target_date, started_at, completed_at, status)
      VALUES ('run-expired', '2025-01-02', '2025-01-01T13:00:00.000Z', '2025-01-01T13:01:00.000Z', 'completed');

      INSERT INTO reminder_messages (
        id, run_id, calendar_event_id, event_start_at, event_date, recipient_phone_hash,
        template_name, template_language, status, queued_at, updated_at
      )
      VALUES (
        'reminder-expired', 'run-expired', 'event-expired', '2025-01-02T13:00:00.000Z', '2025-01-02',
        'expired-hash', 'recordatorio_turno_v1', 'es_AR', 'delivered',
        '2025-01-01T13:00:00.000Z', '2025-01-01T14:00:00.000Z'
      );

      INSERT INTO reminder_replies (
        id, meta_message_id, phone_hash, received_at, kind, reply_text, reminder_id, created_at
      )
      VALUES (
        'reply-expired', 'inbound-expired', 'expired-hash', '2025-01-02T15:00:00.000Z',
        'confirmation', 'CONFIRMO', 'reminder-expired', '2025-01-02T15:00:00.000Z'
      );

      CREATE TRIGGER reject_reminder_deletion
      BEFORE DELETE ON reminder_messages
      BEGIN
        SELECT RAISE(ABORT, 'deletion blocked');
      END;
    `);

    await assert.rejects(
      () => purgeExpiredReminderData(harness.db, new Date('2026-06-08T14:00:00.000Z')),
      /deletion blocked/,
    );

    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_replies').get()?.total, 1);
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_messages').get()?.total, 1);
    assert.equal(harness.sqlite.prepare('SELECT COUNT(*) AS total FROM reminder_runs').get()?.total, 1);
  });

  it('summarizes reminder operational status without exposing raw D1 error details', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    harness.sqlite.exec(`
      INSERT INTO reminder_runs (
        id, target_date, started_at, completed_at, status, scanned_events, queued_messages, skipped_messages,
        failure_message
      )
      VALUES (
        'run-status', '2026-06-08', '2026-06-07T13:00:00.000Z', '2026-06-07T13:01:00.000Z',
        'failed', 5, 4, 1, 'Ana +54 9 11 0000-0000 ansiedad descripcion privada'
      );

      INSERT INTO reminder_messages (
        id, run_id, calendar_event_id, calendar_event_etag, event_start_at, event_date, recipient_phone_hash,
        template_name, template_language, status, meta_message_id, failure_code, failure_message, queued_at,
        updated_at, queue_payload_hash
      )
      VALUES
        (
          'status-sent', 'run-status', 'event-sent', '', '2026-06-08T13:00:00.000Z', '2026-06-08',
          'phone-hash-sent', 'recordatorio_turno_v1', 'es_AR', 'read', 'provider-sent', NULL, NULL,
          '2026-06-07T13:00:00.000Z', '2026-06-07T13:05:00.000Z', NULL
        ),
        (
          'status-pending', 'run-status', 'event-pending', '', '2026-06-08T14:00:00.000Z', '2026-06-08',
          'phone-hash-pending', 'recordatorio_turno_v1', 'es_AR', 'queued', NULL, NULL, NULL,
          '2026-06-07T13:00:00.000Z', '2026-06-07T13:06:00.000Z', '${QUEUE_PAYLOAD_HASH}'
        ),
        (
          'status-failed', 'run-status', 'event-failed', '', '2026-06-08T15:00:00.000Z', '2026-06-08',
          'phone-hash-failed', 'recordatorio_turno_v1', 'es_AR', 'failed', 'provider-failed', 'http_403',
          'Proveedor rechazo a Ana +5491100000000 por contenido privado',
          '2026-06-07T13:00:00.000Z', '2026-06-07T13:10:00.000Z', NULL
        ),
        (
          'status-ambiguous', 'run-status', 'event-ambiguous', '', '2026-06-08T16:00:00.000Z', '2026-06-08',
          'phone-hash-ambiguous', 'recordatorio_turno_v1', 'es_AR', 'sending', 'provider-ambiguous', NULL,
          'payload bruto con nombre Ana',
          '2026-06-07T13:00:00.000Z', '2026-06-07T13:08:00.000Z', NULL
        );

      INSERT INTO reminder_safety_holds (id, reason, created_at)
      VALUES (
        'meta_sending_hold',
        'Safety hold por Ana +54 9 11 0000-0000 y descripcion clinica',
        '2026-06-07T13:20:00.000Z'
      );
    `);

    const result = await getReminderOperationalStatus(
      {
        ...createEnv(harness.db),
        REMINDER_RETENTION_ENABLED: 'true',
      },
      new Date('2026-06-07T13:30:00.000Z'),
    );

    assert.deepEqual(result, {
      contract_version: 1,
      generated_at: '2026-06-07T13:30:00.000Z',
      last_discovery_run: {
        completed_at: '2026-06-07T13:01:00.000Z',
        queued_reminders: 4,
        result: 'failed',
        scanned_appointments: 5,
        skipped_reminders: 1,
        started_at: '2026-06-07T13:00:00.000Z',
      },
      last_error: {
        code: 'safety_hold',
        message: 'Los envíos están detenidos por una revisión de seguridad.',
        occurred_at: '2026-06-07T13:20:00.000Z',
      },
      message_counts: {
        ambiguous: 1,
        failed: 1,
        pending: 1,
        sent: 1,
      },
      operations: {
        automation_enabled: true,
        retention_enabled: true,
        safety_hold_active: true,
      },
      system_status: 'needs_attention',
    });
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('+54'), false);
    assert.equal(serialized.includes('Ana'), false);
    assert.equal(serialized.includes('ansiedad'), false);
    assert.equal(serialized.includes('descripcion'), false);
    assert.equal(serialized.includes('payload bruto'), false);
  });

  it('crosses live Calendar events with correlated D1 state without exposing descriptions or phones', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    seedRun(harness);
    const phoneHash = await hashPhone('+5491100000000', PHONE_PEPPER);
    seedMessage(harness, { phoneHash, providerMessageId: 'outbound-1', status: 'delivered' });
    harness.sqlite
      .prepare(
        `INSERT INTO reminder_replies (
          id, meta_message_id, phone_hash, received_at, kind, reply_text, referenced_message_id, reminder_id, created_at
         )
         VALUES (?, ?, ?, ?, 'confirmation', 'CONFIRMO', ?, ?, ?)`,
      )
      .run(
        'reply-1',
        'inbound-1',
        phoneHash,
        '2026-06-07T15:00:00.000Z',
        'outbound-1',
        'reminder-1',
        '2026-06-07T15:00:00.000Z',
      );
    harness.sqlite
      .prepare('INSERT INTO reminder_safety_holds (id, reason, created_at) VALUES (?, ?, ?)')
      .run('meta_sending_hold', 'generic operational hold', '2026-06-07T16:00:00.000Z');

    const result = await listOperationalAppointments(
      createEnv(harness.db),
      { from: '2026-06-08', to: '2026-06-09' },
      {
        getAccessToken: async () => 'calendar-token',
        listEvents: async () => [
          {
            description: 'WA_PHONE: +54 9 11 0000-0000\nWA_NAME: Ana',
            id: 'event-1',
            start: { dateTime: '2026-06-08T10:00:00-03:00' },
            summary: 'Detalle privado que no debe salir',
          },
          {
            description: 'WA_PHONE: +54 9 11 0000-0000\nWA_NAME: Motivo: ansiedad',
            id: 'event-2',
            start: { dateTime: '2026-06-08T11:00:00-03:00' },
          },
        ],
        now: () => new Date('2026-06-08T12:00:00.000Z'),
      },
    );

    assert.deepEqual(result, {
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
        {
          delivery_status: 'not_scheduled',
          integrity_status: 'invalid_operational_name',
          name: null,
          reply_status: 'none',
          requires_attention: true,
          stale_sending: false,
          start_at: '2026-06-08T14:00:00.000Z',
        },
      ],
      contract_version: 1,
      generated_at: '2026-06-08T12:00:00.000Z',
      operations: {
        automation_enabled: true,
        safety_hold_active: true,
      },
      range: { from: '2026-06-08', to: '2026-06-09' },
    });
    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes('+549'), false);
    assert.equal(serialized.includes('Detalle privado que no debe salir'), false);
    assert.equal(serialized.includes('Motivo: ansiedad'), false);
  });

  it('skips invalid Calendar metadata without enqueueing a reminder', async () => {
    const harness = createHarness();
    applyMigrations(harness);
    await bootstrapPhoneHashIdentity(harness);
    let queuedMessages = 0;
    const env = createEnv(harness.db);
    env.REMINDER_QUEUE = {
      send: async () => {
        queuedMessages += 1;
      },
    } as unknown as Queue<ReminderQueueMessage>;

    await scheduleReminderDiscovery(env, new Date('2026-06-07T13:00:00.000Z'), {
      getAccessToken: async () => 'calendar-token',
      listEvents: async () => [
        {
          description: 'WA_PHONE: +54 9 11 0000-0000\nWA_PHONE:\nWA_NAME: Ana',
          id: 'event-duplicate-empty-phone',
          start: { dateTime: '2026-06-08T10:00:00-03:00' },
        },
      ],
    });

    const run = harness.sqlite
      .prepare('SELECT status, scanned_events, queued_messages, skipped_messages FROM reminder_runs')
      .get();
    const persistedMessages = harness.sqlite.prepare('SELECT COUNT(*) AS count FROM reminder_messages').get();

    assert.deepEqual(
      { ...run },
      {
        queued_messages: 0,
        scanned_events: 1,
        skipped_messages: 1,
        status: 'completed',
      },
    );
    assert.deepEqual({ ...persistedMessages }, { count: 0 });
    assert.equal(queuedMessages, 0);
  });
});
