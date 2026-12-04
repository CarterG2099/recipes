/**
 * "Added by" on the recipe page, and the names the Admin page sets for it.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const MOM = 'mom@test.invalid';
const EDITORS = [
  { email: EMAIL, is_admin: true, display_name: 'Carter' },
  { email: MOM, is_admin: true, display_name: 'Mom' },
];
const MOMS = { ...SAVED, id: 31, title: 'Banana Bread', created_by: MOM };

test('recipe: a signed-in editor sees who added it, by name', async ({ page }) => {
  const calls = await setUp(page, { recipes: [MOMS], editors: EDITORS });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.added-by')).toHaveText('Added by Mom');
  // On the same row as "All recipes", at the right edge, drawn as a filled pill.
  const pill = await page.locator('.added-by').boundingBox();
  const back = await page.getByRole('link', { name: '← All recipes' }).boundingBox();
  const title = await page.locator('.recipe-detail h1').boundingBox();
  expect(Math.abs((pill.y + pill.height / 2) - (back.y + back.height / 2))).toBeLessThan(4);
  expect(pill.x).toBeGreaterThan(back.x + back.width);
  expect(pill.x + pill.width).toBeGreaterThan(title.x + title.width - 2);
  const look = await page.locator('.added-by').evaluate((el) => {
    const s = getComputedStyle(el);
    return { radius: parseFloat(s.borderTopLeftRadius), bg: s.backgroundColor };
  });
  expect(look.radius).toBeGreaterThanOrEqual(pill.height / 2);
  expect(look.bg).not.toBe('rgba(0, 0, 0, 0)');
  expect(calls.nameLookups).toEqual([MOM]);
});

test('recipe: the serving count sits beside Batch and follows it', async ({ page }) => {
  await setUp(page, { recipes: [{ ...MOMS, servings: '6' }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const scale = page.locator('.scale-control');
  await expect(scale).toContainText('Serves 6');
  await expect(page.locator('.recipe-meta')).not.toContainText('Serves');
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(scale).toContainText('Serves 12');
});

test('each page sets itself up once, not twice', async ({ page }) => {
  const calls = await setUp(page, { recipes: [MOMS, { ...SAVED, id: 50, title: 'Mine' }], editors: EDITORS });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.added-by')).toBeVisible();
  expect(calls.recipeReads).toEqual(['eq.31']);

  calls.recipeReads.length = 0;
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('.recipe-row', { hasText: 'Mine' })).toHaveCount(1);
  expect(calls.recipeReads).toEqual([null]);
});

test('recipe: someone with no name set shows as their email', async ({ page }) => {
  await setUp(page, { recipes: [MOMS], editors: [{ email: MOM, is_admin: true, display_name: null }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.added-by')).toHaveText(`Added by ${MOM}`);
});

test('recipe: signed out, no one is named and nothing is asked', async ({ page }) => {
  const calls = await setUp(page, { recipes: [MOMS], editors: EDITORS, signedOut: true });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Banana Bread');
  await expect(page.locator('.added-by')).toBeHidden();
  expect(calls.nameLookups).toEqual([]);
});

test('admin: each editor has a name box, and changing it saves the name', async ({ page }) => {
  const calls = await setUp(page, { editors: EDITORS });
  await page.goto(`${ORIGIN}/admin.html`);
  const momName = page.getByLabel(`Name for ${MOM}`);
  await expect(momName).toHaveValue('Mom');
  await momName.fill('Grandma');
  await momName.press('Tab');
  await expect.poll(() => calls.editorWrites).toEqual([{ email: `eq.${MOM}`, display_name: 'Grandma' }]);

  await momName.fill('   ');
  await momName.press('Tab');
  await expect.poll(() => calls.editorWrites.at(-1)).toEqual({ email: `eq.${MOM}`, display_name: null });
});
