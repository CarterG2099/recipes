/**
 * What each ingredient costs, at the right of its line, and the total. The page
 * works them out from the owner's price list (recipe_prices(), faked) and
 * Plates' measures (the copy in tests/helpers), and tapping a cost links that
 * food to a price.
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const CHILI = {
  ...SAVED, id: 31, title: 'White Chicken Chili', created_by: EMAIL, servings_count: 6,
  ingredients: ['2 lb chicken breast', '1 cup cottage cheese', '1 tsp salt', '1 cup frozen corn'],
  ingredient_items: [
    { qty: 2, unit: 'lb', size: null, name: 'chicken breast', staple: false },
    { qty: 1, unit: 'cup', size: null, name: 'cottage cheese', staple: false },
    { qty: 1, unit: 'tsp', size: null, name: 'salt', staple: true },
    { qty: 1, unit: 'cup', size: null, name: 'frozen corn', staple: false },
  ],
};
// Chicken: 2 lb at $3 a lb is $6.00. Cottage cheese: a cup (226 g) of a 24 oz
// tub, ~$1.16. Corn: nothing matches "frozen corn" by name.
const PRICES = [
  { id: 1, name: 'Chicken Breast', size: 'per lb', price: 3, seen_on: '2026-11-01', ingredient_key: null },
  { id: 2, name: 'Cottage Cheese 1%', size: '24 oz', price: 3.48, seen_on: '2026-11-01', ingredient_key: null },
  { id: 3, name: 'Sweet Kernel Corn', size: '12 oz', price: 1.24, seen_on: '2026-11-01', ingredient_key: null },
  { id: 4, name: 'Frozen Peas', size: '12 oz', price: 1.12, seen_on: '2026-11-01', ingredient_key: null },
];
const rows = (page) => page.locator('.ingredient-list.checkable li');
const cost = (page, i) => rows(page).nth(i).locator('.ing-cost');

test('recipe: each ingredient\'s cost at the far right, staples left out, and a total with per serving', async ({ page }) => {
  await setUp(page, { recipes: [CHILI], prices: PRICES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(cost(page, 0)).toHaveText('$6.00');
  await expect(cost(page, 1)).toHaveText('~$1.16');
  await expect(cost(page, 2)).toBeHidden();
  await expect(cost(page, 3)).toHaveText('—');
  const row = await rows(page).nth(0).boundingBox();
  const box = await cost(page, 0).boundingBox();
  expect(box.x + box.width).toBeGreaterThan(row.x + row.width - 2);
  await expect(page.locator('.cost-total')).toHaveText('~$7.16 a batch · ~$1.19 a serving1 not priced yet · tap a price to change it');

  // Twice the batch, twice the cost; per serving stays the same.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(cost(page, 0)).toHaveText('$12.00');
  await expect(page.locator('.cost-total')).toHaveText('~$14.31 a batch · ~$1.19 a serving1 not priced yet · tap a price to change it');
  // Tapping a cost doesn't tick the line off.
  await expect(rows(page).nth(0)).not.toHaveClass(/checked/);
});

test('recipe: tapping a cost links that food to the price you choose, and it is costed from it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [CHILI], prices: PRICES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await cost(page, 3).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a price' });
  await expect(dialog).toContainText('Price for frozen corn');
  await expect(rows(page).nth(3)).not.toHaveClass(/checked/);
  await dialog.getByLabel('Search prices').fill('corn');
  await expect(dialog.getByRole('option')).toHaveText([/Match it automatically/, /Sweet Kernel Corn/]);
  await dialog.getByRole('option', { name: /Sweet Kernel Corn/ }).click();

  await expect(dialog).toBeHidden();
  // Any other price linked to frozen corn is let go first, then this one is linked.
  await expect.poll(() => calls.priceWrites.length).toBe(2);
  expect(calls.priceWrites).toEqual([
    { where: { ingredient_key: 'eq.frozen corn', id: 'neq.3' }, ingredient_key: null },
    { update: 3, ingredient_key: 'frozen corn' },
  ]);
  // A cup of corn (150 g) of a 12 oz bag.
  await expect(cost(page, 3)).toHaveText('~$0.55');
  await expect(page.locator('.cost-total')).toHaveText('~$7.71 a batch · ~$1.28 a servingEvery ingredient priced');
});

test('recipe: two quick picks save one after the other, and the last one stands', async ({ page }) => {
  const calls = await setUp(page, { recipes: [CHILI], prices: PRICES });
  // Slow saves, so the second pick comes while the first is still saving.
  await page.route('**/rest/v1/prices**', async (route) => {
    if (route.request().method() === 'PATCH') await new Promise((r) => setTimeout(r, 300));
    await route.fallback();
  });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const dialog = page.getByRole('dialog', { name: 'Choose a price' });
  await cost(page, 3).click();
  await dialog.getByRole('option', { name: /Sweet Kernel Corn/ }).click();
  await cost(page, 3).click();
  await dialog.getByRole('option', { name: /Frozen Peas/ }).click();
  await expect.poll(() => calls.priceWrites.length).toBe(4);
  expect(calls.priceWrites).toEqual([
    { where: { ingredient_key: 'eq.frozen corn', id: 'neq.3' }, ingredient_key: null },
    { update: 3, ingredient_key: 'frozen corn' },
    { where: { ingredient_key: 'eq.frozen corn', id: 'neq.4' }, ingredient_key: null },
    { update: 4, ingredient_key: 'frozen corn' },
  ]);
  await expect(cost(page, 3)).toHaveText('~$0.49');
});

test('recipe: a food linked to a price is costed from it; "Match it automatically" lets it go', async ({ page }) => {
  const linked = PRICES.map((p) => (p.id === 3 ? { ...p, ingredient_key: 'frozen corn' } : p));
  const calls = await setUp(page, { recipes: [CHILI], prices: linked });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(cost(page, 3)).toHaveText('~$0.55');
  await cost(page, 3).click();
  await expect(page.getByRole('option', { name: /Sweet Kernel Corn/ })).toHaveClass(/active/);
  await page.getByRole('option', { name: 'Match it automatically' }).click();
  await expect(cost(page, 3)).toHaveText('—');
  expect(calls.priceWrites).toEqual([{ where: { ingredient_key: 'eq.frozen corn' }, ingredient_key: null }]);
});

test('recipe: the weights Plates has learned for a food are used; without them, the typical ones', async ({ page }) => {
  // A cup of cottage cheese learned as 340 g, not the typical 226 g.
  await setUp(page, { recipes: [CHILI], prices: PRICES, learned: [{ ingredient_key: 'cottage cheese', unit: 'cup', grams: 340, updated_at: '2026-12-01' }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(cost(page, 1)).toHaveText('~$1.74');

  await setUp(page, { recipes: [CHILI], prices: PRICES, learned: 'fail' });
  await page.reload();
  await expect(cost(page, 1)).toHaveText('~$1.16');
  await expect(cost(page, 0)).toHaveText('$6.00');
});

test('recipe: an admin sees the costs from the owner\'s prices, but can\'t change their links', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, created_by: 'mom@test.invalid' }], prices: PRICES, priceBook: 'other' });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(cost(page, 0)).toHaveText('$6.00');
  await cost(page, 3).click();
  await expect(page.getByRole('dialog', { name: 'Choose a price' })).toHaveCount(0);
});

test('recipe: costs only for whoever can edit it, not for others', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, created_by: 'someone@test.invalid' }], admin: false, priceBook: 'none' });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.getByRole('button', { name: /Copy to mine/ })).toBeVisible();
  await expect(page.locator('.ing-cost:visible')).toHaveCount(0);
  await expect(page.locator('.cost-total')).toBeHidden();
});

test('recipe: signed out, no costs and no prices asked for', async ({ page }) => {
  const asked = [];
  page.on('request', (r) => { if (r.url().includes('recipe_prices')) asked.push(r.url()); });
  await setUp(page, { recipes: [CHILI], signedOut: true });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('White Chicken Chili');
  await expect(page.locator('.ing-cost:visible')).toHaveCount(0);
  await expect(page.locator('.cost-total')).toBeHidden();
  expect(asked).toEqual([]);
});

test('recipe: if Plates\' measures don\'t load, the page goes on without costs', async ({ page }) => {
  const warned = [];
  page.on('console', (msg) => { if (msg.type() === 'warning') warned.push(msg.text()); });
  await setUp(page, { recipes: [CHILI], prices: PRICES, measures: false });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('White Chicken Chili');
  await expect(rows(page)).toHaveCount(4);
  await expect(page.locator('.ing-cost:visible')).toHaveCount(0);
  await expect(page.locator('.cost-total')).toBeHidden();
  // It says why, for whoever looks.
  await expect.poll(() => warned.some((t) => t.includes("Couldn't load Plates' measures.js"))).toBe(true);
});

test('recipe: with nothing priced yet, it says where to add prices', async ({ page }) => {
  await setUp(page, { recipes: [CHILI] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.cost-total')).toContainText('No prices for these yet');
  await expect(page.locator('.cost-total').getByRole('link', { name: /Prices page/ })).toHaveAttribute('href', '/prices.html');
});
