export interface FooterLink {
  label: string;
  href: string;
}

export type SocialPlatformKey = 'instagram' | 'linkedin' | 'facebook';
export type ContactChannelKey = 'phone' | 'email';

export const FOOTER_LABELS = {
  introTitle: 'Consultorio de Psicología',
  introSubtitle: 'Psicología infantojuvenil | Niños, adolescentes y familias | M.N. 00000 | M.P. 00000',
  officeHeading: 'Consultorio',
  contactHeading: 'Contacto',
  scheduleHeading: 'Horarios',
  scheduleDays: 'Lunes a Viernes',
  scheduleHours: '08:00 a 20:00 hs',
  mapTitle: 'Ubicación del consultorio',
  footerNavAria: 'Navegación del pie de página',
  legalNavAria: 'Enlaces legales del pie de página',
  floatingWhatsappAria: 'Abrir WhatsApp para consultar',
  copyrightSuffix: 'Todos los derechos reservados.',
} as const;

export const FOOTER_NAV = [
  { label: 'Inicio', href: '#inicio' },
  { label: 'Servicios', href: '#enfoque' },
  { label: 'Sobre mí', href: '#sobre-mi' },
  { label: 'Contacto', href: '#contacto' },
] as const satisfies readonly FooterLink[];

export const FOOTER_LEGAL_LINKS = [
  { label: 'Política de Privacidad', href: '/privacidad' },
  { label: 'Términos', href: '/terminos' },
  { label: 'Urgencias', href: '/emergencias' },
] as const satisfies readonly FooterLink[];

export const FOOTER_SOCIAL_PLATFORMS = [
  { key: 'instagram', label: 'Instagram', ariaLabel: 'Abrir perfil de Instagram' },
  { key: 'linkedin', label: 'LinkedIn', ariaLabel: 'Abrir perfil de LinkedIn' },
  { key: 'facebook', label: 'Facebook', ariaLabel: 'Abrir perfil de Facebook' },
] as const satisfies readonly { key: SocialPlatformKey; label: string; ariaLabel: string }[];

export const FOOTER_CONTACT_CHANNELS = [
  { key: 'phone', label: 'Teléfono' },
  { key: 'email', label: 'Email' },
] as const satisfies readonly { key: ContactChannelKey; label: string }[];
