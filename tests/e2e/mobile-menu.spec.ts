import { expect, test } from '@playwright/test';

test.describe('mobile menu behavior', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
  });

  test('toggles menu visibility and aria-expanded state', async ({ page }) => {
    const menuToggle = page.locator('#siteNav button[aria-controls="mobileMenu"]');
    const mobileMenu = page.locator('#mobileMenu');

    await expect(menuToggle).toHaveAttribute('data-ready', 'true');
    await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(mobileMenu).toBeHidden();

    await menuToggle.click();

    await expect(menuToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(mobileMenu).toBeVisible();

    await menuToggle.click();

    await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(mobileMenu).toBeHidden();
  });

  test('closes menu on Escape key and on navigation link click', async ({ page }) => {
    const menuToggle = page.locator('#siteNav button[aria-controls="mobileMenu"]');

    await expect(menuToggle).toHaveAttribute('data-ready', 'true');
    await menuToggle.click();
    await expect(page.locator('#mobileMenu')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.locator('#mobileMenu')).toBeHidden();
    await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');

    await menuToggle.click();
    const sobreMiLink = page.locator('#mobileMenu a[href="#sobre-mi"]').first();
    await sobreMiLink.click();

    await expect(page).toHaveURL(/\/#sobre-mi$/);
    await expect(page.locator('#mobileMenu')).toBeHidden();
    await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('closes menu when resizing to desktop breakpoint', async ({ page }) => {
    const menuToggle = page.locator('#siteNav button[aria-controls="mobileMenu"]');
    await expect(menuToggle).toHaveAttribute('data-ready', 'true');
    await menuToggle.click();
    await expect(page.locator('#mobileMenu')).toBeVisible();

    await page.setViewportSize({ width: 1024, height: 844 });

    await expect(page.locator('#mobileMenu')).toBeHidden();
    await expect(menuToggle).toHaveAttribute('aria-expanded', 'false');
  });
});
