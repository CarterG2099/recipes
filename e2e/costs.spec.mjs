/**
 * What each ingredient costs, at the right of its line, and the total. The
 * numbers come from the database (faked here: ingredient_costs on the row);
 * the page shows them at the batch size and lets you choose the price item.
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
  price_picks: {},
  ingredient_costs: [
    { price_id: 1, cost: 6, estimate: false, auto: true },
    { price_id: 2, cost: 1.21, estimate: true, auto: true },
    { staple: true },
    { price_id: null, cost: null, estimate: false, auto: true },
  ],
  cost_total: 7.21,
};
const PRICES = [
  { id: 1, name: 'Chicken Breast', size: 'per lb', price: 3 },
  { id: 2, name: 'Cottage Cheese 1%', size: '24 oz', price: 3.48 },
  { id: 3, name: 'Frozen Sweet Corn', size: '12 oz', price: 1.24 },
  { id: 4, name: 'Frozen Peas', size: '12 oz', price: 1.12 },
];
const rows = (page) => page.locator('.ingredient-list.checkable li');
const cost = (page, i) => rows(page).nth(i).locator('.ing-cost');

test('recipe: each ingredient\'s cost at the far right, staples left out, and a total with per serving', async ({ page }) => {
  await setUp(page, { recipes: [CHILI], prices: PRICES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(cost(page, 0)).toHaveText('$6.00');
  await expect(cost(page, 1)).toHaveText('~$1.21');
  await expect(cost(page, 2)).toBeHidden();
  await expect(cost(page, 3)).toHaveText('—');
  const row = await rows(page).nth(0).boundingBox();
  const box = await cost(page, 0).boundingBox();
  expect(box.x + box.width).toBeGreaterThan(row.x + row.width - 2);
  await expect(page.locator('.cost-total')).toHaveText('Total ~$7.21 · ~$1.20 a serving · 1 not priced');

  // Twice the batch, twice the cost; per serving stays the same.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(cost(page, 0)).toHaveText('$12.00');
  await expect(page.locator('.cost-total')).toHaveText('Total ~$14.42 · ~$1.20 a serving · 1 not priced');
  // Tapping a cost doesn't tick the line off.
  await expect(rows(page).nth(0)).not.toHaveClass(/checked/);
});

test('recipe: tapping a cost lets you choose the price item, which is saved and shown', async ({ page }) => {
  const calls = await setUp(page, {
    recipes: [CHILI], prices: PRICES,
    updated: (id, body) => ({
      price_picks: body.price_picks,
      ingredient_costs: [...CHILI.ingredient_costs.slice(0, 3), { price_id: 3, cost: 0.83, estimate: true, auto: false }],
      cost_total: 8.04,
    }),
  });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await cost(page, 3).click();
  const dialog = page.getByRole('dialog', { name: 'Choose a price' });
  await expect(dialog).toContainText('Price for frozen corn');
  await expect(rows(page).nth(3)).not.toHaveClass(/checked/);
  await dialog.getByLabel('Search prices').fill('frozen');
  await expect(dialog.getByRole('option')).toHaveText([/Match it automatically/, /No price for this/, /Frozen Peas/, /Frozen Sweet Corn/]);
  await dialog.getByRole('option', { name: /Frozen Sweet Corn/ }).click();

  await expect(dialog).toBeHidden();
  expect(calls.updates).toEqual([{ id: 'eq.31', body: { price_picks: { 'frozen corn': 3 } } }]);
  await expect(cost(page, 3)).toHaveText('~$0.83');
  await expect(page.locator('.cost-total')).toHaveText('Total ~$8.04 · ~$1.34 a serving');
});

test('recipe: "No price for this" and back to automatic', async ({ page }) => {
  const calls = await setUp(page, { recipes: [{ ...CHILI, price_picks: { 'frozen corn': null } }], prices: PRICES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await cost(page, 1).click();
  await page.getByRole('option', { name: 'No price for this' }).click();
  await cost(page, 3).click();
  await page.getByRole('option', { name: 'Match it automatically' }).click();
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates[0].body).toEqual({ price_picks: { 'frozen corn': null, 'cottage cheese': null } });
  expect(calls.updates[1].body).toEqual({ price_picks: {} });
});

test('recipe: costs only for whoever can edit it, not for others or when signed out', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, created_by: 'someone@test.invalid' }], admin: false });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.getByRole('button', { name: /Copy to mine/ })).toBeVisible();
  await expect(page.locator('.ing-cost:visible')).toHaveCount(0);
  await expect(page.locator('.cost-total')).toBeHidden();
});

test('recipe: signed out, no costs', async ({ page }) => {
  await setUp(page, { recipes: [CHILI], signedOut: true });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('White Chicken Chili');
  await expect(page.locator('.ing-cost:visible')).toHaveCount(0);
  await expect(page.locator('.cost-total')).toBeHidden();
});

test('recipe: with nothing priced yet, it says where to add prices', async ({ page }) => {
  const none = { ...CHILI, cost_total: null, ingredient_costs: CHILI.ingredient_costs.map((e) => (e.staple ? e : { price_id: null, cost: null })) };
  await setUp(page, { recipes: [none] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.cost-total')).toContainText('No prices for these yet');
  await expect(page.locator('.cost-total').getByRole('link', { name: /Prices page/ })).toHaveAttribute('href', '/prices.html');
});
