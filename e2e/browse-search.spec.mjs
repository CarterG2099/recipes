/**
 * The recipe list's search feedback, empty state and "What can I make?".
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const R = (id, title, ingredients, instructions = [], extra = {}) => ({
  ...SAVED, id, title, created_by: EMAIL, ingredients, instructions, ingredient_items: ingredients.map(storedItem), ...extra,
});
const BARS = R(1, 'Lemon Bars', ['1 cup flour', '2 eggs', '2 lemons'], ['Bake the crust.']);
const GARLIC = R(2, 'Garlic Chicken', ['2 lb chicken breast', '2 tbsp lemon juice', '4 cloves garlic'], ['Sear the chicken.']);
const SOUP = R(3, 'Chicken Soup', ['1 lb chicken thighs', '2 carrots', '1 onion', '8 oz egg noodles'], ['Simmer, then finish with a squeeze of lemon.']);
const THEIRS = { ...R(4, 'Lemon Muffins', ['2 cups flour', '1 lemon'], []), created_by: 'mom@example.com' };
const ALL = [BARS, GARLIC, SOUP, THEIRS];
const titles = (page) => page.locator('.recipe-row .row-title > span:nth-child(2)');
const row = (page, title) => page.locator('.recipe-row', { hasText: title });

test('search: each result says where it matched, title matches first, with a count', async ({ page }) => {
  await setUp(page, { recipes: ALL });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('.result-count')).toBeHidden();
  await page.getByLabel('Search recipes').fill('lemon');
  await expect(titles(page)).toHaveText(['Lemon Bars', 'Garlic Chicken', 'Chicken Soup']);
  await expect(row(page, 'Lemon Bars').locator('.row-hint')).toHaveText('Title match');
  await expect(row(page, 'Garlic Chicken').locator('.row-hint')).toHaveText('In ingredients: 2 tbsp lemon juice');
  await expect(row(page, 'Chicken Soup').locator('.row-hint')).toHaveText('In the steps: …finish with a squeeze of lemon.');
  await expect(page.locator('.result-count')).toBeVisible();
  await expect(page.locator('.result-count')).toHaveText('3 recipes · best matches first');
  await page.getByLabel('Search recipes').fill('');
  await expect(row(page, 'Lemon Bars').locator('.row-hint')).toBeHidden();
});

test('search: nothing found says what was searched, and clears or looks in Others', async ({ page }) => {
  await setUp(page, { recipes: ALL });
  await page.goto(`${ORIGIN}/`);
  await page.getByLabel('Search recipes').fill('muffin');
  await expect(page.locator('.no-match-title')).toHaveText('Nothing matches “muffin”');
  await expect(page.locator('.no-match-note')).toHaveText('Searched titles, ingredients and steps.');
  await page.getByRole('button', { name: 'Look in Others too' }).click();
  await expect(titles(page)).toHaveText(['Lemon Muffins']);
  await page.getByRole('button', { name: 'Mine', exact: true }).click();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await expect(titles(page)).toHaveCount(3);
  await expect(page.getByLabel('Search recipes')).toHaveValue('');
});

test('filters: an empty list from filters offers to clear them, and sort lives in Filters', async ({ page }) => {
  await setUp(page, { recipes: ALL });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('.browse-sort')).toHaveCount(0);
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.getByRole('group', { name: 'Sort by' }).getByRole('button', { name: 'A–Z' }).click();
  await expect(titles(page)).toHaveText(['Chicken Soup', 'Garlic Chicken', 'Lemon Bars']);
  await page.getByRole('group', { name: 'Plants' }).getByRole('button', { name: '10+' }).click();
  await expect(page.locator('.no-match-title')).toHaveText('No recipes fit');
  await page.getByRole('button', { name: 'Clear tags and filters' }).click();
  await expect(titles(page)).toHaveCount(3);
  // Clearing the panel's filters puts the sort back too.
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(titles(page)).toHaveText(['Lemon Bars', 'Garlic Chicken', 'Chicken Soup']);
});

test('panels: only one of Filters, Tags and What can I make? is open at a time', async ({ page }) => {
  await setUp(page, { recipes: [{ ...BARS, tags: ['Dessert'] }, GARLIC] });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: /Filters/ }).click();
  await expect(page.locator('#browse-filters')).toBeVisible();
  await page.getByRole('button', { name: /Tags/ }).click();
  await expect(page.locator('#tag-drawer')).toBeVisible();
  await expect(page.locator('#browse-filters')).toBeHidden();
  await page.getByRole('button', { name: 'What can I make?' }).click();
  await expect(page.locator('#have-panel')).toBeVisible();
  await expect(page.locator('#tag-drawer')).toBeHidden();
  await page.getByRole('button', { name: 'What can I make?' }).click();
  await expect(page.locator('#have-panel')).toBeHidden();
});

test('what can I make: picks rank recipes by what is missing', async ({ page }) => {
  await setUp(page, { recipes: ALL });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'What can I make?' }).click();
  const panel = page.locator('#have-panel');
  await expect(panel.getByRole('button', { name: 'chicken breast' })).toBeVisible();
  await expect(page.locator('.recent')).toBeHidden();
  await panel.getByRole('button', { name: 'garlic', exact: true }).click();
  await panel.getByLabel('Something else you have').fill('Chicken');
  await panel.getByRole('button', { name: 'Add' }).click();
  const results = panel.locator('.have-result');
  await expect(results.locator('.have-name')).toHaveText(['Garlic Chicken', 'Chicken Soup']);
  await expect(results.first().locator('.have-badge')).toHaveText('1 missing');
  await expect(results.first().locator('.have-missing')).toHaveText('Also need: lemon juice');
  await expect(results.nth(1).locator('.have-badge')).toHaveText('3 missing');
  await panel.getByRole('button', { name: 'lemon juice' }).click();
  await expect(results.first().locator('.have-badge')).toHaveText('Ready');
  await expect(results.first()).toHaveAttribute('href', '/recipe.html?id=2');
});

test('what can I make: not offered to visitors', async ({ page }) => {
  await setUp(page, { recipes: ALL, signedOut: true });
  await page.goto(`${ORIGIN}/`);
  await expect(titles(page)).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'What can I make?' })).toBeHidden();
});
