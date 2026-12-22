/**
 * Two ways prices get smarter: "How you shop" on the Prices page, which the
 * price lookup follows, and a recipe line with no price of its own borrowing
 * one for the same food at another fat level. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const today = new Date().toISOString();
const LOOKUP = { store: 'Walmart, Orem (Sandhill)', searches_left: 214, checked_at: today, notes: 'Great Value when Walmart has it.' };

async function savesNotes(page, reply = null) {
  const sent = [];
  await page.route('**/rest/v1/rpc/set_shop_notes', (route) => {
    sent.push(route.request().postDataJSON());
    return reply
      ? route.fulfill({ status: 400, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(reply) })
      : route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' }, body: '' });
  });
  return sent;
}

test('prices: "How you shop" shows the saved notes and saves a change', async ({ page }) => {
  await setUp(page, { lookup: LOOKUP });
  const sent = await savesNotes(page);
  await page.goto(`${ORIGIN}/prices.html`);
  const box = page.getByRole('textbox', { name: 'How you shop' });
  await expect(box).toHaveValue('Great Value when Walmart has it.');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();

  await box.fill('  Great Value when Walmart has it.\nMilk by the gallon.  ');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByText('Saved. New lookups will follow it.')).toBeVisible();
  expect(sent).toEqual([{ p: 'Great Value when Walmart has it.\nMilk by the gallon.' }]);
  await expect(box).toHaveValue('Great Value when Walmart has it.\nMilk by the gallon.');
  await expect(save).toBeDisabled();
  // Typing again clears the "Saved."
  await box.press('End');
  await box.type(' Tubs of yogurt.');
  await expect(page.getByText('Saved. New lookups will follow it.')).toBeHidden();
});

test('prices: a failed save says so and keeps what was typed', async ({ page }) => {
  await setUp(page, { lookup: LOOKUP });
  await savesNotes(page, { message: 'nope' });
  await page.goto(`${ORIGIN}/prices.html`);
  const box = page.getByRole('textbox', { name: 'How you shop' });
  await box.fill('Milk by the gallon.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText("Couldn't save how you shop. Try again.")).toBeVisible();
  await expect(box).toHaveValue('Milk by the gallon.');
  await expect(page.getByText('Saved. New lookups will follow it.')).toBeHidden();
});

test('prices: no "How you shop" without a price lookup', async ({ page }) => {
  await setUp(page, { lookup: null });
  await page.goto(`${ORIGIN}/prices.html`);
  await expect(page.getByRole('heading', { name: '💲 Prices' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'How you shop' })).toBeHidden();
});

const SMOOTHIE = {
  ...SAVED, id: 65, title: 'Protein Berry Smoothie', created_by: EMAIL, servings_count: 1,
  ingredients: ['1 cup Reduced Fat Milk', '1 cup coconut milk'],
  ingredient_items: [
    { qty: 1, unit: 'cup', size: null, name: 'reduced fat milk', staple: false },
    { qty: 1, unit: 'cup', size: null, name: 'coconut milk', staple: false },
  ],
};
const GV_1PCT = { id: 32, name: 'Great Value 1% Low-Fat Milk, Gallon', size: '1 gal', price: 3.38, store: 'Walmart', source: 'serpapi', seen_on: '2026-12-17', ingredient_key: '1% milk' };

test('recipe: a line with no price of its own is costed from the same food at another fat level, as an estimate', async ({ page }) => {
  await setUp(page, { recipes: [SMOOTHIE], prices: [GV_1PCT] });
  await page.goto(`${ORIGIN}/recipe.html?id=65`);
  const rows = page.locator('.ingredient-list.checkable li');
  await expect(rows.nth(0).locator('.ing-cost')).toHaveText('~$0.21');
  const tag = rows.nth(0).locator('.price-src');
  await expect(tag).toHaveText('Estimate from 1% milk');
  await expect(tag).toHaveClass(/estimate/);
  // Coconut milk is another food: nothing borrowed.
  await expect(rows.nth(1).locator('.ing-cost')).toHaveText('—');
  await expect(page.locator('.cost-total')).toContainText('~$0.21 a batch');
});
