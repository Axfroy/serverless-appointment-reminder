export interface Env {
  GOOGLE_CALENDAR_ID?: string;
  GOOGLE_SERVICE_ACCOUNT_EMAIL?: string;
  GOOGLE_PRIVATE_KEY?: string;
  META_APP_SECRET?: string;
  PHONE_HASH_IDENTITY_BOOTSTRAP_TOKEN?: string;
  PHONE_HASH_PEPPER?: string;
  REMINDER_AUTOMATION_ENABLED?: string;
  REMINDER_ONLY_PHONE?: string;
  REMINDER_TEST_TRIGGER_TOKEN?: string;
  REMINDER_QUEUE: Queue<ReminderQueueMessage>;
  REMINDER_RETENTION_ENABLED?: string;
  REMINDERS_DB: D1Database;
  SEND_DELAY_MS?: string;
  SEND_JITTER_MS?: string;
  MAX_MESSAGES_PER_RUN?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_GRAPH_VERSION?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_TEMPLATE_LANG?: string;
  WHATSAPP_TEMPLATE_NAME?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_PROVIDER?: string;
  YCLOUD_API_KEY?: string;
  YCLOUD_SENDER_PHONE?: string;
  YCLOUD_WEBHOOK_SECRET?: string;
}

export type WhatsAppProvider = 'meta' | 'ycloud';

export interface CalendarConfig {
  googleCalendarId: string;
  googlePrivateKey: string;
  googleServiceAccountEmail: string;
}

export interface ReminderConfig extends CalendarConfig {
  maxMessagesPerRun: number;
  metaAppSecret?: string;
  phoneHashPepper: string;
  sendDelayMs: number;
  sendJitterMs: number;
  whatsappAccessToken?: string;
  whatsappGraphVersion: string;
  whatsappPhoneNumberId?: string;
  whatsappProvider: WhatsAppProvider;
  whatsappTemplateLanguage: string;
  whatsappTemplateName: string;
  whatsappVerifyToken?: string;
  ycloudApiKey?: string;
  ycloudSenderPhone?: string;
  ycloudWebhookSecret?: string;
}

export interface ReminderQueueMessage {
  calendar_event_id: string;
  date_label: string;
  event_start_at: string;
  recipient_name: string;
  recipient_phone: string;
  reminder_id: string;
  template_language: string;
  template_name: string;
  time_label: string;
}

export interface GoogleCalendarEventDate {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

export interface GoogleCalendarEvent {
  description?: string;
  etag?: string;
  id?: string;
  start?: GoogleCalendarEventDate;
  status?: string;
  summary?: string;
}

export type ReminderMessageStatus = 'queued' | 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'skipped';

export interface ReminderFields {
  name: string;
  phone: string;
}

export interface DateWindow {
  targetDate: string;
  timeMax: string;
  timeMin: string;
}
