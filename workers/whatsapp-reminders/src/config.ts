import { formatYCloudPhone, normalizeWhatsAppPhone } from './domain/phones.ts';
import type { Env, ReminderConfig, WhatsAppProvider } from './types.ts';

export const DEFAULT_SEND_DELAY_MS = 30_000;
export const DEFAULT_SEND_JITTER_MS = 5_000;
export const DEFAULT_MAX_MESSAGES_PER_RUN = 30;
export const DEFAULT_WHATSAPP_GRAPH_VERSION = 'v24.0';
export const DEFAULT_TEMPLATE_LANGUAGE = 'es_AR';
export const DEFAULT_WHATSAPP_PROVIDER = 'meta';

export function normalizeRequired(value: string | undefined, name: string): string {
  const normalized = value?.trim() ?? '';
  if (!normalized) {
    throw new Error(`${name} is required.`);
  }

  return normalized;
}

function parseIntegerSetting(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;

  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

export function isReminderAutomationEnabled(env: Pick<Env, 'REMINDER_AUTOMATION_ENABLED'>): boolean {
  return env.REMINDER_AUTOMATION_ENABLED?.trim().toLowerCase() === 'true';
}

export function isReminderRetentionEnabled(env: Pick<Env, 'REMINDER_RETENTION_ENABLED'>): boolean {
  return env.REMINDER_RETENTION_ENABLED?.trim().toLowerCase() === 'true';
}

export function getReminderOnlyPhone(env: Pick<Env, 'REMINDER_ONLY_PHONE'>): string | null {
  const value = env.REMINDER_ONLY_PHONE?.trim();
  if (!value) return null;

  const phone = normalizeWhatsAppPhone(value);
  if (!phone) {
    throw new Error('REMINDER_ONLY_PHONE must be a valid Argentine WhatsApp phone.');
  }

  return phone;
}

function readWhatsAppProvider(value: string | undefined): WhatsAppProvider {
  const provider = value?.trim().toLowerCase() || DEFAULT_WHATSAPP_PROVIDER;
  if (provider !== 'meta' && provider !== 'ycloud') {
    throw new Error('WHATSAPP_PROVIDER must be either "meta" or "ycloud".');
  }

  return provider;
}

export function readReminderConfig(env: Env): ReminderConfig {
  const whatsappProvider = readWhatsAppProvider(env.WHATSAPP_PROVIDER);
  const config: ReminderConfig = {
    googleCalendarId: normalizeRequired(env.GOOGLE_CALENDAR_ID, 'GOOGLE_CALENDAR_ID'),
    googlePrivateKey: normalizeRequired(env.GOOGLE_PRIVATE_KEY, 'GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n'),
    googleServiceAccountEmail: normalizeRequired(
      env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      'GOOGLE_SERVICE_ACCOUNT_EMAIL',
    ).toLowerCase(),
    maxMessagesPerRun: parseIntegerSetting(env.MAX_MESSAGES_PER_RUN, DEFAULT_MAX_MESSAGES_PER_RUN, 1, 30),
    metaAppSecret: env.META_APP_SECRET?.trim(),
    phoneHashPepper: normalizeRequired(env.PHONE_HASH_PEPPER, 'PHONE_HASH_PEPPER'),
    sendDelayMs: parseIntegerSetting(env.SEND_DELAY_MS, DEFAULT_SEND_DELAY_MS, 15_000, 600_000),
    sendJitterMs: parseIntegerSetting(env.SEND_JITTER_MS, DEFAULT_SEND_JITTER_MS, 0, 60_000),
    whatsappAccessToken: env.WHATSAPP_ACCESS_TOKEN?.trim(),
    whatsappGraphVersion: (env.WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_WHATSAPP_GRAPH_VERSION).replace(/^\/+/, ''),
    whatsappPhoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID?.trim(),
    whatsappProvider,
    whatsappTemplateLanguage: env.WHATSAPP_TEMPLATE_LANG?.trim() || DEFAULT_TEMPLATE_LANGUAGE,
    whatsappTemplateName: normalizeRequired(env.WHATSAPP_TEMPLATE_NAME, 'WHATSAPP_TEMPLATE_NAME'),
    whatsappVerifyToken: env.WHATSAPP_VERIFY_TOKEN?.trim(),
    ycloudApiKey: env.YCLOUD_API_KEY?.trim(),
    ycloudSenderPhone: env.YCLOUD_SENDER_PHONE?.trim(),
    ycloudWebhookSecret: env.YCLOUD_WEBHOOK_SECRET?.trim(),
  };

  if (whatsappProvider === 'meta') {
    config.whatsappAccessToken = normalizeRequired(config.whatsappAccessToken, 'WHATSAPP_ACCESS_TOKEN');
    config.whatsappPhoneNumberId = normalizeRequired(config.whatsappPhoneNumberId, 'WHATSAPP_PHONE_NUMBER_ID');
  } else {
    config.ycloudApiKey = normalizeRequired(config.ycloudApiKey, 'YCLOUD_API_KEY');
    config.ycloudSenderPhone = formatYCloudPhone(normalizeRequired(config.ycloudSenderPhone, 'YCLOUD_SENDER_PHONE'));
  }

  return config;
}
