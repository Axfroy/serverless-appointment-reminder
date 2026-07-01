import type { ReminderFields } from '../types.ts';
import { normalizeWhatsAppPhone } from './phones.ts';

const MAX_OPERATIONAL_NAME_LENGTH = 60;
const OPERATIONAL_NAME_PATTERN =
  /^\p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*(?: \p{L}[\p{L}\p{M}]*(?:['’-][\p{L}\p{M}]+)*){0,3}$/u;

export type ReminderFieldIssue =
  | 'duplicate_whatsapp_data'
  | 'invalid_operational_name'
  | 'invalid_whatsapp_phone'
  | 'missing_whatsapp_data';

export interface ReminderFieldInspection {
  fields: ReminderFields | null;
  issue: ReminderFieldIssue | null;
}

function stripCalendarDescriptionMarkup(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\r\n?/g, '\n');
}

function normalizeSingleLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function normalizeOperationalName(value: string): string | null {
  const name = normalizeSingleLine(value);
  if (name.length < 2 || name.length > MAX_OPERATIONAL_NAME_LENGTH || !OPERATIONAL_NAME_PATTERN.test(name)) {
    return null;
  }
  return name;
}

export function inspectReminderFields(description: string | undefined): ReminderFieldInspection {
  if (!description) return { fields: null, issue: 'missing_whatsapp_data' };

  const fields = new Map<string, string>();
  const normalizedDescription = stripCalendarDescriptionMarkup(description);

  for (const line of normalizedDescription.split('\n')) {
    const match = line.match(/^\s*(WA_PHONE|WA_NAME)\s*:\s*(.*?)\s*$/i);
    if (match) {
      const key = match[1].toUpperCase();
      if (fields.has(key)) return { fields: null, issue: 'duplicate_whatsapp_data' };
      fields.set(key, normalizeSingleLine(match[2]));
    }
  }

  const rawPhone = fields.get('WA_PHONE') ?? '';
  const rawName = fields.get('WA_NAME') ?? '';
  if (!rawPhone || !rawName) return { fields: null, issue: 'missing_whatsapp_data' };

  const phone = normalizeWhatsAppPhone(rawPhone);
  if (!phone) return { fields: null, issue: 'invalid_whatsapp_phone' };

  const name = normalizeOperationalName(rawName);
  if (!name) return { fields: null, issue: 'invalid_operational_name' };

  return { fields: { name, phone }, issue: null };
}

export function extractReminderFields(description: string | undefined): ReminderFields | null {
  return inspectReminderFields(description).fields;
}
