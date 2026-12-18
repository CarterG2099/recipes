/**
 * The Prices page's "Needed by your recipes": foods your household's recipes
 * use with no price, adding one linked to the food, and each price's source
 * tag. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const R = (id, title, lines, extra = {}) => ({ ...SAVED, id, title, created_by: EMAIL, ingredients: lines, ingredient_items: lines.map(storedItem), ...extra });
const RECIPES = [
  R(1, 'Lemon Bars', ['2 lemons', '1 cup flour', '1 tsp salt']),
  R(2, 'Garlic Chicken', ['2 lemons', '2 lb chicken breast']),
  R(3, 'Mom Soup', ['2 parsnips'], { created_by: 'mom@example.com' }),
  R(4, 'Someday Cake', ['1 cup buttermilk'], { tags: ['Potential'] }),
  R(5, 'Their Salad', ['1 head radicchio'], { created_by: 'stranger@example.com' }),
];
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const PRICES = [
  { id: 1, name: 'Chicken Breast', size: '1 lb', price: 3.5, seen_on: ago(30), checked_on: ago(0), ingredient_key: null, store: 'Walmart', source: 'serpapi' },
  { id: 2, name: 'All-Purpose Flour', size: '5 lb', price: 2.98, seen_on: ago(1), ingredient_key: null, store: 'Estimate' },
];
const needed = (page) => page.locator('.needed-row');

test('prices: the household\'s recipes\' foods with no price come first, most-used first', async ({ page }) => {
  await setUp(page, { recipes: RECIPES, prices: PRICES, household: [EMAIL, 'mom@example.com'] });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.getByRole('heading', { name: 'Needed by your recipes' })).toBeVisible();
  await expect(needed(page).locator('.needed-name')).toHaveText(['lemon', 'parsnip']);
  await expect(needed(page).first().locator('.needed-why')).toHaveText('Lemon Bars, Garlic Chicken');
  await expect(page.locator('.needed-count')).toHaveText('2 without a price');
  // Above the receipt card.
  const a = await page.locator('.needed').boundingBox();
  const b = await page.getByRole('heading', { name: /Add a receipt/ }).boundingBox();
  expect(a.y).toBeLessThan(b.y);
});

test('prices: Add price saves it linked to the food, and it leaves the list', async ({ page }) => {
  const calls = await setUp(page, { recipes: RECIPES, prices: PRICES, household: [EMAIL, 'mom@example.com'] });
  await page.goto(`${ORIGIN}/prices.html`);
  await page.getByRole('button', { name: 'Add a price for lemon' }).click();
  const row = needed(page).first();
  await expect(row.getByLabel('Name on the label')).toHaveValue('Lemon');
  await row.getByLabel('Size').fill('each');
  await row.getByLabel('Price', { exact: true }).fill('0.58');
  await expect(row.getByLabel('Store', { exact: true })).toHaveValue('Walmart');
  await row.getByLabel('Store', { exact: true }).fill('Costco');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(needed(page).locator('.needed-name')).toHaveText(['parsnip']);
  const insert = calls.priceWrites.find((w) => w.insert)?.insert[0];
  expect(insert).toMatchObject({ name: 'Lemon', size: 'each', price: 0.58, ingredient_key: 'lemon', store: 'Costco' });
  await expect(page.locator('.price-row', { hasText: 'Lemon' })).toContainText('$0.58');
});

test('prices: with everything priced it says so, and many needed show five until asked', async ({ page }) => {
  const many = R(9, 'Big Salad', ['1 apple', '1 pear', '1 kiwi', '1 plum', '1 mango', '1 papaya', '1 lime']);
  await setUp(page, { recipes: [many], prices: [] });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(needed(page)).toHaveCount(5);
  await page.getByRole('button', { name: 'Show all 7' }).click();
  await expect(needed(page)).toHaveCount(7);
  await page.getByRole('button', { name: 'Show fewer' }).click();
  await expect(needed(page)).toHaveCount(5);
});

test('prices: nothing needed says every ingredient has a price', async ({ page }) => {
  await setUp(page, { recipes: [R(1, 'Chicken', ['2 lb chicken breast'])], prices: PRICES });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.locator('.needed-done')).toBeVisible();
  await expect(page.locator('.needed-done')).toHaveText('Every ingredient in your recipes has a price.');
});

test('prices: each price says where it is from and how old', async ({ page }) => {
  await setUp(page, { recipes: [], prices: PRICES });
  await page.goto(`${ORIGIN}/prices.html`);
  const tag = (name) => page.locator('.price-row', { hasText: name }).locator('.price-src');
  await expect(tag('Chicken Breast')).toBeVisible();
  await expect(tag('Chicken Breast')).toHaveText('Walmart · today');
  await expect(tag('Chicken Breast')).toHaveClass(/store/);
  await expect(tag('Flour')).toHaveText('Estimate');
});
