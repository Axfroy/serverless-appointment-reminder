import { SITE, SOCIAL_PROFILES } from './constants';

function toAbsoluteUrl(value: string): string {
  return /^https?:\/\//.test(value) ? value : new URL(value, SITE.url).toString();
}

type SchemaNode = Record<string, unknown>;

/** Genera el bloque JSON-LD principal para la home */
export function buildSchemaGraph(): string {
  const graph: SchemaNode[] = [
    {
      '@type': 'WebSite',
      '@id': `${SITE.url}#website`,
      name: SITE.shortName,
      url: SITE.url,
      inLanguage: SITE.locale,
    },
    {
      '@type': 'Person',
      '@id': `${SITE.url}#profesional`,
      name: SITE.name,
      jobTitle: 'Licenciada en Psicología',
      url: SITE.url,
      image: toAbsoluteUrl(SITE.ogImage),
      knowsAbout: [
        'Psicología infantojuvenil',
        'Psicología infantil',
        'Psicología adolescente',
        'Terapia Cognitivo-Conductual',
        'Ansiedad infantil',
        'Regulación emocional',
        'Orientación a familias',
        'Integración escolar',
        'Adaptaciones curriculares',
        'PAI',
        'Acompañamiento terapéutico',
        'Discapacidad',
      ],
      areaServed: {
        '@type': 'AdministrativeArea',
        name: 'Buenos Aires, AR',
      },
      email: SITE.email,
      sameAs: SOCIAL_PROFILES.map((profile) => profile.href).filter(Boolean),
    },
    {
      '@type': 'ProfessionalService',
      '@id': `${SITE.url}#consultorio`,
      name: `Consultorio de Psicología Infantojuvenil - ${SITE.name}`,
      url: SITE.url,
      description: SITE.description,
      areaServed: {
        '@type': 'AdministrativeArea',
        name: 'Buenos Aires, AR',
      },
      serviceType: ['Psicología infantojuvenil', 'Orientación a familias'],
      email: SITE.email,
      telephone: SITE.phone,
      image: toAbsoluteUrl(SITE.ogImage),
      hasMap: SITE.mapPlaceUrl,
      sameAs: SOCIAL_PROFILES.map((profile) => profile.href).filter(Boolean),
      address: {
        '@type': 'PostalAddress',
        streetAddress: 'Dirección de ejemplo',
        addressLocality: 'Buenos Aires',
        addressRegion: 'Buenos Aires',
        addressCountry: 'AR',
      },
      geo: {
        '@type': 'GeoCoordinates',
        latitude: SITE.latitude,
        longitude: SITE.longitude,
      },
      contactPoint: [
        {
          '@type': 'ContactPoint',
          contactType: 'customer support',
          telephone: SITE.phone,
          email: SITE.email,
          areaServed: 'Buenos Aires, AR',
          availableLanguage: 'es-AR',
        },
      ],
      openingHoursSpecification: [
        {
          '@type': 'OpeningHoursSpecification',
          dayOfWeek: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
          opens: '08:00',
          closes: '20:00',
        },
      ],
    },
  ];

  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph });
}

export interface BreadcrumbItem {
  name: string;
  href: string;
}

/** Genera JSON-LD de BreadcrumbList para páginas internas */
export function buildBreadcrumbSchema(items: readonly BreadcrumbItem[]): string {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: toAbsoluteUrl(item.href),
    })),
  });
}
