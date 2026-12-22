/**
 * The Prices page: reading a receipt, reviewing it, saving the approved prices,
 * and editing the list by hand. Supabase and the receipt reader are faked (see
 * fakes.mjs), with the price list kept in memory so saves show up on reload.
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setUp, ORIGIN, SAMPLE_IMAGE, PDF } from './fakes.mjs';

const IMG = { name: 'receipt.jpeg', mimeType: 'image/jpeg', buffer: readFileSync(SAMPLE_IMAGE) };
const PRICES = [
  { id: 1, name: 'Great Value Black Beans', size: '15 oz can', price: 0.78, seen_on: '2026-03-01' },
  { id: 2, name: 'Marketside Fresh Spinach', size: '10 oz bag', price: 1.97, seen_on: '2026-03-01' },
];
const READ = {
  store: 'Walmart', purchased_on: '2026-03-30',
  items: [
    { name: 'Great Value Black Beans', size: '15 oz can', qty: 3, price: 0.78, match_id: 1 },
    { name: 'Marketside Fresh Spinach', size: '10 oz bag', qty: 1, price: 2.12, match_id: 2 },
    { name: 'Great Value Diced Sweet Potatoes', size: '10 oz (frozen)', qty: 2, price: 1.82, match_id: null },
  ],
};

const filePick = (page) => page.locator('input[x-ref="filePick"]');
const priceRows = (page) => page.locator('.price-view');

test('prices: the main page links to Prices for editors', async ({ page }) => {
  await setUp(page);
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('link', { name: /Prices/ }).click();
  await expect(page.getByRole('heading', { name: /Prices/ }).first()).toBeVisible();
});

test('prices: a receipt is read, shows what changed, and saves only what is ticked', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES, receipt: READ });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(priceRows(page)).toHaveCount(2);

  await filePick(page).setInputFiles([PDF, IMG]);
  await expect(page.locator('.file-thumb')).toHaveCount(2);
  await page.getByRole('button', { name: 'Read receipt' }).click();

  const card = page.locator('.receipt-card');
  await expect(card).toContainText('Walmart · Mar 30, 2026');
  const rows = card.locator('.receipt-row');
  await expect(rows).toHaveCount(2);   // the unchanged beans aren't listed
  await expect(rows.nth(0)).toContainText('Marketside Fresh Spinach');
  await expect(rows.nth(0)).toContainText('$1.97 → $2.12');
  await expect(rows.nth(0)).toContainText('+$0.15');
  await expect(rows.nth(1)).toContainText('New $1.82');
  await expect(card).toContainText('1 item is the same price as before.');
  // The PDF went as a PDF; the photo was shrunk to a JPEG first.
  expect(calls.receiptReads[0].images.map((i) => i.mimeType)).toEqual(['application/pdf', 'image/jpeg']);

  // Untick the new item, save the change.
  await rows.nth(1).getByRole('checkbox').uncheck();
  await card.getByRole('button', { name: 'Save 1 price' }).click();
  await expect(page.locator('.found-banner')).toContainText('Saved 2 prices.');
  await expect(page.locator('.receipt-card')).toHaveCount(0);

  expect(calls.priceWrites).toEqual([
    { update: 1, price: 0.78, store: 'Walmart', seen_on: '2026-03-30' },
    { update: 2, price: 2.12, store: 'Walmart', seen_on: '2026-03-30' },
  ]);
  expect(calls.receiptWrites).toEqual([{ id: 1000, status: 'done' }]);
  await expect(priceRows(page).filter({ hasText: 'Spinach' })).toContainText('$2.12');
  await expect(priceRows(page).filter({ hasText: 'Spinach' })).toContainText('Walmart · ');
  await expect(priceRows(page)).toHaveCount(2);
});

test('prices: new items are added when kept ticked', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES, receipt: READ });
  await page.goto(`${ORIGIN}/prices.html`);
  await filePick(page).setInputFiles(IMG);
  await page.getByRole('button', { name: 'Read receipt' }).click();
  await page.locator('.receipt-card').getByRole('button', { name: 'Save 2 prices' }).click();
  await expect(priceRows(page)).toHaveCount(3);
  expect(calls.priceWrites.at(-1)).toEqual({
    insert: [{ id: expect.any(Number), name: 'Great Value Diced Sweet Potatoes', size: '10 oz (frozen)', price: 1.82, store: 'Walmart', seen_on: '2026-03-30' }],
  });
});

test('prices: a WinCo receipt saves its prices as WinCo', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES, receipt: { ...READ, store: 'WinCo Foods', purchased_on: '2026-12-17' } });
  await page.goto(`${ORIGIN}/prices.html`);
  await filePick(page).setInputFiles(IMG);
  await page.getByRole('button', { name: 'Read receipt' }).click();
  const card = page.locator('.receipt-card');
  await expect(card).toContainText('WinCo Foods · Dec 17, 2026');
  await card.getByRole('button', { name: 'Save 2 prices' }).click();
  await expect(page.locator('.receipt-card')).toHaveCount(0);
  const writes = calls.priceWrites.flatMap((w) => w.insert ?? [w]);
  expect(writes).toHaveLength(3);
  expect(writes.map((w) => w.store)).toEqual(['WinCo Foods', 'WinCo Foods', 'WinCo Foods']);
});

test('prices: a receipt can be discarded without changing any price', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES, receipt: READ });
  await page.goto(`${ORIGIN}/prices.html`);
  await filePick(page).setInputFiles(IMG);
  await page.getByRole('button', { name: 'Read receipt' }).click();
  await page.locator('.receipt-card').getByRole('button', { name: 'Discard' }).click();
  await expect(page.locator('.receipt-card')).toHaveCount(0);
  expect(calls.priceWrites).toEqual([]);
  expect(calls.receiptWrites).toEqual([{ id: 1000, status: 'discarded' }]);
});

test('prices: a failed read keeps the files and says why', async ({ page }) => {
  await setUp(page, { prices: PRICES, receipt: { error: 'The reader is busy right now — please try again in a moment.' } });
  await page.goto(`${ORIGIN}/prices.html`);
  await filePick(page).setInputFiles(IMG);
  await page.getByRole('button', { name: 'Read receipt' }).click();
  await expect(page.locator('.step-error')).toContainText('busy');
  await expect(page.locator('.file-thumb')).toHaveCount(1);
  await expect(page.locator('.receipt-card')).toHaveCount(0);
});

test('prices: search, add, edit and remove by hand', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES });
  await page.goto(`${ORIGIN}/prices.html`);
  await page.getByPlaceholder('Search your prices…').fill('spinach');
  await expect(priceRows(page)).toHaveCount(1);
  await page.getByPlaceholder('Search your prices…').fill('');

  await page.getByLabel('New item name').fill('Great Value Chicken Breast');
  await page.getByLabel('New item size').fill('per lb');
  await page.getByLabel('New item price').fill('2.97');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(priceRows(page)).toHaveCount(3);
  expect(calls.priceWrites.at(-1).insert[0]).toMatchObject({ name: 'Great Value Chicken Breast', size: 'per lb', price: 2.97, store: 'Walmart' });

  await page.getByRole('button', { name: 'Edit Great Value Black Beans' }).click();
  await page.getByLabel('Price', { exact: true }).fill('0.84');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(priceRows(page).filter({ hasText: 'Black Beans' })).toContainText('$0.84');
  expect(calls.priceWrites.at(-1)).toEqual({ update: 1, name: 'Great Value Black Beans', size: '15 oz can', price: 0.84, store: 'Walmart' });

  await page.getByRole('button', { name: 'Remove Marketside Fresh Spinach' }).click();
  await expect(priceRows(page)).toHaveCount(2);
  expect(calls.priceWrites.at(-1)).toEqual({ delete: 2 });
  // Removed at once, with Undo to put it back as it was.
  await expect(page.locator('.toast')).toContainText('Removed Marketside Fresh Spinach');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(priceRows(page)).toHaveCount(3);
  const { id, ...spinach } = PRICES.find((p) => p.id === 2);
  expect(calls.priceWrites.at(-1)).toEqual({ insert: [expect.objectContaining({ ...spinach })] });
  expect(calls.priceWrites.at(-1).insert[0]).not.toHaveProperty('id', 2);
});

test('prices: a price typed in can be from any store, and its store can be changed', async ({ page }) => {
  const calls = await setUp(page, { prices: PRICES, list: { stores: ['Costco'] } });
  await page.goto(`${ORIGIN}/prices.html`);
  // The shopping list's stores are offered.
  await expect(page.locator('#store-choices option')).toHaveCount(2);
  await expect(page.locator('#store-choices option').nth(1)).toHaveAttribute('value', 'Costco');
  await expect(page.getByLabel('New item store')).toHaveValue('Walmart');
  await page.getByLabel('New item name').fill('Kirkland Large Eggs');
  await page.getByLabel('New item size').fill('24 ct');
  await page.getByLabel('New item price').fill('6.49');
  await page.getByLabel('New item store').fill('Costco');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => calls.priceWrites.at(-1)?.insert?.[0]).toMatchObject({ name: 'Kirkland Large Eggs', store: 'Costco', price: 6.49 });
  await expect(priceRows(page).filter({ hasText: 'Kirkland' }).locator('.price-src')).toContainText('Costco');
  // The store box keeps the last store, for adding several from one trip.
  await expect(page.getByLabel('New item store')).toHaveValue('Costco');

  await page.getByRole('button', { name: 'Edit Great Value Black Beans' }).click();
  await expect(page.getByLabel('Store', { exact: true })).toHaveValue('Walmart');
  await page.getByLabel('Store', { exact: true }).fill("Smith's");
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.priceWrites.at(-1)).toMatchObject({ update: 1, store: "Smith's" });

  // Left blank, it's Walmart.
  await page.getByLabel('New item name').fill('Bananas');
  await page.getByLabel('New item price').fill('0.25');
  await page.getByLabel('New item store').fill('  ');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect.poll(() => calls.priceWrites.at(-1)?.insert?.[0]).toMatchObject({ name: 'Bananas', store: 'Walmart' });
});
