import {
  DEFAULT_WHATSAPP_PROVIDER,
  isReminderAutomationEnabled,
  isReminderRetentionEnabled,
  normalizeRequired,
} from '../config.ts';
import { assertPhoneHashPepperIdentity } from '../db/phone-hash-identity.ts';
import { scheduleReminderDiscovery } from '../jobs/discover-reminders.ts';
import { secureEqualStrings } from '../security/hmac.ts';
import type { Env } from '../types.ts';
import { webhookJsonResponse } from '../webhooks/security.ts';
import { handleMetaWebhookPost, handleMetaWebhookVerify } from './meta-webhook.ts';
import { handleYCloudWebhookPost } from './ycloud-webhook.ts';

export const PHONE_HASH_IDENTITY_BOOTSTRAP_HEADER = 'X-Appointment-Reminders-Phone-Hash-Bootstrap';
export const REMINDER_TEST_TRIGGER_HEADER = 'X-Appointment-Reminders-Operations-Token';
export const REMINDER_TEST_SCHEDULED_AT_HEADER = 'X-Appointment-Reminders-Test-Scheduled-At';
export const REMINDER_TEST_DISCOVERY_PATH = '/ops/reminders/test-discovery';

export async function handleFetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === 'GET' && url.pathname === '/health') {
    try {
      const phoneHashPepper = normalizeRequired(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER');
      const bootstrapAuthorized = await secureEqualStrings(
        request.headers.get(PHONE_HASH_IDENTITY_BOOTSTRAP_HEADER)?.trim() ?? '',
        env.PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN?.trim() ?? '',
      );
      await assertPhoneHashPepperIdentity(env.REMINDERS_DB, phoneHashPepper, {
        allowInitialize: bootstrapAuthorized,
      });
      return webhookJsonResponse({
        automation_enabled: isReminderAutomationEnabled(env),
        ok: true,
        phone_hash_identity_ok: true,
        provider: env.WHATSAPP_PROVIDER?.trim().toLowerCase() || DEFAULT_WHATSAPP_PROVIDER,
        retention_enabled: isReminderRetentionEnabled(env),
        restricted_to_test_phone: Boolean(env.REMINDER_ONLY_PHONE?.trim()),
      });
    } catch {
      return webhookJsonResponse(
        {
          automation_enabled: isReminderAutomationEnabled(env),
          ok: false,
          phone_hash_identity_ok: false,
          provider: env.WHATSAPP_PROVIDER?.trim().toLowerCase() || DEFAULT_WHATSAPP_PROVIDER,
          retention_enabled: isReminderRetentionEnabled(env),
          restricted_to_test_phone: Boolean(env.REMINDER_ONLY_PHONE?.trim()),
        },
        503,
      );
    }
  }

  if (url.pathname === REMINDER_TEST_DISCOVERY_PATH) {
    if (request.method !== 'POST') {
      return webhookJsonResponse({ error: 'Method not allowed.' }, 405);
    }

    const authorized = await secureEqualStrings(
      request.headers.get(REMINDER_TEST_TRIGGER_HEADER)?.trim() ?? '',
      env.REMINDER_TEST_TRIGGER_TOKEN?.trim() ?? '',
    );
    if (!authorized) {
      return webhookJsonResponse({ error: 'Not found.' }, 404);
    }
    if (!env.REMINDER_ONLY_PHONE?.trim()) {
      return webhookJsonResponse({ error: 'Controlled test phone is required.' }, 409);
    }

    const now = new Date();
    const requestedScheduledAt = request.headers.get(REMINDER_TEST_SCHEDULED_AT_HEADER)?.trim();
    const scheduledAt = requestedScheduledAt ? new Date(requestedScheduledAt) : now;
    if (
      Number.isNaN(scheduledAt.getTime()) ||
      scheduledAt.getTime() < now.getTime() - 60 * 60 * 1000 ||
      scheduledAt.getTime() > now.getTime() + 48 * 60 * 60 * 1000
    ) {
      return webhookJsonResponse({ error: 'Invalid scheduled test time.' }, 400);
    }

    ctx?.waitUntil(scheduleReminderDiscovery(env, scheduledAt));
    return webhookJsonResponse({
      accepted: true,
      restricted_to_test_phone: true,
      scheduled_at: scheduledAt.toISOString(),
    });
  }

  if (url.pathname === '/webhooks/ycloud') {
    if (request.method === 'POST') {
      return await handleYCloudWebhookPost(request, env, ctx);
    }

    return webhookJsonResponse({ error: 'Method not allowed.' }, 405);
  }

  if (url.pathname === '/webhooks/meta') {
    if (request.method === 'GET') {
      return handleMetaWebhookVerify(request, env);
    }

    if (request.method === 'POST') {
      return await handleMetaWebhookPost(request, env);
    }

    return webhookJsonResponse({ error: 'Method not allowed.' }, 405);
  }

  return webhookJsonResponse({ error: 'Not found.' }, 404);
}
