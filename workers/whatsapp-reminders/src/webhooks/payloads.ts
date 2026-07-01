import type { InboundMessage } from '../domain/replies.ts';
import type { YCloudMessageUpdate } from '../providers/ycloud.ts';

export interface MetaWebhookBody {
  entry: Array<{
    changes: Array<{
      value: {
        messages?: InboundMessage[];
        metadata?: {
          phone_number_id?: string;
        };
        statuses?: Array<{
          errors?: Array<{ code?: number; message?: string; title?: string }>;
          id?: string;
          status?: string;
          timestamp?: string;
        }>;
      };
    }>;
  }>;
}

export interface YCloudWebhookBody {
  apiVersion?: string;
  createTime?: string;
  id?: string;
  type: string;
  whatsappInboundMessage?: InboundMessage & {
    sendTime?: string;
    to?: string;
  };
  whatsappMessage?: YCloudMessageUpdate;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isRecordArray(value: unknown): value is Array<Record<string, unknown>> {
  return Array.isArray(value) && value.every(isRecord);
}

function hasOptionalString(value: Record<string, unknown>, key: string): boolean {
  return value[key] === undefined || typeof value[key] === 'string';
}

function hasOptionalNumber(value: Record<string, unknown>, key: string): boolean {
  return value[key] === undefined || typeof value[key] === 'number';
}

function isReplyOption(value: unknown): boolean {
  return isRecord(value) && hasOptionalString(value, 'id') && hasOptionalString(value, 'title');
}

function isInboundMessage(value: unknown): value is InboundMessage {
  if (!isRecord(value) || !['from', 'id', 'timestamp', 'type', 'wamid'].every((key) => hasOptionalString(value, key))) {
    return false;
  }

  if (
    value.context !== undefined &&
    (!isRecord(value.context) ||
      !hasOptionalString(value.context, 'id') ||
      !hasOptionalString(value.context, 'message_id'))
  ) {
    return false;
  }
  if (value.text !== undefined && (!isRecord(value.text) || !hasOptionalString(value.text, 'body'))) return false;
  if (
    value.button !== undefined &&
    (!isRecord(value.button) || !hasOptionalString(value.button, 'payload') || !hasOptionalString(value.button, 'text'))
  ) {
    return false;
  }
  if (value.interactive !== undefined) {
    if (!isRecord(value.interactive) || !hasOptionalString(value.interactive, 'type')) return false;
    if (value.interactive.button_reply !== undefined && !isReplyOption(value.interactive.button_reply)) return false;
    if (value.interactive.list_reply !== undefined && !isReplyOption(value.interactive.list_reply)) return false;
  }

  return true;
}

function isMetaStatus(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasOptionalString(value, 'id') ||
    !hasOptionalString(value, 'status') ||
    !hasOptionalString(value, 'timestamp')
  ) {
    return false;
  }
  if (value.errors === undefined) return true;
  if (!isRecordArray(value.errors)) return false;

  return value.errors.every(
    (error) =>
      hasOptionalNumber(error, 'code') && hasOptionalString(error, 'message') && hasOptionalString(error, 'title'),
  );
}

function isYCloudMessageUpdate(value: unknown): value is YCloudMessageUpdate {
  return (
    isRecord(value) &&
    ['externalId', 'from', 'id', 'status', 'updateTime', 'wamid'].every((key) => hasOptionalString(value, key))
  );
}

export function parseMetaWebhookBody(rawBody: string): MetaWebhookBody | null {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }

  if (!isRecord(body) || !isRecordArray(body.entry)) return null;
  for (const entry of body.entry) {
    if (!isRecordArray(entry.changes)) return null;

    for (const change of entry.changes) {
      if (!isRecord(change.value)) return null;
      if (change.value.messages !== undefined) {
        if (!Array.isArray(change.value.messages) || !change.value.messages.every(isInboundMessage)) return null;
      }
      if (change.value.statuses !== undefined) {
        if (!Array.isArray(change.value.statuses) || !change.value.statuses.every(isMetaStatus)) return null;
      }
      if (
        change.value.metadata !== undefined &&
        (!isRecord(change.value.metadata) || !hasOptionalString(change.value.metadata, 'phone_number_id'))
      ) {
        return null;
      }
    }
  }

  return body as unknown as MetaWebhookBody;
}

export function parseYCloudWebhookBody(rawBody: string): YCloudWebhookBody | null {
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }

  if (
    !isRecord(body) ||
    typeof body.type !== 'string' ||
    !['apiVersion', 'createTime', 'id'].every((key) => hasOptionalString(body, key))
  ) {
    return null;
  }
  if (body.whatsappMessage !== undefined && !isYCloudMessageUpdate(body.whatsappMessage)) return null;
  if (body.whatsappInboundMessage !== undefined) {
    const inboundMessage = body.whatsappInboundMessage;
    if (
      !isRecord(inboundMessage) ||
      !isInboundMessage(inboundMessage) ||
      !hasOptionalString(inboundMessage, 'sendTime') ||
      !hasOptionalString(inboundMessage, 'to')
    ) {
      return null;
    }
  }
  if (body.type === 'whatsapp.message.updated' && !isYCloudMessageUpdate(body.whatsappMessage)) return null;
  if (body.type === 'whatsapp.inbound_message.received' && !isInboundMessage(body.whatsappInboundMessage)) return null;

  return body as unknown as YCloudWebhookBody;
}
