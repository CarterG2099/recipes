/**
 * Cost per serving on the recipe list: your household's recipes, from your
 * price list; never someone else's, and nothing for visitors.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const R = (id, title, lines, extra = {}) => ({ ...SAVED, id, title, created_by: EMAIL, servings_count: 4, servings: '4',
  ingredients: lines, ingredient_items: lines.map(storedItem), ...extra });
const PRICES = [{ id: 1, name: 'Chicken Breast', size: '1 lb', price: 4, seen_on: '2026-12-01', ingredient_key: null }];
const RECIPES = [
  R(1, 'Plain Chicken', ['2 lb chicken breast']),
  R(2, 'Lemon Chicken', ['2 lb chicken breast', '2 lemons']),
  R(3, 'Mom Chicken', ['4 lb chicken breast'], { created_by: 'mom@example.com' }),
  R(4, 'Their Chicken', ['2 lb chicken breast'], { created_by: 'stranger@example.com' }),
  R(5, 'No Servings', ['2 lb chicken breast'], { servings_count: null, servings: null }),
];
const row = (page, title) => page.locator('.recipe-row', { hasText: title });

test('list: your household\'s recipes show what a serving costs, "+" when some foods have no price', async ({ page }) => {
  await setUp(page, { recipes: RECIPES, prices: PRICES, household: [EMAIL, 'mom@example.com'] });
  await page.goto(`${ORIGIN}/`);
  await expect(row(page, 'Plain Chicken').locator('.row-cost')).toBeVisible();
  await expect(row(page, 'Plain Chicken').locator('.row-cost')).toHaveText('$2.00 a serving');
  await expect(row(page, 'Lemon Chicken').locator('.row-cost')).toHaveText('$2.00+ a serving');
  await expect(row(page, 'Mom Chicken').locator('.row-cost')).toHaveText('$4.00 a serving');
  await expect(row(page, 'No Servings').locator('.row-cost')).toBeHidden();
  // The time and servings line is unchanged.
  await expect(row(page, 'Plain Chicken').locator('.row-meta')).toHaveText('serves 4');
  await page.getByRole('button', { name: 'Others' }).click();
  await expect(row(page, 'Their Chicken')).toBeVisible();
  await expect(row(page, 'Their Chicken').locator('.row-cost')).toBeHidden();
});

test('list: no prices, or signed out, no costs', async ({ page, browser }) => {
  await setUp(page, { recipes: RECIPES, prices: [] });
  await page.goto(`${ORIGIN}/`);
  await expect(row(page, 'Plain Chicken')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('.row-cost:visible')).toHaveCount(0);

  const visitor = await (await browser.newContext()).newPage();
  const errors = [];
  visitor.on('pageerror', (e) => errors.push(e.message));
  await setUp(visitor, { recipes: RECIPES, prices: PRICES, signedOut: true });
  await visitor.goto(`${ORIGIN}/`);
  await expect(row(visitor, 'Their Chicken')).toBeVisible();
  await visitor.waitForTimeout(300);
  await expect(visitor.locator('.row-cost:visible')).toHaveCount(0);
  expect(errors).toEqual([]);
});
