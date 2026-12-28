/**
 * Tags are saved lower case, trimmed and once each, as the database keeps them
 * (supabase/schema.sql tidy_tags). Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED } from './fakes.mjs';

test('edit: tags typed in any case are saved lower case, once each', async ({ page }) => {
  const calls = await setUp(page, { recipes: [{ ...SAVED, ingredients: ['4 egg whites'], instructions: ['Whip.'], tags: ['dinner'] }] });
  await page.goto(`${ORIGIN}/edit.html?id=31`);
  const tags = page.getByPlaceholder('dinner, baking, family');
  await expect(tags).toHaveValue('dinner');
  await tags.fill('Dinner,  Meal Prep , , CROCKPOT, dinner');
  await page.getByRole('button', { name: 'Save recipe' }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body.tags).toEqual(['dinner', 'meal prep', 'crockpot']);
});
