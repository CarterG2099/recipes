/**
 * "Needs review" on the browse list and the recipe page, for recipes bulk add
 * saved before anyone checked them. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const recipe = (id, title, needs_review) => ({ ...SAVED, id, title, needs_review, created_by: EMAIL });
const RECIPES = [recipe(31, 'Meringue Cookies', false), recipe(32, 'Gnocchi Soup', true), recipe(33, 'Banana Bread', true)];

const titles = (page) => page.locator('.recipe-row .row-title > span:nth-child(2)');
const reviewChip = (page) => page.getByRole('button', { name: /Needs review/ });

test('browse: a Needs review filter with a count, and a badge on each one', async ({ page }) => {
  await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/`);
  await expect(titles(page)).toHaveText(['Meringue Cookies', 'Gnocchi Soup', 'Banana Bread']);
  await expect(reviewChip(page)).toContainText('2');
  await expect(page.locator('.review-badge:visible')).toHaveCount(2);

  await reviewChip(page).click();
  await expect(titles(page)).toHaveText(['Gnocchi Soup', 'Banana Bread']);
  await reviewChip(page).click();
  await expect(titles(page)).toHaveCount(3);
});

test('browse: ?review=1 (where bulk add sends you) opens with the filter on', async ({ page }) => {
  await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/?review=1`);
  await expect(titles(page)).toHaveText(['Gnocchi Soup', 'Banana Bread']);
  await expect(reviewChip(page)).toHaveClass(/active/);
});

test('browse: no filter when nothing needs review', async ({ page }) => {
  await setUp(page, { recipes: [recipe(31, 'Meringue Cookies', false)] });
  await page.goto(`${ORIGIN}/`);
  await expect(titles(page)).toHaveText(['Meringue Cookies']);
  await expect(reviewChip(page)).toBeHidden();
});

test('recipe: a banner offers Edit or Looks good, and Looks good clears it', async ({ page }) => {
  const calls = await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/recipe.html?id=32`);
  const banner = page.locator('.review-banner');
  await expect(banner).toContainText('Needs review');
  await expect(banner.getByRole('link', { name: 'Edit' })).toHaveAttribute('href', '/edit.html?id=32');

  await banner.getByRole('button', { name: /Looks good/ }).click();
  await expect(banner).toBeHidden();
  expect(calls.updates).toEqual([{ id: 'eq.32', body: { needs_review: false } }]);
});

test('recipe: no banner on a recipe that is already reviewed', async ({ page }) => {
  await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Meringue Cookies');
  await expect(page.locator('.review-banner')).toBeHidden();
});

test('recipe and edit pages call prep time "Hands-on"', async ({ page }) => {
  await setUp(page, { recipes: [{ ...recipe(31, 'Meringue Cookies', false), prep_time_minutes: 20, cook_time_minutes: 120 }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-meta')).toContainText('Hands-on 20 min');
  await expect(page.locator('.recipe-meta')).not.toContainText('Prep');
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  await expect(page.getByText('Hands-on (min)')).toBeVisible();
});

test('recipe page: Ounces shows liquids in fl oz and weights in oz, and follows the batch size', async ({ page }) => {
  await setUp(page, { recipes: [{ ...recipe(31, 'White Chicken Chili', false),
    ingredients: ['3 cups chicken broth', '3 lb chicken breast', '2 tbsp lime juice', '4 poblano peppers, diced'] }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const items = page.locator('.ingredient-list.checkable li > span:first-child');
  const rows = page.locator('.ingredient-list.checkable li');
  await expect(items).toHaveText(['3 cups chicken broth', '3 lb chicken breast', '2 tbsp lime juice', '4 poblano peppers, diced']);

  await page.getByRole('button', { name: 'Ounces', exact: true }).click();
  await expect(items).toHaveText(['24 fl oz chicken broth', '48 oz chicken breast', '2 tbsp lime juice', '4 poblano peppers, diced (~16 oz)']);

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.locator('.scale-value')).toHaveText('2×');
  await expect(items.first()).toHaveText('48 fl oz chicken broth');

  await page.getByRole('button', { name: 'US', exact: true }).click();
  await expect(items.first()).toHaveText('6 cups chicken broth');
});

test('recipe page: ⇄ switches one ingredient\'s units without ticking it off, and the main switch resets it', async ({ page }) => {
  await setUp(page, { recipes: [{ ...recipe(31, 'White Chicken Chili', false),
    ingredients: ['3 cups chicken broth', '3 lb chicken breast', '3 eggs'] }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const items = page.locator('.ingredient-list.checkable li > span:first-child');
  const rows = page.locator('.ingredient-list.checkable li');
  const swap = (i) => rows.nth(i).getByRole('button', { name: /Switch units/ });
  await expect(items.first()).toHaveText(/3 cups chicken broth/);
  await expect(swap(2)).toBeHidden();   // "3 eggs" has nothing to switch

  await swap(0).click();
  await expect(items.nth(0)).toHaveText(/^24 fl oz chicken broth/);
  await expect(items.nth(1)).toHaveText(/^3 lb chicken breast/);   // the others stay as they were
  await expect(rows.nth(0)).not.toHaveClass(/checked/);
  await swap(0).click();
  await expect(items.nth(0)).toHaveText(/^710 ml chicken broth/);
  await swap(0).click();
  await expect(items.nth(0)).toHaveText(/^3 cups chicken broth/);

  await swap(1).click();
  await expect(items.nth(1)).toHaveText(/^48 oz chicken breast/);
  await page.getByRole('button', { name: 'Metric', exact: true }).click();
  await expect(items.nth(0)).toHaveText(/^710 ml chicken broth/);
  await expect(items.nth(1)).toHaveText(/^1.36 kg chicken breast/);
});

test('recipe page: Ounces adds the standard size to a can that has none', async ({ page }) => {
  await setUp(page, { recipes: [{ ...recipe(31, 'Chili', false), ingredients: ['2 cans diced tomatoes', '2 cans (15 oz) black beans'] }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await page.getByRole('button', { name: 'Ounces', exact: true }).click();
  await expect(page.locator('.ingredient-list.checkable li > span:first-child')).toHaveText(['2 cans diced tomatoes (14.5 oz each)', '2 cans (15 oz) black beans']);
});
