import { canonicalizeArgentinePhone, normalizeSingleLineInput, isValidEmail } from './contact-form';

export type IntakeLinkStatus = 'pending' | 'locked' | 'submitted' | 'revoked';
export type IntakeRelationship = 'madre' | 'padre' | 'tutor' | 'otro';
export type InvoiceTaxCondition =
  | 'consumidor_final'
  | 'monotributo'
  | 'responsable_inscripto'
  | 'exento'
  | 'no_informa';

export interface IntakeLinkRow {
  id: string;
  token_hash: string;
  status: IntakeLinkStatus;
  created_at: string;
  created_by_email: string;
  expires_at: string;
  locked_until: string | null;
  submitted_at: string | null;
  revoked_at: string | null;
  revoked_by_email: string | null;
  reference_label: string;
}

export interface IntakeLinkPublic {
  id: string;
  status: IntakeLinkStatus;
  created_by_email: string;
  expires_at: string;
  locked_until: string | null;
  reference_label: string;
  is_expired: boolean;
}

export type IntakeLinkPublicSource = Pick<
  IntakeLinkRow,
  'id' | 'status' | 'created_by_email' | 'expires_at' | 'locked_until' | 'reference_label'
>;

export interface IntakeAdminCreateValues {
  reference_label: string;
  expires_in_days: number;
}

export interface IntakeAdminCreateValidationResult {
  values: IntakeAdminCreateValues;
  fieldErrors: Partial<Record<keyof IntakeAdminCreateValues, string>>;
  isValid: boolean;
}

export interface IntakeFormNormalizedValues {
  token: string;
  adulto_nombre: string;
  adulto_documento: string;
  adulto_email: string;
  adulto_telefono: string;
  adulto_vinculo: IntakeRelationship | '';
  paciente_nombre: string;
  paciente_fecha_nacimiento: string;
  paciente_obra_social: string;
  necesita_factura: 'on' | '';
  factura_nombre: string;
  factura_identificacion: string;
  factura_condicion_iva: InvoiceTaxCondition | '';
  factura_domicilio: string;
  factura_email: string;
  autorizacion_datos: 'on' | '';
  confirmacion_urgencias: 'on' | '';
  'bot-field': string;
}

export interface IntakeFormValidationResult {
  values: IntakeFormNormalizedValues;
  fieldErrors: Partial<Record<keyof IntakeFormNormalizedValues, string>>;
  isValid: boolean;
}

export const INTAKE_FIELD_LIMITS = {
  adminLabelMin: 2,
  adminLabelMax: 80,
  nameMin: 2,
  nameMax: 60,
  documentMax: 11,
  emailMax: 80,
  healthPlanMax: 80,
  invoiceAddressMax: 120,
  payloadMaxBytes: 24_576,
  tokenBytes: 32,
  tokenLength: 43,
  defaultExpiryDays: 14,
  maxExpiryDays: 30,
  lockMinutes: 10,
} as const;

const textEncoder = new TextEncoder();
const TOKEN_REGEX = /^[A-Za-z0-9_-]{43}$/;
const INTAKE_LINK_ID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NAME_REGEX = /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u;
const ADMIN_LABEL_REGEX = /^[\p{L}\p{M}\p{N} .,'-]+$/u;
const SIMPLE_TEXT_REGEX = /^[\p{L}\p{M}\p{N} .,'°º/-]+$/u;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const RELATIONSHIP_VALUES = new Set<IntakeRelationship>(['madre', 'padre', 'tutor', 'otro']);
const TAX_CONDITION_VALUES = new Set<InvoiceTaxCondition>([
  'consumidor_final',
  'monotributo',
  'responsable_inscripto',
  'exento',
  'no_informa',
]);
const TAX_CONDITION_LABELS = {
  consumidor_final: 'Consumidor final',
  monotributo: 'Monotributo',
  responsable_inscripto: 'Responsable inscripto',
  exento: 'Exento',
  no_informa: 'No informa',
} as const satisfies Record<InvoiceTaxCondition, string>;

function toString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normalizeOptionalInline(value: unknown): string {
  return normalizeSingleLineInput(toString(value));
}

function normalizeEmail(value: unknown): string {
  return normalizeOptionalInline(value).toLowerCase();
}

function digitsOnly(value: string): string {
  return value.replace(/\D+/g, '');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function parseAllowedAdminEmails(value: string | undefined): string[] {
  return [
    ...new Set(
      (value ?? '')
        .split(',')
        .map((email) => normalizeEmail(email))
        .filter((email) => Boolean(email) && isValidEmail(email)),
    ),
  ];
}

export function isValidIntakeToken(value: string): boolean {
  return TOKEN_REGEX.test(value);
}

export function isValidIntakeLinkId(value: string): boolean {
  return INTAKE_LINK_ID_REGEX.test(value);
}

export function generateIntakeToken(): string {
  const bytes = new Uint8Array(INTAKE_FIELD_LIMITS.tokenBytes);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function hashIntakeToken(token: string, pepper: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, textEncoder.encode(token));
  return bytesToBase64Url(new Uint8Array(signature));
}

export function addDays(date: Date, days: number): Date {
  const nextDate = new Date(date);
  nextDate.setUTCDate(nextDate.getUTCDate() + days);
  return nextDate;
}

export function addMinutes(date: Date, minutes: number): Date {
  const nextDate = new Date(date);
  nextDate.setUTCMinutes(nextDate.getUTCMinutes() + minutes);
  return nextDate;
}

export function normalizeAdminCreateInput(input: Partial<Record<keyof IntakeAdminCreateValues, unknown>>) {
  const rawDays = Number(input.expires_in_days);
  return {
    reference_label: normalizeOptionalInline(input.reference_label),
    expires_in_days: Number.isFinite(rawDays) ? Math.trunc(rawDays) : INTAKE_FIELD_LIMITS.defaultExpiryDays,
  };
}

export function validateAdminCreateInput(
  input: Partial<Record<keyof IntakeAdminCreateValues, unknown>>,
): IntakeAdminCreateValidationResult {
  const values = normalizeAdminCreateInput(input);
  const fieldErrors: IntakeAdminCreateValidationResult['fieldErrors'] = {};

  if (!values.reference_label) {
    fieldErrors.reference_label = 'Ingresá una referencia administrativa.';
  } else if (values.reference_label.length < INTAKE_FIELD_LIMITS.adminLabelMin) {
    fieldErrors.reference_label = `La referencia debe tener al menos ${INTAKE_FIELD_LIMITS.adminLabelMin} caracteres.`;
  } else if (values.reference_label.length > INTAKE_FIELD_LIMITS.adminLabelMax) {
    fieldErrors.reference_label = `La referencia no puede superar ${INTAKE_FIELD_LIMITS.adminLabelMax} caracteres.`;
  } else if (!ADMIN_LABEL_REGEX.test(values.reference_label)) {
    fieldErrors.reference_label = 'Usá una referencia breve, sin datos clínicos ni símbolos especiales.';
  }

  if (values.expires_in_days < 1 || values.expires_in_days > INTAKE_FIELD_LIMITS.maxExpiryDays) {
    fieldErrors.expires_in_days = `La vigencia debe estar entre 1 y ${INTAKE_FIELD_LIMITS.maxExpiryDays} días.`;
  }

  return {
    values,
    fieldErrors,
    isValid: Object.keys(fieldErrors).length === 0,
  };
}

function normalizeRelationship(value: unknown): IntakeRelationship | '' {
  const normalized = normalizeOptionalInline(value).toLowerCase();
  return RELATIONSHIP_VALUES.has(normalized as IntakeRelationship) ? (normalized as IntakeRelationship) : '';
}

function normalizeTaxCondition(value: unknown): InvoiceTaxCondition | '' {
  const normalized = normalizeOptionalInline(value).toLowerCase();
  return TAX_CONDITION_VALUES.has(normalized as InvoiceTaxCondition) ? (normalized as InvoiceTaxCondition) : '';
}

export function normalizeIntakeFormValues(
  input: Partial<Record<keyof IntakeFormNormalizedValues, unknown>>,
): IntakeFormNormalizedValues {
  const rawPhone = normalizeOptionalInline(input.adulto_telefono);
  const needsInvoice = toString(input.necesita_factura) === 'on';

  return {
    token: normalizeOptionalInline(input.token),
    adulto_nombre: normalizeOptionalInline(input.adulto_nombre),
    adulto_documento: digitsOnly(normalizeOptionalInline(input.adulto_documento)).slice(
      0,
      INTAKE_FIELD_LIMITS.documentMax,
    ),
    adulto_email: normalizeEmail(input.adulto_email),
    adulto_telefono: canonicalizeArgentinePhone(rawPhone) || rawPhone,
    adulto_vinculo: normalizeRelationship(input.adulto_vinculo),
    paciente_nombre: normalizeOptionalInline(input.paciente_nombre),
    paciente_fecha_nacimiento: normalizeOptionalInline(input.paciente_fecha_nacimiento),
    paciente_obra_social: normalizeOptionalInline(input.paciente_obra_social),
    necesita_factura: needsInvoice ? 'on' : '',
    factura_nombre: needsInvoice ? normalizeOptionalInline(input.factura_nombre) : '',
    factura_identificacion: needsInvoice
      ? digitsOnly(normalizeOptionalInline(input.factura_identificacion)).slice(0, INTAKE_FIELD_LIMITS.documentMax)
      : '',
    factura_condicion_iva: needsInvoice ? normalizeTaxCondition(input.factura_condicion_iva) : '',
    factura_domicilio: needsInvoice ? normalizeOptionalInline(input.factura_domicilio) : '',
    factura_email: needsInvoice ? normalizeEmail(input.factura_email || input.adulto_email) : '',
    autorizacion_datos: toString(input.autorizacion_datos) === 'on' ? 'on' : '',
    confirmacion_urgencias: toString(input.confirmacion_urgencias) === 'on' ? 'on' : '',
    'bot-field': normalizeOptionalInline(input['bot-field']),
  };
}

function validateName(
  value: string,
  label: string,
  fieldErrors: Partial<Record<keyof IntakeFormNormalizedValues, string>>,
  field: keyof IntakeFormNormalizedValues,
) {
  if (!value) {
    fieldErrors[field] = `Ingresá ${label.toLowerCase()}.`;
  } else if (value.length < INTAKE_FIELD_LIMITS.nameMin) {
    fieldErrors[field] = `${label} debe tener al menos ${INTAKE_FIELD_LIMITS.nameMin} caracteres.`;
  } else if (value.length > INTAKE_FIELD_LIMITS.nameMax) {
    fieldErrors[field] = `${label} no puede superar ${INTAKE_FIELD_LIMITS.nameMax} caracteres.`;
  } else if (!NAME_REGEX.test(value)) {
    fieldErrors[field] = `${label} solo puede incluir letras y espacios.`;
  }
}

function isValidBirthDate(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return false;
  if (date.toISOString().slice(0, 10) !== value) return false;

  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const oldestReasonableDate = new Date('1900-01-01T00:00:00.000Z');

  return date <= todayUtc && date >= oldestReasonableDate;
}

function validateOptionalSimpleText(
  value: string,
  label: string,
  maxLength: number,
  fieldErrors: Partial<Record<keyof IntakeFormNormalizedValues, string>>,
  field: keyof IntakeFormNormalizedValues,
) {
  if (!value) return;

  if (value.length > maxLength) {
    fieldErrors[field] = `${label} no puede superar ${maxLength} caracteres.`;
  } else if (!SIMPLE_TEXT_REGEX.test(value)) {
    fieldErrors[field] = `${label} debe usar texto simple.`;
  }
}

export function validateIntakeFormValues(values: IntakeFormNormalizedValues) {
  const fieldErrors: Partial<Record<keyof IntakeFormNormalizedValues, string>> = {};

  if (!isValidIntakeToken(values.token)) {
    fieldErrors.token = 'El enlace de admisión no es válido.';
  }

  validateName(values.adulto_nombre, 'Nombre del adulto responsable', fieldErrors, 'adulto_nombre');

  if (values.adulto_documento && !/^\d{7,11}$/.test(values.adulto_documento)) {
    fieldErrors.adulto_documento = 'Ingresá un DNI, CUIL o CUIT válido.';
  }

  if (!values.adulto_email) {
    fieldErrors.adulto_email = 'Ingresá un correo electrónico.';
  } else if (values.adulto_email.length > INTAKE_FIELD_LIMITS.emailMax || !isValidEmail(values.adulto_email)) {
    fieldErrors.adulto_email = 'Ingresá un correo electrónico válido.';
  }

  if (!values.adulto_telefono) {
    fieldErrors.adulto_telefono = 'Ingresá un teléfono de contacto.';
  } else if (!/^\+549\d{10}$/.test(values.adulto_telefono)) {
    fieldErrors.adulto_telefono = 'Ingresá los 10 dígitos locales. Ej: 11 2233-4455.';
  }

  if (!values.adulto_vinculo) {
    fieldErrors.adulto_vinculo = 'Seleccioná el vínculo con el paciente.';
  }

  validateName(values.paciente_nombre, 'Nombre del paciente', fieldErrors, 'paciente_nombre');

  if (!values.paciente_fecha_nacimiento) {
    fieldErrors.paciente_fecha_nacimiento = 'Ingresá la fecha de nacimiento.';
  } else if (!isValidBirthDate(values.paciente_fecha_nacimiento)) {
    fieldErrors.paciente_fecha_nacimiento = 'Ingresá una fecha de nacimiento válida.';
  }

  validateOptionalSimpleText(
    values.paciente_obra_social,
    'La obra social o prepaga',
    INTAKE_FIELD_LIMITS.healthPlanMax,
    fieldErrors,
    'paciente_obra_social',
  );

  if (values.necesita_factura) {
    if (!values.factura_nombre) {
      fieldErrors.factura_nombre = 'Ingresá el nombre o razón social para facturar.';
    } else if (values.factura_nombre.length > INTAKE_FIELD_LIMITS.nameMax) {
      fieldErrors.factura_nombre = `El nombre para factura no puede superar ${INTAKE_FIELD_LIMITS.nameMax} caracteres.`;
    } else if (!SIMPLE_TEXT_REGEX.test(values.factura_nombre)) {
      fieldErrors.factura_nombre = 'Usá texto simple para el nombre o razón social.';
    }

    if (!/^\d{7,11}$/.test(values.factura_identificacion)) {
      fieldErrors.factura_identificacion = 'Ingresá DNI, CUIL o CUIT para facturar.';
    }

    if (!values.factura_condicion_iva) {
      fieldErrors.factura_condicion_iva = 'Seleccioná la condición frente al IVA.';
    }

    if (!values.factura_domicilio) {
      fieldErrors.factura_domicilio = 'Ingresá el domicilio fiscal.';
    } else {
      validateOptionalSimpleText(
        values.factura_domicilio,
        'El domicilio fiscal',
        INTAKE_FIELD_LIMITS.invoiceAddressMax,
        fieldErrors,
        'factura_domicilio',
      );
    }

    if (!values.factura_email) {
      fieldErrors.factura_email = 'Ingresá el email para enviar la factura.';
    } else if (values.factura_email.length > INTAKE_FIELD_LIMITS.emailMax || !isValidEmail(values.factura_email)) {
      fieldErrors.factura_email = 'Ingresá un email de facturación válido.';
    }
  }

  if (!values.autorizacion_datos) {
    fieldErrors.autorizacion_datos = 'Necesitás aceptar el uso de los datos para iniciar el espacio.';
  }

  if (!values.confirmacion_urgencias) {
    fieldErrors.confirmacion_urgencias = 'Confirmá que este formulario no se usa para urgencias.';
  }

  return fieldErrors;
}

export function validateIntakeFormSubmission(
  input: Partial<Record<keyof IntakeFormNormalizedValues, unknown>>,
): IntakeFormValidationResult {
  const values = normalizeIntakeFormValues(input);
  const fieldErrors = validateIntakeFormValues(values);

  return {
    values,
    fieldErrors,
    isValid: Object.keys(fieldErrors).length === 0,
  };
}

export function toPublicIntakeLink(row: IntakeLinkPublicSource, now = new Date()) {
  const deliveryAmbiguous = row.status === 'locked' && !row.locked_until;

  return {
    id: row.id,
    status: row.status,
    created_by_email: row.created_by_email,
    expires_at: row.expires_at,
    locked_until: row.locked_until,
    reference_label: row.reference_label,
    is_expired:
      !deliveryAmbiguous && row.status !== 'submitted' && row.status !== 'revoked' && new Date(row.expires_at) <= now,
  } satisfies IntakeLinkPublic;
}

export function buildIntakeEmailText(values: IntakeFormNormalizedValues, referenceLabel: string): string {
  const invoiceLines = values.necesita_factura
    ? [
        'Factura: sí',
        `Nombre / razón social: ${values.factura_nombre}`,
        `DNI / CUIL / CUIT: ${values.factura_identificacion}`,
        `Condición frente al IVA: ${
          values.factura_condicion_iva ? TAX_CONDITION_LABELS[values.factura_condicion_iva] : 'No informada'
        }`,
        `Domicilio fiscal: ${values.factura_domicilio}`,
        `Email para factura: ${values.factura_email}`,
      ]
    : ['Factura: no solicitada'];

  return [
    'Datos administrativos para inicio de terapia',
    '',
    `Referencia administrativa: ${referenceLabel}`,
    '',
    'Adulto responsable',
    `Nombre: ${values.adulto_nombre}`,
    `DNI / CUIL / CUIT: ${values.adulto_documento || 'no informado'}`,
    `Email: ${values.adulto_email}`,
    `Teléfono: ${values.adulto_telefono}`,
    `Vínculo con el paciente: ${values.adulto_vinculo}`,
    '',
    'Paciente',
    `Nombre: ${values.paciente_nombre}`,
    `Fecha de nacimiento: ${values.paciente_fecha_nacimiento}`,
    `Obra social / prepaga: ${values.paciente_obra_social || 'no informada'}`,
    '',
    'Facturación',
    ...invoiceLines,
    '',
    'Confirmaciones',
    '- Autoriza el uso de los datos enviados para iniciar y administrar el espacio terapéutico.',
    '- Entiende que este formulario no es un canal de urgencias.',
  ].join('\n');
}
