export function normalizeWhatsAppPhone(value: string): string | null {
  const trimmed = value.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D+/g, '');

  if (!digits) return null;
  if (hasPlus && `+${digits}` !== trimmed.replace(/[\s().-]+/g, '')) return null;

  const e164Digits = digits.startsWith('549') ? digits : digits.startsWith('54') ? `549${digits.slice(2)}` : digits;
  if (!/^549\d{10}$/.test(e164Digits)) return null;

  return `+${e164Digits}`;
}

export function formatWhatsAppCloudRecipient(value: string): string {
  const digits = value.replace(/\D+/g, '');

  if (/^549\d{10}$/.test(digits)) {
    return `54${digits.slice(3)}`;
  }

  return digits;
}

export function formatYCloudPhone(value: string): string {
  const phone = normalizeWhatsAppPhone(value);
  if (!phone) {
    throw new Error('YCloud phone numbers must be valid Argentine E.164 numbers.');
  }

  return phone;
}
