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
  await expect(page.locator('.recipe-meta .added-by')).toHaveText('Added by Mom');
  expect(new Set(calls.nameLookups)).toEqual(new Set([MOM]));
});

test('recipe: someone with no name set shows as their email', async ({ page }) => {
  await setUp(page, { recipes: [MOMS], editors: [{ email: MOM, is_admin: true, display_name: null }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-meta .added-by')).toHaveText(`Added by ${MOM}`);
});

test('recipe: signed out, no one is named and nothing is asked', async ({ page }) => {
  const calls = await setUp(page, { recipes: [MOMS], editors: EDITORS, signedOut: true });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Banana Bread');
  await expect(page.locator('.recipe-meta .added-by')).toBeHidden();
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
