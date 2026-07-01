const siteUrlRaw = import.meta.env.PUBLIC_SITE_URL?.trim() ?? 'http://localhost:4321';
const siteUrl = siteUrlRaw.endsWith('/') ? siteUrlRaw : `${siteUrlRaw}/`;

export type SocialProfileKey = 'instagram' | 'linkedin' | 'facebook';

export interface SocialProfile {
  key: SocialProfileKey;
  label: string;
  ariaLabel: string;
  href: string;
}

export const SOCIAL_PROFILES = [
  {
    key: 'instagram',
    label: 'Instagram',
    ariaLabel: 'Abrir perfil de Instagram',
    href: 'https://www.instagram.com/',
  },
  {
    key: 'linkedin',
    label: 'LinkedIn',
    ariaLabel: 'Abrir perfil de LinkedIn',
    href: 'https://www.linkedin.com/',
  },
  {
    key: 'facebook',
    label: 'Facebook',
    ariaLabel: 'Abrir perfil de Facebook',
    href: 'https://www.facebook.com/',
  },
] as const satisfies readonly SocialProfile[];

export const SITE = {
  name: 'Consultorio de Psicología',
  shortName: 'Consultorio de Psicología',
  title: 'Psicología infantojuvenil | Niños y adolescentes | Consultorio de Psicología',
  description:
    'Atención psicológica presencial para niños, adolescentes y familias. Enfoque cognitivo-conductual, orientación a madres y padres, y posibilidad de reintegros. Solicitá tu primera entrevista.',
  url: siteUrl,
  email: 'contacto@ejemplo.com',
  phone: '+54 11 0000-0000',
  whatsapp: '541100000000',
  whatsappPrefill: 'Hola, quisiera consultar por una primera entrevista para mi hijo/a.',
  address: 'Dirección de ejemplo, Buenos Aires',
  hours: 'Lun - Vie: 08:00 a 20:00 hs',
  latitude: '-34.603722',
  longitude: '-58.381592',
  mapEmbedUrl: 'https://www.google.com/maps?q=Buenos%20Aires&output=embed',
  mapPlaceUrl: 'https://www.google.com/maps/search/?api=1&query=Buenos%20Aires',
  locale: 'es-AR',
  ogLocale: 'es_AR',
  themeColor: '#F4F8FB',
  ogImage: '/images/og-cover.jpg',
  ogImageAlt: 'Consultorio de psicología infantojuvenil para niños y adolescentes',
  ogImageType: 'image/jpeg',
  ogImageWidth: 1200,
  ogImageHeight: 630,
  twitterSite: '',
} as const;
