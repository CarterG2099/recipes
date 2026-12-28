/**
 * The shopping list: recipes put on it from their page or the list, combined
 * into one list by store section with what to buy, ticked off and kept for the
 * household. Supabase is faked (see fakes.mjs), the list kept in its memory.
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const recipe = (id, title, lines) => ({
  ...SAVED, id, title, created_by: EMAIL, ingredients: lines, ingredient_items: lines.map(storedItem), servings: '4',
});
const DIP = recipe(40, 'Bean Dip', ['1 (16 ounce) can refried beans', '1 cup shredded Monterey Jack cheese', '1 tablespoon chili powder']);
const CHILI = recipe(41, 'White Chicken Chili', ['2 lb chicken breast', '1 cup shredded Monterey Jack cheese', '1 onion, diced', '1 tsp chili powder']);
const PRICES = [
  { id: 1, name: 'Great Value Shredded Monterey Jack Cheese', size: '8 oz', price: 2.24, seen_on: '2026-12-01', ingredient_key: null },
  { id: 2, name: 'Great Value Refried Beans', size: '16 oz', price: 0.98, seen_on: '2026-12-01', ingredient_key: null },
];
const line = (page, text) => page.locator('.list-line', { hasText: text });

test('list: recipes on the list become one list by store section, with what to buy and a total', async ({ page }) => {
  await setUp(page, { recipes: [DIP, CHILI], prices: PRICES, list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }, { id: 2, recipe_id: 41, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-recipe')).toHaveCount(2);
  await expect(page.locator('.list-aisle-name')).toHaveText(['Produce', 'Meat & seafood', 'Dairy & eggs', 'Canned & jarred']);
  const jack = line(page, 'monterey jack');
  await expect(jack).toHaveCount(1);
  await expect(jack).toContainText('2 cups');
  await expect(jack).toContainText('Buy 1 × 8 oz');
  await expect(jack).toContainText('Bean Dip + White Chicken Chili');
  await expect(jack.locator('.list-price')).toHaveText('$2.24');
  await expect(line(page, 'chicken breast').locator('.list-price')).toHaveText('No price');
  await expect(page.locator('.list-headline')).toHaveText('About $3.22');
  await expect(page.locator('.list-subline')).toHaveText('4 of 4 left to get · 2 without a price');
  // Staples are folded away, once each.
  await page.getByRole('button', { name: /You probably have these \(1\)/ }).click();
  await expect(page.locator('.list-staples .tag-chip')).toHaveText(['chili powder']);
});

test('list: more batches buy more, and the change is saved', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], prices: PRICES, list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'refried bean')).toContainText('Buy 1 × 16 oz');
  await page.getByRole('button', { name: 'More batches of Bean Dip' }).click();
  await expect(page.locator('.list-times')).toHaveText('1½×');
  await page.getByRole('button', { name: 'More batches of Bean Dip' }).click();
  await expect(line(page, 'refried bean')).toContainText('2 cans (16 oz)');
  await expect(line(page, 'refried bean')).toContainText('Buy 2 × 16 oz');
  await expect(line(page, 'refried bean').locator('.list-price')).toHaveText('$1.96');
  expect(calls.listWrites.filter((w) => w.update).map((w) => w.update.times)).toEqual([1.5, 2]);
});

test('list: ticking a line off moves it down, strikes it out and saves it for the household', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], prices: PRICES, list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await line(page, 'monterey jack').getByRole('checkbox').check();
  await expect(line(page, 'monterey jack')).toHaveClass(/done/);
  await expect(page.locator('.list-subline')).toHaveText('1 of 2 left to get');
  await expect(page.locator('.list-headline')).toHaveText('About $0.98');
  expect(calls.listWrites).toContainEqual({ table: 'items', upsert: { item: expect.stringMatching(/^monterey jack cheese\|ml$/), checked: true } });
  // Back next time, as someone else in the household would see it.
  await page.reload();
  await expect(line(page, 'monterey jack').getByRole('checkbox')).toBeChecked();
});

test('list: something added by hand goes under Other and can be taken off', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByLabel('Add something else to the list').fill('Paper towels');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const other = page.locator('.list-aisle', { has: page.locator('.list-aisle-name', { hasText: 'Other' }) });
  await expect(other.locator('.list-line')).toHaveText(/Paper towels/);
  // Just its name: no note under it.
  await expect(other.locator('.list-note')).toHaveText('');
  expect(calls.listWrites).toContainEqual({ table: 'items', upsert: { item: 'extra:paper towels', name: 'Paper towels', checked: false } });
  await page.getByRole('button', { name: 'More for Paper towels' }).click();
  await page.getByRole('dialog', { name: 'Paper towels' }).getByRole('button', { name: 'Take off this list' }).click();
  await expect(other).toHaveCount(0);
});

test('list: a staple you are out of moves onto the list', async ({ page }) => {
  await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: /^You probably have these/ }).click();
  await page.locator('.list-staples').getByRole('button', { name: 'chili powder' }).click();
  await expect(line(page, 'chili powder')).toContainText('1 tbsp');
  await expect(page.locator('.list-pantry')).toBeHidden();
});

test('list: a recipe can be added from the list and taken off it', async ({ page }) => {
  await setUp(page, { recipes: [DIP, CHILI], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: '+ Add a recipe' }).click();
  await page.getByLabel('Find a recipe to add').fill('chili');
  await page.locator('.list-pick', { hasText: 'White Chicken Chili' }).click();
  await expect(page.locator('.list-recipe')).toHaveCount(2);
  await expect(line(page, 'onion')).toBeVisible();
  await page.getByRole('button', { name: 'Take White Chicken Chili off the list' }).click();
  await expect(page.locator('.list-recipe')).toHaveCount(1);
  await expect(line(page, 'onion')).toHaveCount(0);
});

test('list: an empty list says how to start one', async ({ page }) => {
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-empty')).toBeVisible();
  await expect(page.locator('.list-subline')).toHaveText('Add recipes to make one list for the store.');
  await expect(page.getByRole('button', { name: 'Start a new list' })).toBeHidden();
});

test('list: start a new list empties it at once, and Undo brings it all back', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 2 }], items: [{ id: 5, item: 'extra:milk', name: 'milk', checked: true }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'milk')).toBeVisible();
  await page.getByRole('button', { name: 'Start a new list' }).click();
  await expect(page.locator('.list-empty')).toBeVisible();
  expect(calls.listWrites.filter((w) => w.delete).map((w) => w.table).sort()).toEqual(['items', 'recipes']);
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Started a new list');
  await expect(toast).toHaveClass(/toast--success/);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toBeHidden();
  await expect(line(page, 'milk').getByRole('checkbox')).toBeChecked();
  await expect(line(page, 'refried bean')).toContainText('2 cans');
  expect(calls.listWrites).toContainEqual({ table: 'recipes', upsert: { recipe_id: 40, times: 2 } });
  expect(calls.listWrites).toContainEqual({ table: 'items', upsert: { item: 'extra:milk', name: 'milk', checked: true } });
});

test('list: a recipe taken off comes back at its batch with Undo', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 2 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: 'Take Bean Dip off the list' }).click();
  await expect(line(page, 'refried bean')).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('Took Bean Dip off the list');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(line(page, 'refried bean')).toContainText('2 cans');
  expect(calls.listWrites.at(-1)).toEqual({ table: 'recipes', upsert: { recipe_id: 40, times: 2 } });
});

test('recipe page: Add to list puts the recipe on at the batch shown, and takes it off again', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  const btn = page.locator('.list-toggle');
  await expect(btn).toHaveText('🛒 Add to list');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await btn.click();
  await expect(btn).toHaveText('🛒 On your list · 1.5 batches');
  await expect(btn).toHaveAttribute('aria-pressed', 'true');
  expect(calls.listWrites).toContainEqual({ table: 'recipes', upsert: { recipe_id: 40, times: 1.5 } });
  await expect(page.getByRole('link', { name: 'See the list' })).toHaveAttribute('href', '/list.html');
  await btn.click();
  await expect(btn).toHaveText('🛒 Add to list');
  expect(calls.listWrites.at(-1)).toMatchObject({ table: 'recipes', delete: { id: 'eq.1000' } });
});

test('recipe page: a recipe already on the list says so', async ({ page }) => {
  await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 7, recipe_id: 40, times: 2 }] } });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  await expect(page.locator('.list-toggle')).toHaveText('🛒 On your list · 2 batches');
});

test('recipe page: visitors who are not signed in get no Add to list', async ({ page }) => {
  await setUp(page, { recipes: [DIP], signedOut: true });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  await expect(page.getByRole('heading', { name: 'Bean Dip' })).toBeVisible();
  await expect(page.locator('.list-toggle')).toBeHidden();
});

test('list: typing something and tapping away adds it, without pressing Add', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const box = page.getByLabel('Add something else to the list');
  await box.fill('Paper towels');
  await page.locator('h1').click();
  await expect(line(page, 'Paper towels')).toBeVisible();
  await expect(box).toHaveValue('');
  // Pressing Add (which takes focus from the box first) adds it once.
  await box.fill('Foil');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(line(page, 'Foil')).toHaveCount(1);
  // Tapping away from an empty box adds nothing.
  await box.focus();
  await page.locator('h1').click();
  expect(calls.listWrites.filter((w) => w.table === 'items').map((w) => w.upsert.name)).toEqual(['Paper towels', 'Foil']);
});

test('list: double tapping a line edits it on this list, priced from what is typed, and its tick stays as it was', async ({ page }) => {
  const calls = await setUp(page, {
    recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] },
    prices: [{ id: 1, name: 'Refried Beans', size: '16 oz', price: 0.98, store: 'Walmart', seen_on: '2026-12-10', ingredient_key: null }],
  });
  await page.goto(`${ORIGIN}/list.html`);
  const beans = line(page, 'refried bean');
  await expect(beans).toContainText('$0.98');
  await beans.locator('.list-name').dblclick();
  const edit = page.getByLabel('Edit refried bean');
  await expect(edit).toBeFocused();
  await expect(edit).toHaveValue('1 can (16 oz) refried bean');
  await edit.fill('3 cans (16 oz) refried beans');
  await edit.press('Enter');
  await expect(beans).toContainText('3 cans (16 oz)');
  await expect(beans).toContainText('$2.94');
  await expect(beans.getByRole('checkbox')).not.toBeChecked();
  expect(calls.listWrites).toContainEqual({ table: 'items', upsert: { item: expect.stringMatching(/^edit:refried bean\|/), name: '3 cans (16 oz) refried beans', checked: false } });
  // Kept: opened again it's still the edited line, and the recipe is untouched.
  await page.reload();
  await expect(beans).toContainText('$2.94');
  expect(calls.updates ?? []).toEqual([]);
  // Edited back to what the recipe says, the edit goes.
  await beans.locator('.list-name').dblclick();
  await page.getByLabel(/^Edit refried bean/).fill('1 can (16 oz) refried bean');
  await page.locator('h1').click();
  await expect(beans).toContainText('$0.98');
  expect(calls.listWrites.at(-1)).toEqual({ table: 'items', delete: { item: expect.stringMatching(/^eq\.edit:refried bean\|/) } });
});

test('list: one tap still ticks a line; Escape leaves an edit unchanged', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const cheese = line(page, 'monterey jack');
  await cheese.locator('.list-name').click();
  await expect(cheese.getByRole('checkbox')).toBeChecked();
  await expect(page.locator('.list-edit')).toHaveCount(0);
  await page.waitForTimeout(500);
  await cheese.locator('.list-name').dblclick();
  await page.getByLabel(/^Edit monterey jack/).fill('2 cups cheddar');
  await page.getByLabel(/^Edit monterey jack/).press('Escape');
  await expect(cheese).toContainText('monterey jack');
  await expect(cheese.getByRole('checkbox')).toBeChecked();
  expect(calls.listWrites.some((w) => String(w.upsert?.item ?? '').startsWith('edit:'))).toBe(false);
});

test('list: an edit to something added by hand stays exactly as typed, notes and all', async ({ page }) => {
  await setUp(page, { list: { recipes: [], items: [{ id: 5, item: 'extra:vital wheat gluten (winco)', name: 'Vital Wheat Gluten (winco)', checked: false }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const gluten = line(page, 'Vital Wheat Gluten');
  await gluten.locator('.list-name').dblclick();
  const edit = page.getByLabel(/^Edit Vital Wheat Gluten/);
  await expect(edit).toHaveValue('Vital Wheat Gluten (winco)');
  await edit.fill('Vital Wheat Gluten (winco)?');
  await edit.press('Enter');
  await expect(gluten.locator('.list-name')).toHaveText('Vital Wheat Gluten (winco)?');
  await page.reload();
  await expect(gluten.locator('.list-name')).toHaveText('Vital Wheat Gluten (winco)?');
});
