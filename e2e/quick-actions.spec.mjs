/**
 * Things done without opening the edit form: Calculate macros and tags on the
 * browse list, tags on the recipe page, and Delete at the bottom of a recipe.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const mine = (id, title, extra = {}) => ({ ...SAVED, id, title, created_by: EMAIL, ...extra });
const NO_MACROS = mine(50, 'Turkey Chili', {
  servings: '6', servings_count: null, tags: ['chili'],
  ingredients: ['2 lb ground turkey', '1 can black beans', '1 onion'],
});
const HAS_MACROS = mine(51, 'Lemon Chicken', { calories: 400, protein_g: 50, carbs_g: 10, fat_g: 10, tags: ['potential'], ingredients: ['1 lb chicken'] });
const NO_INGREDIENTS = mine(52, 'Mystery Dish', { ingredients: [] });
const THEIRS = { ...SAVED, id: 53, title: 'Someone Else Soup', created_by: 'other@example.com', ingredients: ['1 onion'], tags: [] };
const ESTIMATE = {
  servings_count: 6, servings_guessed: false,
  per_serving: { calories: 452.3, protein_g: 48.2, carbs_g: 22.1, fat_g: 17.6, fiber_g: 6.1, sodium_mg: 540 },
  ingredients: [], totals: {},
};

const row = (page, title) => page.locator('.recipe-row', { hasText: title });

test('browse: Calculate macros estimates, saves, and shows the macros in the row without leaving the page', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS], estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  const btn = r.getByRole('button', { name: /Calculate macros/ });
  await expect(btn).toBeVisible();
  await expect(row(page, 'Lemon Chicken').getByRole('button', { name: /Calculate macros/ })).toBeHidden();

  await btn.click();
  await expect(r.locator('.macro-line')).toHaveText(/452 cal\s+48g P 43%\s+22g C 20%\s+18g F 35%/);
  await expect(btn).toBeHidden();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(calls.estimates).toEqual([{ title: 'Turkey Chili', ingredients: NO_MACROS.ingredients, servings_count: 6 }]);
  expect(calls.updates).toHaveLength(1);
  expect(calls.updates[0]).toMatchObject({
    id: 'eq.50',
    body: { servings_count: 6, calories: 452.3, protein_g: 48.2, carbs_g: 22.1, fat_g: 17.6, fiber_g: 6.1, sodium_mg: 540, nutrition_source: 'gemini' },
  });
});

test('browse: no Calculate button without ingredients, or on someone else\'s recipe', async ({ page }) => {
  await setUp(page, { recipes: [NO_INGREDIENTS, THEIRS, NO_MACROS], admin: false, estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Others' }).click();
  await expect(row(page, 'Someone Else Soup')).toBeVisible();
  await expect(row(page, 'Someone Else Soup').getByRole('button', { name: /Calculate macros/ })).toBeHidden();
  await expect(row(page, 'Someone Else Soup').getByRole('button', { name: /Edit tags/ })).toBeHidden();
  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(row(page, 'Mystery Dish').getByRole('button', { name: /Calculate macros/ })).toBeHidden();
  await expect(row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ })).toBeVisible();
});

test('browse: when the estimate has no per-serving numbers, say so and save nothing', async ({ page }) => {
  const calls = await setUp(page, {
    recipes: [NO_MACROS],
    estimate: { servings_count: null, per_serving: null, warning: 'Enter how many servings this makes to get per-serving numbers.' },
  });
  await page.goto(`${ORIGIN}/`);
  await row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ }).click();
  await expect(row(page, 'Turkey Chili').locator('.calc-error')).toContainText("Couldn't tell how many servings");
  expect(calls.updates).toEqual([]);
  await expect(row(page, 'Turkey Chili').locator('.row-macros')).toBeHidden();
});

test('browse: a failed estimate shows a message on the row', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS], estimate: { error: 'The estimator is busy right now — please try again in a moment.' } });
  await page.goto(`${ORIGIN}/`);
  await row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ }).click();
  await expect(row(page, 'Turkey Chili').locator('.calc-error')).toContainText('busy');
  expect(calls.updates).toEqual([]);
});

test('browse: Tags opens a menu of every tag; tapping one saves it, and a new one can be added', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  await row(page, 'Turkey Chili').getByRole('button', { name: 'Edit tags for Turkey Chili' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);

  const sheet = page.getByRole('dialog', { name: 'Tags for Turkey Chili' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: '✓ chili' })).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'potential' }).click();
  await expect(sheet.getByRole('button', { name: '✓ potential' })).toBeVisible();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toEqual({ id: 'eq.50', body: { tags: ['chili', 'potential'] } });

  // Typing an existing tag in another case reuses it rather than making a second one.
  await sheet.getByLabel('New tag').fill('CHILI');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await sheet.getByLabel('New tag').fill('  weeknight  ');
  await sheet.getByRole('button', { name: 'Add' }).click();
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates[1]).toEqual({ id: 'eq.50', body: { tags: ['chili', 'potential', 'weeknight'] } });

  await sheet.getByRole('button', { name: '✓ chili' }).click();
  await expect.poll(() => calls.updates.length).toBe(3);
  expect(calls.updates[2]).toEqual({ id: 'eq.50', body: { tags: ['potential', 'weeknight'] } });

  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toBeHidden();
  await expect(row(page, 'Turkey Chili').locator('.ct')).toHaveText(['potential', 'weeknight']);
});

test('recipe page: Tags menu saves straight away, and Delete is at the bottom', async ({ page }) => {
  const calls = await setUp(page, { recipes: [HAS_MACROS, NO_MACROS] });
  await page.goto(`${ORIGIN}/recipe.html?id=51`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Lemon Chicken');

  await page.getByRole('button', { name: /Tags/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Tags for Lemon Chicken' });
  await sheet.getByRole('button', { name: '✓ potential' }).click();
  await sheet.getByRole('button', { name: 'chili' }).click();
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates.map((u) => u.body)).toEqual([{ tags: [] }, { tags: ['chili'] }]);
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.cardtags .badge')).toHaveText(['chili']);

  // Delete: gone from the top, at the end of the recipe, still asks first.
  await expect(page.locator('.recipe-detail .header-actions').getByRole('button', { name: /Delete/ })).toHaveCount(0);
  const del = page.locator('.recipe-danger').getByRole('button', { name: /Delete recipe/ });
  await expect(del).toBeVisible();
  const isLast = await del.evaluate((b) => b.closest('article').lastElementChild === b.closest('.recipe-danger'));
  expect(isLast).toBe(true);
  await del.click();
  await expect(page.getByRole('heading', { name: 'Delete recipe?' })).toBeVisible();
});
