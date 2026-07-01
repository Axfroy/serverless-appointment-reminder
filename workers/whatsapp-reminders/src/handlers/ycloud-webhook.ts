import { normalizeRequired } from '../config.ts';
import { updateReminderStatusFromYCloud } from '../db/reminder-messages.ts';
import { createReminderSafetyHold } from '../db/safety-holds.ts';
import { getProviderDeliveryStatus } from '../domain/reminders.ts';
import { logOperationalEvent } from '../observability/logging.ts';
import { classifyYCloudSendFailure, getYCloudMessageReference } from '../providers/ycloud.ts';
import type { Env } from '../types.ts';
import { processRecognizedInboundMessage } from '../webhooks/inbound.ts';
import { parseYCloudWebhookBody, type YCloudWebhookBody } from '../webhooks/payloads.ts';
import { readWebhookPayload, verifyYCloudSignature, webhookJsonResponse } from '../webhooks/security.ts';
import { dateFromProviderIsoTimestamp } from '../webhooks/timestamps.ts';

function samePhone(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false;
  return left.replace(/\D+/g, '') === right.replace(/\D+/g, '');
}

async function processYCloudWebhook(body: YCloudWebhookBody, env: Env, receivedAt: Date): Promise<void> {
  if (body.type === 'whatsapp.message.updated' && body.whatsappMessage) {
    const message = body.whatsappMessage;
    const nextStatus = getProviderDeliveryStatus(message.status);
    if (!nextStatus) return;
    if (message.from) {
      const senderPhone = normalizeRequired(env.YCLOUD_SENDER_PHONE, 'YCLOUD_SENDER_PHONE');
      if (!samePhone(message.from, senderPhone)) return;
    }
    const reference = getYCloudMessageReference(message);

    const failure =
      nextStatus === 'failed' ? classifyYCloudSendFailure(400, message) : { code: '', fatal: false, message: '' };
    const correlated = await updateReminderStatusFromYCloud(env.REMINDERS_DB, {
      failureCode: nextStatus === 'failed' ? failure.code : undefined,
      failureMessage: nextStatus === 'failed' ? failure.message : undefined,
      previousProviderMessageId: reference.previousProviderMessageId,
      providerMessageId: reference.providerMessageId,
      reminderId: reference.reminderId,
      status: nextStatus,
      updatedAt: dateFromProviderIsoTimestamp(message.updateTime || body.createTime, receivedAt),
    });

    if (correlated && nextStatus === 'failed' && failure.fatal) {
      await createReminderSafetyHold(env.REMINDERS_DB, failure.message, new Date());
    }
    logOperationalEvent(nextStatus === 'failed' ? 'error' : 'info', 'reminder.webhook.delivery_updated', {
      correlated,
      failure_code: nextStatus === 'failed' ? failure.code : undefined,
      provider: 'ycloud',
      reminder_id: reference.reminderId,
      result: correlated ? 'updated' : 'not_correlated',
      status: nextStatus,
    });
    return;
  }

  if (body.type === 'whatsapp.inbound_message.received' && body.whatsappInboundMessage) {
    const message = body.whatsappInboundMessage;
    const senderPhone = normalizeRequired(env.YCLOUD_SENDER_PHONE, 'YCLOUD_SENDER_PHONE');
    if (!message.to || !samePhone(message.to, senderPhone)) return;

    await processRecognizedInboundMessage(
      env.REMINDERS_DB,
      normalizeRequired(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER'),
      message,
      dateFromProviderIsoTimestamp(message.sendTime || body.createTime, receivedAt),
    );
  }
}

export async function handleYCloudWebhookPost(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
): Promise<Response> {
  const payload = await readWebhookPayload(request);
  if (payload === null) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'ycloud', result: 'payload_too_large' });
    return webhookJsonResponse({ error: 'Payload too large.' }, 413);
  }

  const secret = normalizeRequired(env.YCLOUD_WEBHOOK_SECRET, 'YCLOUD_WEBHOOK_SECRET');
  if (!(await verifyYCloudSignature(payload.bytes, request.headers.get('YCloud-Signature'), secret))) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'ycloud', result: 'invalid_signature' });
    return webhookJsonResponse({ error: 'Invalid signature.' }, 403);
  }

  const body = parseYCloudWebhookBody(payload.text);
  if (!body) {
    logOperationalEvent('warn', 'reminder.webhook.rejected', { provider: 'ycloud', result: 'invalid_payload' });
    return webhookJsonResponse({ error: 'Invalid payload.' }, 400);
  }

  void ctx;
  await processYCloudWebhook(body, env, new Date());

  return webhookJsonResponse({ received: true });
}
