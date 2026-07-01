import { URL } from 'node:url';

const EXCLUDED_EXACT_PATHS = new Set(['/emergencias/', '/gracias/', '/inicio-terapia/', '/privacidad/', '/terminos/']);

/**
 * Keep private and utility routes out of the public sitemap.
 *
 * @param {string} page
 */
export function shouldIncludeInSitemap(page) {
  const pathname = new URL(page).pathname;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return false;
  if (pathname === '/blog' || pathname.startsWith('/blog/')) return false;
  return !EXCLUDED_EXACT_PATHS.has(pathname);
}
