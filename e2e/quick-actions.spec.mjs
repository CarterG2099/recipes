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
  await expect(row(page, 'Someone Else Soup').getByRole('button', { name: /Add a tag to/ })).toBeHidden();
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

const tagsOf = (scope, cls = '.ct') => scope.locator(`${cls}:not(.ct-add)`);
const picker = (page) => page.getByRole('dialog', { name: 'Add a tag' });

test('browse: tags show on each row; "+" opens a searchable dropdown that adds a tag without leaving the page', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await expect(tagsOf(r)).toHaveText(['chili×']);

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect(picker(page)).toBeVisible();
  const search = picker(page).getByLabel('Search tags');
  await expect(search).toBeFocused();
  // Offers tags in use that this recipe doesn't have yet.
  await expect(picker(page).getByRole('option')).toHaveText(['potential']);

  await search.fill('pot');
  await search.press('Enter');
  await expect(picker(page)).toBeHidden();
  await expect(tagsOf(r)).toHaveText(['chili×', 'potential×']);
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toEqual({ id: 'eq.50', body: { tags: ['chili', 'potential'] } });
});

test('browse: typing a new name offers to create it; an existing tag in another case is reused', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await picker(page).getByLabel('Search tags').fill('  weeknight   meals ');
  await picker(page).getByRole('option', { name: 'Create “weeknight meals”' }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body).toEqual({ tags: ['chili', 'weeknight meals'] });

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await picker(page).getByLabel('Search tags').fill('POTENTIAL');
  await expect(picker(page).getByRole('option')).toHaveText(['potential']);
  await picker(page).getByLabel('Search tags').press('Enter');
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates[1].body).toEqual({ tags: ['chili', 'weeknight meals', 'potential'] });
});

test('browse: × removes a tag; Escape or a tap outside closes the dropdown without changes', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await r.getByRole('button', { name: 'Remove tag chili from Turkey Chili' }).click();
  await expect(tagsOf(r)).toHaveCount(0);
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toEqual({ id: 'eq.50', body: { tags: [] } });

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toBeHidden();
  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(picker(page)).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(picker(page)).toBeHidden();
  expect(calls.updates).toHaveLength(1);
});

test('browse: someone else\'s recipe shows its tags but no + or ×', async ({ page }) => {
  await setUp(page, { recipes: [{ ...THEIRS, tags: ['soup'] }], admin: false });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Others' }).click();
  const r = row(page, 'Someone Else Soup');
  await expect(tagsOf(r)).toHaveText(['soup×']);
  await expect(r.locator('.ct-x')).toBeHidden();
  await expect(r.getByRole('button', { name: /Add a tag/ })).toBeHidden();
});

test('recipe page: the same + dropdown and ×, and Delete is at the bottom', async ({ page }) => {
  const calls = await setUp(page, { recipes: [HAS_MACROS, NO_MACROS] });
  await page.goto(`${ORIGIN}/recipe.html?id=51`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Lemon Chicken');
  const tags = tagsOf(page.locator('.cardtags'), '.badge');
  await expect(tags).toHaveText(['potential×']);

  await page.getByRole('button', { name: 'Remove tag potential' }).click();
  await page.getByRole('button', { name: 'Add a tag', exact: true }).click();
  await picker(page).getByRole('option', { name: 'chili' }).click();
  await expect(tags).toHaveText(['chili×']);
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates.map((u) => u.body)).toEqual([{ tags: [] }, { tags: ['chili'] }]);

  // Delete: gone from the top, at the end of the recipe, still asks first.
  await expect(page.locator('.recipe-detail .header-actions').getByRole('button', { name: /Delete/ })).toHaveCount(0);
  const del = page.locator('.recipe-danger').getByRole('button', { name: /Delete recipe/ });
  await expect(del).toBeVisible();
  const isLast = await del.evaluate((b) => b.closest('article').lastElementChild === b.closest('.recipe-danger'));
  expect(isLast).toBe(true);
  await del.click();
  await expect(page.getByRole('heading', { name: 'Delete recipe?' })).toBeVisible();
});

test('browse: on a wide screen the + stays on the tags\' line, and time/servings sit on the title line', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'narrow phones wrap tags legitimately');
  const LONG = mine(60, 'Red Chicken & Lentil Chili', {
    prep_time_minutes: 20, cook_time_minutes: 450, servings: '6 (about 2 cups)',
    tags: ['potential', 'high protein', 'crockpot', 'meal prep', 'freezer', 'chili'], ingredients: ['1 onion'],
  });
  await setUp(page, { recipes: [LONG] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Red Chicken & Lentil Chili');
  const lastTag = await r.locator('.ct:not(.ct-add)').last().boundingBox();
  const plus = await r.getByRole('button', { name: /Add a tag to/ }).boundingBox();
  expect(Math.abs(plus.y - lastTag.y)).toBeLessThan(4);
  const title = await r.locator('.row-title').boundingBox();
  const meta = await r.locator('.row-meta').boundingBox();
  await expect(r.locator('.row-meta')).toHaveText('470 min · serves 6 (about 2 cups)');
  expect(meta.y).toBeLessThan(title.y + title.height);
  expect(meta.x).toBeGreaterThan(title.x + title.width);
});
