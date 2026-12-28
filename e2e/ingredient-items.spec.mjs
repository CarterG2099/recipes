/**
 * ingredient_items: each ingredient line read into { qty, unit, size, name,
 * staple } on the edit page, shown under its box, correctable by hand, and
 * saved alongside the text. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, LINK, DRAFT } from './fakes.mjs';

const LINES = [
  'For the chili:',
  '3 lb boneless skinless chicken breast',
  '2 cans (15 oz) great northern beans, drained and rinsed',
  '2 cans diced green chiles',
  '(optional)',
  'Salt to taste',
];
const RECIPE = { ...SAVED, ingredients: LINES, ingredient_items: null };

const box = (page, i) => page.getByPlaceholder('1 cup flour').nth(i);
const readAs = (page, i) => page.locator('.line-main').nth(i).locator('.item-read');
const saveButton = (page) => page.getByRole('button', { name: 'Save recipe' });

test('edit: each line shows what it was read as, and saving stores one entry per line', async ({ page }) => {
  const calls = await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(box(page, 1)).toHaveValue(LINES[1]);

  await expect(readAs(page, 0)).toBeHidden();   // a heading isn't an ingredient
  await expect(readAs(page, 1)).toHaveText('3 lb · chicken breast');
  await expect(readAs(page, 2)).toHaveText('2 can (15 oz) · great northern bean');
  await expect(readAs(page, 4)).toHaveText("Couldn't read this — tap to fix");
  await expect(readAs(page, 5)).toHaveText('salt · staple');

  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body.ingredient_items).toEqual([
    null,
    { qty: 3, unit: 'lb', size: null, name: 'chicken breast', staple: false },
    { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'great northern bean', staple: false },
    { qty: 2, unit: 'can', size: null, name: 'diced green chile', staple: false },
    null,
    { qty: null, unit: null, size: null, name: 'salt', staple: true },
  ]);
});

test('edit: a hand fix is saved, shown as fixed, and survives the next save', async ({ page }) => {
  const calls = await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await readAs(page, 3).click();
  const editor = page.locator('.item-edit').filter({ visible: true });
  await editor.getByLabel('Size', { exact: true }).fill('4');
  await editor.getByLabel('Size unit').selectOption('oz');
  await editor.getByLabel('Name').fill('Green Chile');
  await editor.getByRole('button', { name: 'Done' }).click();
  await expect(readAs(page, 3)).toHaveText('2 can (4 oz) · green chile · fixed by hand');

  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  const fixed = { qty: 2, unit: 'can', size: { qty: 4, unit: 'oz' }, name: 'green chile', staple: false };
  expect(calls.updates[0].body.ingredient_items[3]).toEqual(fixed);
});

const FIXED = { qty: 2, unit: 'can', size: { qty: 4, unit: 'oz' }, name: 'green chile', staple: false };
const WITH_FIX = { ...RECIPE, ingredient_items: [null, null, null, FIXED, null, null] };

test('edit: a saved fix is shown when the recipe is opened again, and a save that doesn\'t touch its line keeps it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [WITH_FIX] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(readAs(page, 3)).toHaveText('2 can (4 oz) · green chile · fixed by hand');
  await box(page, 1).fill('2 lb boneless skinless chicken breast');   // another line changes
  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body.ingredient_items[3]).toEqual(FIXED);
  expect(calls.updates[0].body.ingredient_items[1]).toEqual({ qty: 2, unit: 'lb', size: null, name: 'chicken breast', staple: false });
});

test('edit: changing a fixed line\'s text drops its fix and reads it again', async ({ page }) => {
  const calls = await setUp(page, { recipes: [WITH_FIX] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(readAs(page, 3)).toHaveText(/fixed by hand/);
  await box(page, 3).fill('3 cans diced green chiles');
  await expect(readAs(page, 3)).toHaveText('3 can · diced green chile');
  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body.ingredient_items[3]).toEqual({ qty: 3, unit: 'can', size: null, name: 'diced green chile', staple: false });
});

test('edit: Undo fix goes back to what the line reads as', async ({ page }) => {
  const fixed = { qty: 2, unit: 'can', size: { qty: 4, unit: 'oz' }, name: 'green chile', staple: false };
  await setUp(page, { recipes: [{ ...RECIPE, ingredient_items: [null, null, null, fixed, null, null] }] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await readAs(page, 3).click();
  await page.locator('.item-edit').filter({ visible: true }).getByRole('button', { name: 'Undo fix' }).click();
  await expect(readAs(page, 3)).toHaveText('2 can · diced green chile');
});

test('edit: an imported recipe is saved with its entries filled in', async ({ page }) => {
  const calls = await setUp(page, { draft: { ...DRAFT, ingredients: ['3 large egg whites', '3/4 cup granulated sugar'] } });
  await page.goto(`${ORIGIN}/edit.html`);
  await page.getByRole('button', { name: /A link/ }).click();
  await page.getByLabel('Recipe link').fill(LINK);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(readAs(page, 0)).toHaveText('3 · egg white');
  await saveButton(page).click();
  await expect.poll(() => calls.inserts.length).toBe(1);
  expect(calls.inserts[0].ingredient_items).toEqual([
    { qty: 3, unit: null, size: null, name: 'egg white', staple: false },
    { qty: 0.75, unit: 'cup', size: null, name: 'granulated sugar', staple: false },
  ]);
});

test('edit: Re-estimate works out the unsaved lines the way Calculate does, and saving keeps where the numbers came from', async ({ page }) => {
  const COCONUT = {
    ...SAVED, id: 71, title: 'Coconut Lime Chicken', servings: '4', servings_count: 4,
    ingredients: ['4 chicken breasts', '3 tbsp butter'], ingredient_items: null,
    calories: 675, protein_g: 56.6, carbs_g: 61.9, fat_g: 20.7, fiber_g: 1.8, sodium_mg: 768, nutrition_source: 'lookup',
  };
  const calls = await setUp(page, {
    recipes: [COCONUT],
    estimate: { servings_count: 4, source: 'lookup', lines: [],
      per_serving: { calories: 637, protein_g: 56.6, carbs_g: 61.9, fat_g: 16.4, fiber_g: 1.8, sodium_mg: 734 } },
  });
  await page.goto(`${ORIGIN}/edit.html?id=71`);
  await box(page, 1).fill('1.5 tbsp butter');

  const button = page.getByRole('button', { name: '↻ Re-estimate' });
  await expect(page.getByRole('button', { name: /Estimate from ingredients/ })).toHaveCount(0);
  await button.click();
  await expect.poll(() => calls.estimates.length).toBe(1);
  expect(calls.estimates[0]).toEqual({
    title: 'Coconut Lime Chicken',
    ingredients: ['4 chicken breasts', '1.5 tbsp butter'],
    ingredient_items: [
      { qty: 4, unit: null, size: null, name: 'chicken breast', staple: false },
      { qty: 1.5, unit: 'tbsp', size: null, name: 'butter', staple: false },
    ],
    servings_count: 4,
  });
  await expect(page.locator('.form-group').filter({ has: page.locator('.form-label', { hasText: /^Calories$/ }) }).locator('input')).toHaveValue('637');
  await expect(page.locator('.form-group').filter({ has: page.locator('.form-label', { hasText: /^Fat \(g\)$/ }) }).locator('input')).toHaveValue('16.4');
  await expect(page.getByText('Looked up from the ingredients, some estimated by AI')).toBeVisible();

  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body).toMatchObject({ calories: 637, fat_g: 16.4, sodium_mg: 734, nutrition_source: 'lookup' });
});

test('edit: Re-estimate\'s serving weight and rest of the label are saved with its numbers', async ({ page }) => {
  const COCONUT = {
    ...SAVED, id: 71, title: 'Coconut Lime Chicken', servings: '4', servings_count: 4,
    ingredients: ['4 chicken breasts', '3 tbsp butter'], ingredient_items: null,
    calories: 675, protein_g: 56.6, carbs_g: 61.9, fat_g: 20.7, fiber_g: 1.8, sodium_mg: 768, nutrition_source: 'lookup',
    serving_grams: 300, label_nutrients: { saturated_fat_g: 9 },
  };
  const label_nutrients = { saturated_fat_g: 6.1, cholesterol_mg: 150, sugars_g: null };
  const calls = await setUp(page, {
    recipes: [COCONUT],
    estimate: { servings_count: 4, source: 'ingredients', lines: [], serving_grams: 288, label_nutrients,
      per_serving: { calories: 637, protein_g: 56.6, carbs_g: 61.9, fat_g: 16.4, fiber_g: 1.8, sodium_mg: 734 } },
  });
  await page.goto(`${ORIGIN}/edit.html?id=71`);
  await box(page, 1).fill('1.5 tbsp butter');
  await page.getByRole('button', { name: '↻ Re-estimate' }).click();
  await expect.poll(() => calls.estimates.length).toBe(1);
  await expect(page.locator('.form-group').filter({ has: page.locator('.form-label', { hasText: /^Calories$/ }) }).locator('input')).toHaveValue('637');
  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body).toMatchObject({ calories: 637, serving_grams: 288, label_nutrients });
});

test('edit: a save that doesn\'t touch the nutrition sends the serving weight and label back as loaded', async ({ page }) => {
  const label_nutrients = { saturated_fat_g: 9 };
  const calls = await setUp(page, { recipes: [{ ...RECIPE, calories: 300, protein_g: 20, carbs_g: 10, fat_g: 5, servings_count: 4, serving_grams: 300, label_nutrients }] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(box(page, 1)).toHaveValue(LINES[1]);
  await saveButton(page).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body).toMatchObject({ serving_grams: 300, label_nutrients });
});

test('edit: with no numbers yet the button still says Estimate from ingredients', async ({ page }) => {
  await setUp(page, { recipes: [{ ...RECIPE, calories: null, protein_g: null, carbs_g: null, fat_g: null }] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(page.getByRole('button', { name: '✨ Estimate from ingredients' })).toBeVisible();
  await expect(page.getByRole('button', { name: '↻ Re-estimate' })).toHaveCount(0);
});

test('edit: changing an ingredient marks the nutrition out of date until it is re-estimated', async ({ page }) => {
  const COCONUT = {
    ...SAVED, id: 71, title: 'Coconut Lime Chicken', servings: '4', servings_count: 4,
    ingredients: ['4 chicken breasts', '3 tbsp butter'], ingredient_items: null,
    calories: 675, protein_g: 56.6, carbs_g: 61.9, fat_g: 20.7, fiber_g: 1.8, sodium_mg: 768, nutrition_source: 'lookup',
  };
  await setUp(page, {
    recipes: [COCONUT],
    estimate: { servings_count: 4, source: 'lookup', lines: [],
      per_serving: { calories: 637, protein_g: 56.6, carbs_g: 61.9, fat_g: 16.4, fiber_g: 1.8, sodium_mg: 734 } },
  });
  await page.goto(`${ORIGIN}/edit.html?id=71`);
  const stale = page.locator('.nutrition-stale');
  await expect(box(page, 1)).toHaveValue('3 tbsp butter');
  await expect(stale).toBeHidden();

  await box(page, 1).fill('1.5 tbsp butter');
  await expect(stale).toBeVisible();
  await expect(stale).toContainText('Out of date');
  await expect(page.locator('.field-grid.is-stale')).toHaveCount(1);

  await box(page, 1).fill('3 tbsp butter');    // put back as it was
  await expect(stale).toBeHidden();

  await box(page, 1).fill('1.5 tbsp butter');
  await expect(stale).toBeVisible();
  await page.getByRole('button', { name: '↻ Re-estimate' }).click();
  await expect(stale).toBeHidden();
  await expect(page.locator('.field-grid.is-stale')).toHaveCount(0);

  // Changed again after re-estimating: out of date again.
  await box(page, 1).fill('1 tbsp butter');
  await expect(stale).toBeVisible();
});
