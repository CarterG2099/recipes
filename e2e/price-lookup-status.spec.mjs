/**
 * Your store (Settings) and the month's lookups left (Prices), from
 * my_price_lookup(). Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN } from './fakes.mjs';

const today = new Date().toISOString();
const LOOKUP = { store: 'Walmart, Orem (Sandhill)', searches_left: 214, checked_at: today };

test('settings: shows the store prices are looked up at', async ({ page }) => {
  await setUp(page, { lookup: LOOKUP });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await expect(sheet.getByText('Your store')).toBeVisible();
  await expect(sheet.locator('.settings-store:visible')).toHaveText(['Walmart, Orem (Sandhill)']);
  await expect(sheet.getByText('Prices are looked up here.')).toBeVisible();
});

test("settings: with a Smith's too, shows both stores", async ({ page }) => {
  await setUp(page, { lookup: { ...LOOKUP, smiths: "Smith's, Orem (State St)" } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: 'Settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Settings' });
  await expect(sheet.getByText('Your stores')).toBeVisible();
  await expect(sheet.locator('.settings-store:visible')).toHaveText(['Walmart, Orem (Sandhill)', "Smith's, Orem (State St)"]);
  await expect(sheet.getByText('Prices are looked up at both.')).toBeVisible();
});

test("prices: names the Smith's too, when there is one", async ({ page }) => {
  await setUp(page, { lookup: { ...LOOKUP, smiths: "Smith's, Orem (State St)" } });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.locator('.lookup-note')).toHaveText("Walmart prices look themselves up at Walmart, Orem (Sandhill). 214 lookups left this month. Smith's prices look themselves up at Smith's, Orem (State St).");
});

test('settings: no store part without a store', async ({ page }) => {
  await setUp(page, { lookup: { store: null, searches_left: 214, checked_at: today } });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' }).getByText('Show amounts in')).toBeVisible();
  await expect(page.getByText('Your store')).toBeHidden();
});

test('prices: says where prices are looked up and how many lookups are left', async ({ page }) => {
  await setUp(page, { lookup: LOOKUP });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.locator('.lookup-note')).toHaveText('Walmart prices look themselves up at Walmart, Orem (Sandhill). 214 lookups left this month.');
});

test('prices: an older count says when it was seen', async ({ page }) => {
  await setUp(page, { lookup: { ...LOOKUP, checked_at: '2026-12-02T18:00:00Z' } });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.locator('.lookup-note')).toHaveText('Walmart prices look themselves up at Walmart, Orem (Sandhill). 214 lookups left this month (as of Dec 2).');
});

test('prices: no line before the first count, or without a store', async ({ page }) => {
  await setUp(page, { lookup: { store: 'Walmart, Orem (Sandhill)', searches_left: null, checked_at: null } });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.getByRole('heading', { name: '💲 Prices' })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('.lookup-note')).toBeHidden();
});
