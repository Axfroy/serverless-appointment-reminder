// @ts-check
import process from 'node:process';
import { defineConfig } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';
import sitemap from '@astrojs/sitemap';
import { shouldIncludeInSitemap } from './src/utils/sitemap.mjs';

const siteUrl = process.env.PUBLIC_SITE_URL?.trim() || 'http://localhost:4321';
const normalizedSiteUrl = siteUrl.endsWith('/') ? siteUrl : `${siteUrl}/`;

if (process.env.NODE_ENV === 'production' && process.env.CI === 'true' && !process.env.PUBLIC_SITE_URL?.trim()) {
  throw new Error('PUBLIC_SITE_URL es obligatoria en producción para generar canonical y sitemap correctos.');
}

// https://astro.build/config
export default defineConfig({
  site: normalizedSiteUrl,
  vite: {
    plugins: [tailwindcss()],
  },

  integrations: [
    sitemap({
      filter: shouldIncludeInSitemap,
    }),
  ],
});
