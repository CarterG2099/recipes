/**
 * The browse list's macro line, macro bar and plant chips. Supabase is faked
 * (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const CHILI = {
  ...SAVED, id: 38, title: 'High-Protein White Chicken Chili', created_by: EMAIL,
  calories: 463, protein_g: 68, carbs_g: 28, fat_g: 7,
  ingredients: [
    '3 lb boneless skinless chicken breast', '2 cans (15 oz) great northern beans, drained and rinsed',
    '1 onion, diced', '2 poblano peppers (or green bell peppers), diced', '1 cup frozen corn',
    '2 cans (4 oz) diced green chiles', '4 cloves garlic, minced', '1 tsp chili powder', '1 tsp lemon pepper', '1 lime, juiced',
  ],
};
const PLAIN = { ...SAVED, id: 31, title: 'Plain Chicken', created_by: EMAIL, ingredients: ['2 lb chicken breast', '1 tsp salt'] };

const row = (page, title) => page.locator('.recipe-row', { hasText: title });

test('browse: a recipe with nutrition shows calories, each macro in grams and %, and a matching bar', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'White Chicken Chili');
  await expect(r.locator('.macro-line')).toHaveText(/463 cal\s+68g P 59%\s+28g C 24%\s+7g F 14%/);
  const widths = await r.locator('.macro-bar > span').evaluateAll((spans) => spans.map((s) => s.style.width));
  expect(widths).toEqual(['59%', '24%', '14%']);
  await expect(r.locator('.macro-bar')).toHaveAttribute('aria-label', 'Protein 59%, carbs 24%, fat 14% of calories');
});

test('browse: plant chips count each kind, and seasonings are not counted', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const chips = row(page, 'White Chicken Chili').locator('.plant-chip');
  await expect(chips).toHaveText(['🌱 7 plants', '🥬 5 veg', '🍎 1 fruit', '🫘 1 legume']);
  await expect(row(page, 'White Chicken Chili').locator('.row-plants'))
    .toHaveAttribute('title', /onion/);
});

test('browse: no macro line without nutrition, and no plant chips without plants', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Plain Chicken');
  await expect(r.locator('.row-title')).toBeVisible();
  await expect(r.locator('.row-macros')).toBeHidden();
  await expect(r.locator('.row-plants')).toBeHidden();
});
