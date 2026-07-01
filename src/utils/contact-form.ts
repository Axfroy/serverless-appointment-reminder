import type { ContactFormFieldErrors, ContactFormRequestPayload } from './types';

export interface ContactFormNormalizedValues {
  tutor_nombre: string;
  nino_nombre: string;
  nino_edad: string;
  email: string;
  telefono: string;
  motivo: string;
  autorizacion_contacto: 'on' | '';
  cta_variant: string;
  'bot-field': string;
}

export interface ContactFormValidationResult {
  values: ContactFormNormalizedValues;
  fieldErrors: ContactFormFieldErrors;
  isValid: boolean;
}

export interface ArgentinePhoneState {
  localDigits: string;
  display: string;
  canonical: string;
}

export const CONTACT_FIELD_LIMITS = {
  nameMin: 2,
  nameMax: 30,
  emailMax: 40,
  phoneLocalDigits: 10,
  childAgeMax: 21,
  reasonMin: 5,
  reasonMax: 100,
  payloadMaxBytes: 16_384,
} as const;

const ZERO_WIDTH_REGEX = new RegExp(String.raw`[\u200B-\u200D\uFEFF]`, 'g');
const SINGLE_LINE_CONTROL_REGEX = new RegExp(String.raw`[\u0000-\u001F\u007F-\u009F]`, 'g');
const MULTILINE_CONTROL_REGEX = new RegExp(String.raw`[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]`, 'g');
const NAME_REGEX = /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u;
const MOTIVO_REGEX = /^[\p{L}\p{M}\p{N} .,;:()¿?¡!'"-]+(?:\n[\p{L}\p{M}\p{N} .,;:()¿?¡!'"-]+)*$/u;
const CANONICAL_PHONE_REGEX = /^\+549\d{10}$/;

function toString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeUnicode(value: string): string {
  try {
    return value.normalize('NFC');
  } catch {
    return value;
  }
}

export function normalizeSingleLineInput(value: string): string {
  return normalizeUnicode(value)
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(SINGLE_LINE_CONTROL_REGEX, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function sanitizeNameInput(
  value: string,
  options: {
    preserveTrailingSpace?: boolean;
  } = {},
): string {
  const sanitized = normalizeUnicode(value)
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(SINGLE_LINE_CONTROL_REGEX, '')
    .replace(/[^\p{L}\p{M}\s]+/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/^\s+/, '');

  if (options.preserveTrailingSpace) {
    return sanitized;
  }

  return sanitized.trim();
}

export function normalizeMultilineInput(value: string): string {
  const normalized = normalizeUnicode(value)
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(/\r\n?/g, '\n')
    .replace(MULTILINE_CONTROL_REGEX, '');

  return normalized
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function normalizeOptionalInline(value: unknown): string {
  return normalizeSingleLineInput(toString(value));
}

function normalizeOptionalMultiline(value: unknown): string {
  return normalizeMultilineInput(toString(value));
}

function normalizeEmailInput(value: unknown): string {
  return normalizeUnicode(toString(value))
    .replace(ZERO_WIDTH_REGEX, '')
    .replace(SINGLE_LINE_CONTROL_REGEX, '')
    .toLowerCase();
}

function getDigits(value: string): string {
  return value.replace(/\D+/g, '');
}

function trimKnownPhonePrefix(digits: string): string {
  if (digits.startsWith('549') && digits.length >= 13) {
    return digits.slice(3);
  }

  if (digits.startsWith('54') && digits.length >= 12) {
    return digits.slice(2);
  }

  if (digits.startsWith('9') && digits.length >= 11) {
    return digits.slice(1);
  }

  if (digits.startsWith('0') && digits.length >= 11) {
    return digits.slice(1);
  }

  return digits;
}

export function coerceArgentinePhoneInput(value: string): string {
  return trimKnownPhonePrefix(getDigits(normalizeSingleLineInput(value))).slice(
    0,
    CONTACT_FIELD_LIMITS.phoneLocalDigits,
  );
}

export function formatArgentinePhoneInput(value: string): string {
  const digits = coerceArgentinePhoneInput(value);
  if (!digits) return '';

  const usesMetroPattern = digits.startsWith('11');
  const areaLength = usesMetroPattern ? 2 : 3;
  const middleLength = usesMetroPattern ? 4 : 3;
  const area = digits.slice(0, areaLength);
  const middle = digits.slice(areaLength, areaLength + middleLength);
  const tail = digits.slice(areaLength + middleLength);

  if (!middle) return area;
  if (!tail) return `${area} ${middle}`;

  return `${area} ${middle}-${tail}`;
}

export function canonicalizeArgentinePhone(value: string): string {
  const digits = trimKnownPhonePrefix(getDigits(normalizeSingleLineInput(value)));
  if (digits.length !== CONTACT_FIELD_LIMITS.phoneLocalDigits) {
    return '';
  }

  return `+549${digits}`;
}

export function getArgentinePhoneState(value: string): ArgentinePhoneState {
  const localDigits = coerceArgentinePhoneInput(value);

  return {
    localDigits,
    display: formatArgentinePhoneInput(localDigits),
    canonical: localDigits.length === CONTACT_FIELD_LIMITS.phoneLocalDigits ? `+549${localDigits}` : '',
  };
}

export function isValidEmail(value: string): boolean {
  if (!value || value.length > CONTACT_FIELD_LIMITS.emailMax || /\s/.test(value)) {
    return false;
  }

  const parts = value.split('@');
  if (parts.length !== 2) {
    return false;
  }

  const [localPart, domain] = parts;
  if (!localPart || !domain) {
    return false;
  }

  if (
    localPart.startsWith('.') ||
    localPart.endsWith('.') ||
    localPart.includes('..') ||
    domain.startsWith('.') ||
    domain.endsWith('.') ||
    domain.includes('..')
  ) {
    return false;
  }

  if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(localPart)) {
    return false;
  }

  const labels = domain.split('.');
  if (labels.length < 2) {
    return false;
  }

  if (
    labels.some(
      (label) =>
        !label || label.length > 63 || label.startsWith('-') || label.endsWith('-') || !/^[A-Za-z0-9-]+$/.test(label),
    )
  ) {
    return false;
  }

  const topLevelLabel = labels.at(-1) ?? '';
  return topLevelLabel.length >= 2;
}

function validateName(value: string, label: string, required: boolean): string | undefined {
  if (!value) {
    return required ? `Ingresá ${label.toLowerCase()}.` : undefined;
  }

  if (value.length < CONTACT_FIELD_LIMITS.nameMin) {
    return `${label} debe tener al menos ${CONTACT_FIELD_LIMITS.nameMin} caracteres.`;
  }

  if (value.length > CONTACT_FIELD_LIMITS.nameMax) {
    return `${label} no puede superar ${CONTACT_FIELD_LIMITS.nameMax} caracteres.`;
  }

  if (!NAME_REGEX.test(value)) {
    return `${label} solo puede incluir letras y espacios.`;
  }

  return undefined;
}

function validateReason(value: string): string | undefined {
  if (!value) {
    return 'Contanos brevemente el motivo de consulta.';
  }

  if (value.length < CONTACT_FIELD_LIMITS.reasonMin) {
    return `El motivo debe tener al menos ${CONTACT_FIELD_LIMITS.reasonMin} caracteres.`;
  }

  if (value.length > CONTACT_FIELD_LIMITS.reasonMax) {
    return `El motivo no puede superar ${CONTACT_FIELD_LIMITS.reasonMax} caracteres.`;
  }

  if (!MOTIVO_REGEX.test(value)) {
    return 'Usá texto simple, sin símbolos especiales ni enlaces.';
  }

  return undefined;
}

export function normalizeContactFormValues(
  input: Partial<Record<keyof ContactFormRequestPayload, unknown>>,
): ContactFormNormalizedValues {
  const rawPhone = normalizeOptionalInline(input.telefono);
  const canonicalPhone = canonicalizeArgentinePhone(rawPhone);

  return {
    tutor_nombre: normalizeOptionalInline(input.tutor_nombre),
    nino_nombre: normalizeOptionalInline(input.nino_nombre),
    nino_edad: getDigits(normalizeOptionalInline(input.nino_edad)).slice(0, 2),
    email: normalizeEmailInput(input.email),
    telefono: canonicalPhone || rawPhone,
    motivo: normalizeOptionalMultiline(input.motivo),
    autorizacion_contacto: toString(input.autorizacion_contacto) === 'on' ? 'on' : '',
    cta_variant: normalizeOptionalInline(input.cta_variant),
    'bot-field': normalizeOptionalInline(input['bot-field']),
  };
}

export function validateContactFormValues(values: ContactFormNormalizedValues): ContactFormFieldErrors {
  const fieldErrors: ContactFormFieldErrors = {};

  const tutorNameError = validateName(values.tutor_nombre, 'Nombre completo', true);
  if (tutorNameError) fieldErrors.tutor_nombre = tutorNameError;

  const childNameError = validateName(values.nino_nombre, 'El nombre del niño/a', false);
  if (childNameError) fieldErrors.nino_nombre = childNameError;

  if (!values.email) {
    fieldErrors.email = 'Ingresá tu correo electrónico.';
  } else if (!isValidEmail(values.email)) {
    fieldErrors.email = 'Ingresá un correo electrónico válido.';
  }

  if (!values.telefono) {
    fieldErrors.telefono = 'Ingresá un teléfono de contacto.';
  } else if (!CANONICAL_PHONE_REGEX.test(values.telefono)) {
    fieldErrors.telefono = 'Ingresá los 10 dígitos locales. Ej: 11 2233-4455.';
  }

  if (values.nino_edad) {
    const childAge = Number(values.nino_edad);
    if (!Number.isInteger(childAge) || childAge < 0 || childAge > CONTACT_FIELD_LIMITS.childAgeMax) {
      fieldErrors.nino_edad = `Ingresá una edad válida entre 0 y ${CONTACT_FIELD_LIMITS.childAgeMax}.`;
    }
  }

  const reasonError = validateReason(values.motivo);
  if (reasonError) fieldErrors.motivo = reasonError;

  if (!values.autorizacion_contacto) {
    fieldErrors.autorizacion_contacto = 'Necesitás aceptar la autorización de contacto.';
  }

  return fieldErrors;
}

export function validateContactFormSubmission(
  input: Partial<Record<keyof ContactFormRequestPayload, unknown>>,
): ContactFormValidationResult {
  const values = normalizeContactFormValues(input);
  const fieldErrors = validateContactFormValues(values);

  return {
    values,
    fieldErrors,
    isValid: Object.keys(fieldErrors).length === 0,
  };
}
