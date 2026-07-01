import { normalizeRequired } from '../config.ts';
import { formatWhatsAppCloudRecipient } from '../domain/phones.ts';
import type { ReminderConfig, ReminderQueueMessage } from '../types.ts';
import { normalizeProviderFailureCode, type ProviderSendFailureClassification } from './failures.ts';

const META_MESSAGES_PATH = 'messages';

export interface MetaErrorBody {
  error?: {
    code?: number;
    error_data?: { details?: string };
    error_subcode?: number;
    message?: string;
    type?: string;
  };
}

interface MetaSendResponse extends MetaErrorBody {
  messages?: Array<{ id?: string; message_status?: string }>;
}

export type MetaSendFailureClassification = ProviderSendFailureClassification;

export function classifyMetaSendFailure(status: number, body: MetaErrorBody | null): MetaSendFailureClassification {
  const error = body?.error;
  const code = normalizeProviderFailureCode(error?.code, status);
  const messageParts = [error?.message, error?.error_data?.details, error?.type].filter(Boolean);
  const message = messageParts.join(' | ') || `HTTP ${status}`;
  const normalizedMessage = message.toLowerCase();
  const fatalCodes = new Set(['4', '17', '80007', '130429', '131048', '131049', '131056', '132000', '132001']);
  const fatal =
    status === 429 ||
    status >= 500 ||
    fatalCodes.has(code) ||
    normalizedMessage.includes('rate limit') ||
    normalizedMessage.includes('quality') ||
    normalizedMessage.includes('paused') ||
    normalizedMessage.includes('blocked') ||
    normalizedMessage.includes('template');

  return { code, fatal, message: `Meta WhatsApp send failure (code ${code}, HTTP ${status}).` };
}

export async function sendMetaTemplate(config: ReminderConfig, message: ReminderQueueMessage): Promise<string> {
  const accessToken = normalizeRequired(config.whatsappAccessToken, 'WHATSAPP_ACCESS_TOKEN');
  const phoneNumberId = normalizeRequired(config.whatsappPhoneNumberId, 'WHATSAPP_PHONE_NUMBER_ID');
  const response = await fetch(
    `https://graph.facebook.com/${config.whatsappGraphVersion}/${phoneNumberId}/${META_MESSAGES_PATH}`,
    {
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        template: {
          components: [
            {
              parameters: [
                { text: message.recipient_name, type: 'text' },
                { text: message.date_label, type: 'text' },
                { text: message.time_label, type: 'text' },
              ],
              type: 'body',
            },
            {
              index: '0',
              parameters: [{ payload: 'CONFIRMO', type: 'payload' }],
              sub_type: 'quick_reply',
              type: 'button',
            },
            {
              index: '1',
              parameters: [{ payload: 'NO_PUEDO_ASISTIR', type: 'payload' }],
              sub_type: 'quick_reply',
              type: 'button',
            },
          ],
          language: { code: message.template_language },
          name: message.template_name,
        },
        to: formatWhatsAppCloudRecipient(message.recipient_phone),
        type: 'template',
      }),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    },
  );
  const data = (await response.json()) as MetaSendResponse;
  const metaMessageId = data.messages?.[0]?.id;

  if (!response.ok || !metaMessageId) {
    const classification = classifyMetaSendFailure(response.status, data);
    throw Object.assign(new Error(classification.message), { classification });
  }

  return metaMessageId;
}
