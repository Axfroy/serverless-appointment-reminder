import { expect, test } from '@playwright/test';

test('private admin home separates the operational tools', async ({ page }) => {
  await page.goto('/admin/');

  await expect(page.getByRole('heading', { name: 'Lo operativo, en su lugar.' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Revisar turnos/ })).toHaveAttribute('href', '/admin/turnos/');
  await expect(page.getByRole('link', { name: /Admisiones/ }).last()).toHaveAttribute('href', '/admin/admisiones/');
  await expect(page.getByRole('navigation', { name: 'Panel' }).getByRole('link', { name: 'Inicio' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('private pages omit public discovery metadata and tracking connections', async ({ page }) => {
  for (const path of ['/admin/', '/admin/turnos/', '/admin/admisiones/', '/inicio-terapia/']) {
    await page.goto(path);

    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex,nofollow,noarchive,nosnippet,noimageindex',
    );
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(page.locator('link[rel="alternate"]')).toHaveCount(0);
    await expect(page.locator('meta[property^="og:"]')).toHaveCount(0);
    await expect(page.locator('meta[name^="twitter:"]')).toHaveCount(0);
    await expect(
      page.locator('link[href*="googletagmanager"], link[href*="google-analytics"], script[src*="google"]'),
    ).toHaveCount(0);
  }
});

test('admin navigation remains usable on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/admin/');

  const navigation = page.getByRole('navigation', { name: 'Panel' });
  await expect(navigation.getByRole('link', { name: 'Inicio' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Turnos' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Admis.' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);

  await navigation.getByRole('link', { name: 'Admis.' }).click();
  await expect(page.getByRole('heading', { name: 'Enlaces de admisión' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
});
