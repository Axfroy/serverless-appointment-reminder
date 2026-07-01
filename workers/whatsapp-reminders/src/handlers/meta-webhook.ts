import { normalizeRequired } from '../config.ts';
import { updateReminderStatusByProviderId } from '../db/reminder-messages.ts';
import { getProviderDeliveryStatus } from '../domain/reminders.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import type { Env } from '../types.ts';
import { processRecognizedInboundMessage } from '../webhooks/inbound.ts';
import { parseMetaWebhookBody } from '../webhooks/payloads.ts';
import { readWebhookPayload, verifyMetaSignature, webhookJsonResponse } from '../webhooks/security.ts';
import { dateFromProviderUnixSeconds } from '../webhooks/timestamps.ts';

export async function handleMetaWebhookPost(request: Request, env: Env): Promise<Response> {
  const payload = await readWebhookPayload(request);
  if (payload === null) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'meta', result: 'payload_too_large' });
    return webhookJsonResponse({ error: 'Payload too large.' }, 413);
  }

  const appSecret = normalizeRequired(env.META_APP_SECRET, 'META_APP_SECRET');

  if (!(await verifyMetaSignature(request, appSecret, payload.bytes))) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'meta', result: 'invalid_signature' });
    return webhookJsonResponse({ error: 'Invalid signature.' }, 403);
  }

  const body = parseMetaWebhookBody(payload.text);
  if (!body) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'meta', result: 'invalid_payload' });
    return webhookJsonResponse({ error: 'Invalid payload.' }, 400);
  }
  const phoneNumberId = normalizeRequired(env.WHATSAPP_PHONE_NUMBER_ID, 'WHATSAPP_PHONE_NUMBER_ID');
  const receivedAt = new Date();

  for (const entry of body.entry) {
    for (const change of entry.changes) {
      if (change.value.metadata?.phone_number_id !== phoneNumberId) continue;

      for (const status of change.value?.statuses ?? []) {
        const nextStatus = getProviderDeliveryStatus(status.status);
        if (!status.id || !nextStatus) continue;

        const error = status.errors?.[0];
        const correlated = await updateReminderStatusByProviderId(env.REMINDERS_DB, {
          failureCode: error?.code ? String(error.code) : undefined,
          failureMessage: error ? `Meta delivery failure (code ${error.code || 'unknown'}).` : undefined,
          metaMessageId: status.id,
          status: nextStatus,
          updatedAt: dateFromProviderUnixSeconds(status.timestamp, receivedAt),
        });
        logOperationalEvent(nextStatus === 'failed' ? 'error' : 'info', 'reminder.webhook.delivery_updated', {
          correlated,
          failure_code: error?.code ? String(error.code) : undefined,
          provider: 'meta',
          result: correlated ? 'updated' : 'not_correlated',
          status: nextStatus,
        });
      }

      for (const inboundMessage of change.value?.messages ?? []) {
        await processRecognizedInboundMessage(
          env.REMINDERS_DB,
          normalizeRequired(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER'),
          inboundMessage,
          dateFromProviderUnixSeconds(inboundMessage.timestamp, receivedAt),
        );
      }
    }
  }

  return webhookJsonResponse({ ok: true });
}

export function handleMetaWebhookVerify(request: Request, env: Env): Response {
  const verifyToken = normalizeRequired(env.WHATSAPP_VERIFY_TOKEN, 'WHATSAPP_VERIFY_TOKEN');
  const url = new URL(request.url);
  const mode = url.searchParams.get('hub.mode');
  const token = url.searchParams.get('hub.verify_token');
  const challenge = url.searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === verifyToken && challenge) {
    return new Response(challenge, {
      headers: {
        'Cache-Control': 'no-store',
        'Content-Type': 'text/plain; charset=UTF-8',
      },
    });
  }

  return webhookJsonResponse({ error: 'Invalid webhook verification.' }, 403);
}
