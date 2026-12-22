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

test('list: start a new list empties it, after asking', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: { recipes: [{ id: 1, recipe_id: 40, times: 1 }], items: [{ id: 5, item: 'extra:milk', name: 'milk' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Start a new list' }).click();
  await expect(page.locator('.list-empty')).toBeVisible();
  expect(calls.listWrites.filter((w) => w.delete).map((w) => w.table).sort()).toEqual(['items', 'recipes']);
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
