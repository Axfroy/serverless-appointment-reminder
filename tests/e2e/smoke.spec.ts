import process from 'node:process';
import { expect, test } from '@playwright/test';

const expectedSiteUrl = new URL('/', process.env.PUBLIC_SITE_URL ?? 'http://localhost:4321').toString();

test('home renders and main CTA is visible', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.locator('#heroPrimaryCta')).toBeVisible();
});

test('home exposes essential SEO metadata', async ({ page }) => {
  await page.goto('/');

  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', expectedSiteUrl);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /index,follow/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', /\/images\/og-cover\.jpg$/);
  await expect(page.locator('meta[property="og:image:type"]')).toHaveAttribute('content', 'image/jpeg');
  await expect(page.locator('script[type="application/ld+json"]').first()).not.toContainText('FAQPage');
});

test('robots keeps private operational routes out of crawling', async ({ request }) => {
  const response = await request.get('/robots.txt');
  const body = await response.text();

  expect(response.ok()).toBeTruthy();
  expect(body).toContain('Disallow: /admin');
  expect(body).toContain('Disallow: /api/admin');
  expect(body).toContain('Disallow: /inicio-terapia');
  expect(body).toContain('Disallow: /api/intake');
  expect(body).toContain('Sitemap:');
});

test('legal, utility, and support routes respond', async ({ page }) => {
  const routes = ['/privacidad', '/terminos', '/emergencias', '/gracias', '/psicologia-infantojuvenil'];

  for (const path of routes) {
    const response = await page.goto(path);
    expect(response?.ok(), `route ${path} must respond OK`).toBeTruthy();
    await expect(page.locator('main h1').first()).toBeVisible();
  }
});

test('legal pages are noindex and footer section links point back to home anchors', async ({ page }) => {
  const legalRoutes = ['/privacidad', '/terminos', '/emergencias'];

  for (const path of legalRoutes) {
    await page.goto(path);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex,follow/);
    await expect(
      page
        .getByRole('navigation', { name: 'Navegación del pie de página' })
        .getByRole('link', { name: 'Inicio', exact: true }),
    ).toHaveAttribute('href', '/#inicio');
    await expect(
      page
        .getByRole('navigation', { name: 'Navegación del pie de página' })
        .getByRole('link', { name: 'Contacto', exact: true }),
    ).toHaveAttribute('href', '/#contacto');
  }
});
