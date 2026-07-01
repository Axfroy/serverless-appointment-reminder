import { normalizeRequired } from '../config.ts';
import { formatYCloudPhone } from '../domain/phones.ts';
import type { ReminderConfig, ReminderQueueMessage } from '../types.ts';
import { normalizeProviderFailureCode, type ProviderSendFailureClassification } from './failures.ts';

const YCLOUD_MESSAGES_URL = 'https://api.ycloud.com/v2/whatsapp/messages';

export interface YCloudApiErrorBody {
  error?: {
    code?: string | number;
    message?: string;
    type?: string;
  };
  errorCode?: string;
  errorMessage?: string;
  whatsappApiError?: {
    code?: string | number;
    error_data?: { details?: string };
    message?: string;
    type?: string;
  };
}

interface YCloudSendResponse extends YCloudApiErrorBody {
  externalId?: string;
  id?: string;
  status?: string;
  wamid?: string;
}

export interface YCloudMessageUpdate extends YCloudApiErrorBody {
  externalId?: string;
  from?: string;
  id?: string;
  status?: string;
  updateTime?: string;
  wamid?: string;
}

export type YCloudSendFailureClassification = ProviderSendFailureClassification;

export interface YCloudTemplatePayload {
  externalId: string;
  filterBlocked: true;
  filterUnsubscribed: true;
  from: string;
  template: {
    components: Array<{
      index?: number;
      parameters: Array<{ payload?: string; text?: string; type: 'payload' | 'text' }>;
      sub_type?: 'quick_reply';
      type: 'body' | 'button';
    }>;
    language: { code: string; policy: 'deterministic' };
    name: string;
  };
  to: string;
  type: 'template';
}

export interface YCloudMessageReference {
  previousProviderMessageId?: string;
  providerMessageId?: string;
  reminderId?: string;
}

export function getYCloudMessageReference(message: YCloudMessageUpdate): YCloudMessageReference {
  const reference: YCloudMessageReference = {
    providerMessageId: message.wamid || message.id,
    reminderId: message.externalId,
  };

  if (message.wamid && message.id && message.wamid !== message.id) {
    reference.previousProviderMessageId = message.id;
  }

  return reference;
}

export function classifyYCloudSendFailure(
  status: number,
  body: YCloudApiErrorBody | null,
): YCloudSendFailureClassification {
  const code = normalizeProviderFailureCode(
    body?.errorCode || body?.error?.code || body?.whatsappApiError?.code,
    status,
  );
  const messageParts = [
    body?.errorMessage,
    body?.error?.message,
    body?.whatsappApiError?.message,
    body?.whatsappApiError?.error_data?.details,
    body?.error?.type,
  ].filter(Boolean);
  const message = messageParts.join(' | ') || `HTTP ${status}`;
  const normalizedMessage = message.toLowerCase();
  const fatalCodes = new Set(['4', '17', '80007', '130429', '131048', '131049', '131056', '132000', '132001']);
  const fatal =
    status === 401 ||
    status === 403 ||
    status === 429 ||
    status >= 500 ||
    fatalCodes.has(code) ||
    normalizedMessage.includes('api key') ||
    normalizedMessage.includes('authentication') ||
    normalizedMessage.includes('rate limit') ||
    normalizedMessage.includes('sender') ||
    normalizedMessage.includes('template') ||
    normalizedMessage.includes('quality') ||
    normalizedMessage.includes('paused');

  return { code, fatal, message: `YCloud WhatsApp send failure (code ${code}, HTTP ${status}).` };
}

export function buildYCloudTemplatePayload(senderPhone: string, message: ReminderQueueMessage): YCloudTemplatePayload {
  return {
    externalId: message.reminder_id,
    filterBlocked: true,
    filterUnsubscribed: true,
    from: formatYCloudPhone(senderPhone),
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
      language: { code: message.template_language, policy: 'deterministic' },
      name: message.template_name,
    },
    to: formatYCloudPhone(message.recipient_phone),
    type: 'template',
  };
}

export async function sendYCloudTemplate(config: ReminderConfig, message: ReminderQueueMessage): Promise<string> {
  const apiKey = normalizeRequired(config.ycloudApiKey, 'YCLOUD_API_KEY');
  const senderPhone = normalizeRequired(config.ycloudSenderPhone, 'YCLOUD_SENDER_PHONE');
  const response = await fetch(YCLOUD_MESSAGES_URL, {
    body: JSON.stringify(buildYCloudTemplatePayload(senderPhone, message)),
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
    },
    method: 'POST',
  });
  const data = (await response.json()) as YCloudSendResponse;
  const providerMessageId = data.wamid || data.id;

  if (!response.ok || !providerMessageId) {
    const classification = classifyYCloudSendFailure(response.status, data);
    throw Object.assign(new Error(classification.message), { classification });
  }

  return providerMessageId;
}
