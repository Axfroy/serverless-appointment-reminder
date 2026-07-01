export interface MetaProps {
  title?: string;
  description?: string;
  canonical?: string;
  ogImage?: string;
  ogImageAlt?: string;
  ogType?: 'website' | 'article';
  noIndex?: boolean;
  enableTracking?: boolean;
  privatePage?: boolean;
  showFooter?: boolean;
}

export type CtaVariant = 'a' | 'b' | 'c';

export interface ContactFormPayload {
  tutor_nombre: string;
  nino_nombre?: string;
  nino_edad?: string;
  email: string;
  telefono: string;
  motivo: string;
  autorizacion_contacto: 'on';
  cta_variant: string;
  'bot-field'?: string;
}

export interface ContactFormRequestPayload extends Partial<ContactFormPayload> {
  'cf-turnstile-response'?: string;
}

export type ContactFormFieldName = keyof ContactFormPayload;
export type ContactFormFieldErrors = Partial<Record<ContactFormFieldName, string>>;

export interface ContactFormErrorResponse {
  error: string;
  fieldErrors?: ContactFormFieldErrors;
}

export interface ContactFormSuccessResponse {
  ok: true;
}

export const CONTACT_FORM_FIELDS = {
  tutorName: 'tutor_nombre',
  childName: 'nino_nombre',
  childAge: 'nino_edad',
  email: 'email',
  phone: 'telefono',
  reason: 'motivo',
  consent: 'autorizacion_contacto',
  ctaVariant: 'cta_variant',
  botField: 'bot-field',
} as const satisfies Record<string, keyof ContactFormPayload>;
