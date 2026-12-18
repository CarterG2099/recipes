/**
 * Public end-to-end flows — what your mom does most: browse and cook.
 * These need no login (reading is public). Editing/import/admin require Google
 * OAuth, which can't be scripted here; cover those with a manual phone pass
 * (or a saved storageState if you want to extend this later).
 *
 * Runs against BASE_URL (default: the live site). Needs ≥1 recipe to exist.
 */
import { test, expect } from '@playwright/test';

test('home lists recipes', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.app-logo')).toContainText("Mom's Kitchen");
  await expect(page.locator('.recipe-row').first()).toBeVisible();
});

test('search narrows then restores the list', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.recipe-row').first()).toBeVisible();
  const before = await page.locator('.recipe-row').count();
  await page.fill('input[type=search]', 'zzz-not-a-real-recipe');
  await expect(page.locator('.recipe-row')).toHaveCount(0);
  await expect(page.getByText('Nothing matches “zzz-not-a-real-recipe”')).toBeVisible();
  await page.fill('input[type=search]', '');
  await expect(page.locator('.recipe-row')).toHaveCount(before);
});

test('A–Z sort orders the titles', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.recipe-row').first()).toBeVisible();
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.getByRole('group', { name: 'Sort by' }).getByRole('button', { name: 'A–Z' }).click();
  const titles = (await page.locator('.recipe-row .row-title').allTextContents()).map((t) => t.trim());
  expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
});

test('recipe: scale, US/Metric convert, and cook mode', async ({ page }) => {
  await page.goto('/');
  await page.locator('.recipe-row').first().click();
  await expect(page.locator('.recipe-detail h1')).toBeVisible();
  await expect(page.locator('.ingredient-list.checkable li').first()).toBeVisible();

  // Scale up a batch → label reflects it.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.locator('.scale-value')).toHaveText('1 ½×');

  // Convert to metric → at least one ingredient shows a metric unit.
  await page.getByRole('button', { name: 'Metric', exact: true }).click();
  await expect(page.locator('.ingredient-list.checkable')).toContainText(/\b(ml|g|L|kg)\b/);

  // Cook mode: open, ingredients sheet, step navigation, close.
  await page.getByRole('button', { name: /Start cooking/ }).click();
  await expect(page.locator('.cook-overlay')).toBeVisible();
  await expect(page.locator('.cook-step')).toBeVisible();
  await page.getByRole('button', { name: /Ingredients/ }).click();
  await expect(page.locator('.cook-sheet.open')).toBeVisible();
  // Dismiss the sheet via its backdrop before reaching the top controls.
  await page.locator('.cook-sheet-backdrop').click();
  await expect(page.locator('.cook-sheet.open')).toBeHidden();
  await page.getByRole('button', { name: /Done/ }).click();
  await expect(page.locator('.cook-overlay')).toBeHidden();
});

test('tap-to-check strikes an ingredient through', async ({ page }) => {
  await page.goto('/');
  await page.locator('.recipe-row').first().click();
  const first = page.locator('.ingredient-list.checkable li').first();
  await expect(first).toBeVisible();
  await first.click();
  await expect(first).toHaveClass(/checked/);
});

test('share hands the share sheet only the title and the page url', async ({ page }) => {
  await page.addInitScript(() => {
    window.__shared = [];
    navigator.share = async (data) => { window.__shared.push(data); };
  });
  await page.goto('/');
  await page.locator('.recipe-row').first().click();
  await expect(page.locator('.recipe-detail h1')).toHaveText(/\S/);
  const title = (await page.locator('.recipe-detail h1').textContent()).trim();
  await page.getByRole('button', { name: /Share/ }).click();
  await page.getByRole('dialog', { name: 'Share this recipe' }).getByRole('button', { name: 'Send…' }).click();
  const shared = await page.evaluate(() => window.__shared);
  expect(shared).toEqual([{ title, url: page.url() }]);
});

test('signed out: no Mine/Others filter, every recipe listed', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.recipe-row').first()).toBeVisible();
  await expect(page.locator('.owner-chip')).toHaveCount(0);
  await expect(page.locator('.review-chip')).toBeHidden();
  await expect(page.locator('.review-badge:visible')).toHaveCount(0);
});
