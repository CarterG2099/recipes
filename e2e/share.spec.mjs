/**
 * Sharing a recipe: Share opens a sheet with a preview, Copy link, Send… (the
 * phone's own share menu, where there is one) and Print card, which prints
 * just the recipe. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const LINES = ['1 (16 ounce) can refried beans', '1 cup chunky salsa', 'Toppings:', '1 cup shredded cheddar'];
const DIP = { ...SAVED, id: 59, title: 'Bean Dip', created_by: EMAIL, servings: '6', servings_count: 6, prep_time_minutes: 10, cook_time_minutes: 120,
  ingredients: LINES, ingredient_items: LINES.map((l) => (l.endsWith(':') ? null : storedItem(l))), instructions: ['Stir.', 'Bake.'] };
const sheet = (page) => page.getByRole('dialog', { name: 'Share this recipe' });

test('share: the sheet previews the recipe and copies the link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await page.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__copied.push(t); } } }); });
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page).locator('.share-name')).toHaveText('Bean Dip');
  await expect(sheet(page).locator('.share-meta')).toHaveText('Serves 6 · 2 hr 10 min');
  await expect(sheet(page).locator('.share-foods')).toHaveText('refried bean · chunky salsa · cheddar');
  await sheet(page).getByRole('button', { name: 'Copy link' }).click();
  await expect(sheet(page).getByRole('button', { name: 'Copied ✓' })).toBeVisible();
  expect(await page.evaluate(() => window.__copied)).toEqual([`${ORIGIN}/recipe.html?id=59`]);
  await sheet(page).getByRole('button', { name: 'Done' }).click();
  await expect(sheet(page)).toBeHidden();
});

test('share: Send… uses the phone\'s share menu with the title and link, only where there is one', async ({ page }) => {
  await page.addInitScript(() => { window.__shared = []; navigator.share = async (d) => { window.__shared.push(d); }; });
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Share' }).click();
  await sheet(page).getByRole('button', { name: 'Send…' }).click();
  expect(await page.evaluate(() => window.__shared)).toEqual([{ title: 'Bean Dip', url: `${ORIGIN}/recipe.html?id=59` }]);
});

test('share: no Send… without a share menu', async ({ page }) => {
  await page.addInitScript(() => { delete Navigator.prototype.share; delete navigator.share; });
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(sheet(page).getByRole('button', { name: 'Copy link' })).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: 'Send…' })).toBeHidden();
});

test('share: Print card closes the sheet and prints just the recipe', async ({ page }) => {
  await page.addInitScript(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  await setUp(page, { recipes: [DIP], prices: [{ id: 1, name: 'Refried Beans', size: '16 oz', price: 0.98, seen_on: '2026-12-01', ingredient_key: null }] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await expect(page.locator('.ing-price').first()).toBeVisible();
  await page.getByRole('button', { name: 'Share' }).click();
  await sheet(page).getByRole('button', { name: 'Print card' }).click();
  await expect(sheet(page)).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  await page.emulateMedia({ media: 'print' });
  for (const sel of ['.app-header', '.cook-actions', '.fold-cards', '.ing-price', '.bottom-nav', '.recipe-icons', '.scale-btn']) {
    await expect(page.locator(sel).first(), sel).toBeHidden();
  }
  await expect(page.locator('.recipe-detail h1')).toBeVisible();
  await expect(page.locator('.ingredient-list.checkable li').first()).toBeVisible();
  await expect(page.locator('.scale-value')).toBeVisible();
});

test('share: a long ingredient list is cut to eight, with how many more', async ({ page }) => {
  const lines = ['1 apple', '1 pear', '1 kiwi', '1 plum', '1 mango', '1 lime', '1 lemon', '1 orange', '1 peach', '1 fig'];
  await setUp(page, { recipes: [{ ...DIP, ingredients: lines, ingredient_items: lines.map(storedItem) }] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Share' }).click();
  await expect(sheet(page).locator('.share-foods')).toHaveText('apple · pear · kiwi · plum · mango · lime · lemon · orange · and 2 more');
});
