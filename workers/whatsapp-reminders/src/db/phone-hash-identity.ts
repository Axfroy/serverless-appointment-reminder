import { hmacBase64Url } from '../security/hmac.ts';

export const PHONE_HASH_PEPPER_FINGERPRINT_INPUT = 'appointment-reminders-reminders:phone-hash-pepper:v1';
export const PHONE_HASH_PEPPER_SETTING_KEY = 'phone_hash_pepper_fingerprint_v1';

export interface PhoneHashIdentityOptions {
  allowInitialize?: boolean;
  now?: Date;
}

export async function hashPhone(phone: string, pepper: string): Promise<string> {
  return await hmacBase64Url(pepper, phone);
}

export async function ensurePhoneHashPepperIdentity(
  db: D1Database,
  fingerprint: string,
  options: PhoneHashIdentityOptions = {},
): Promise<void> {
  const existing = await db
    .prepare('SELECT value FROM reminder_integrity_settings WHERE key = ?')
    .bind(PHONE_HASH_PEPPER_SETTING_KEY)
    .first<{ value: string }>();

  if (existing) {
    if (existing.value !== fingerprint) {
      throw new Error('PHONE_HASH_PEPPER does not match the persisted identity.');
    }
    return;
  }

  if (!options.allowInitialize) {
    throw new Error('PHONE_HASH_PEPPER identity is not initialized.');
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO reminder_integrity_settings (key, value, created_at)
       VALUES (?, ?, ?)`,
    )
    .bind(PHONE_HASH_PEPPER_SETTING_KEY, fingerprint, (options.now ?? new Date()).toISOString())
    .run();

  const initialized = await db
    .prepare('SELECT value FROM reminder_integrity_settings WHERE key = ?')
    .bind(PHONE_HASH_PEPPER_SETTING_KEY)
    .first<{ value: string }>();

  if (!initialized || initialized.value !== fingerprint) {
    throw new Error('PHONE_HASH_PEPPER identity could not be initialized safely.');
  }
}

export async function assertPhoneHashPepperIdentity(
  db: D1Database,
  pepper: string,
  options: PhoneHashIdentityOptions = {},
): Promise<void> {
  const fingerprint = await hashPhone(PHONE_HASH_PEPPER_FINGERPRINT_INPUT, pepper);
  await ensurePhoneHashPepperIdentity(db, fingerprint, options);
}
