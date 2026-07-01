import type { APIRoute } from 'astro';

import { SITE } from '../utils/constants';

export const GET: APIRoute = ({ site }) => {
  const origin = (site ?? new URL(SITE.url)).toString().replace(/\/$/, '');
  const body = `User-agent: *
Allow: /
Disallow: /admin
Disallow: /api/admin
Disallow: /inicio-terapia
Disallow: /api/intake

Sitemap: ${origin}/sitemap-index.xml
`;

  return new Response(body, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
