/**
 * The Add page: links, photos, screenshots and typing in one place; a link a
 * site won't let us read can be sent as a screenshot instead; and recipes
 * saved earlier wait there to be reviewed. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { setUp, ORIGIN, LINK, SAVED, EMAIL, SAMPLE_IMAGE, DRAFT } from './fakes.mjs';

const IMG = { name: 'shot.jpeg', mimeType: 'image/jpeg', buffer: readFileSync(SAMPLE_IMAGE) };
const rows = (page) => page.locator('.bulk-item');

test('add: the menu opens one page with a link box, photos, screenshots, and typing one in', async ({ page }) => {
  await setUp(page);
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/bulk.html`);
  await expect(page.getByRole('heading', { name: 'Add recipes' })).toBeVisible();
  const box = page.locator('.add-box');
  await expect(box.getByLabel('Recipe links')).toBeVisible();
  await expect(box.getByRole('button', { name: 'Add links' })).toBeDisabled();
  await expect(box.getByRole('button', { name: /Take photos/ })).toBeVisible();
  await expect(box.getByText(/Screenshots & PDFs/)).toBeVisible();
  await box.getByRole('link', { name: 'Type one in instead' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/edit.html`);
});

test('add: a link the site blocks can be sent as a screenshot, and keeps the link as its source', async ({ page }) => {
  // A screenshot has no link of its own, so the source can only come from the link that was blocked.
  const calls = await setUp(page, { urlError: 'Could not fetch that URL', draft: { ...DRAFT, source_url: null } });
  await page.goto(`${ORIGIN}/bulk.html`);
  await page.getByLabel('Recipe links').fill(LINK);
  await page.getByRole('button', { name: 'Add links' }).click();
  await page.getByRole('button', { name: 'Add 1 recipe' }).click();
  const row = rows(page).first();
  await expect(row.locator('.bulk-status.failed')).toBeVisible();
  const send = row.locator('label', { hasText: 'Send a screenshot' });
  await expect(send).toBeVisible();
  await send.locator('input[type=file]').setInputFiles(IMG);
  await expect(row.locator('.bulk-photo img')).toHaveCount(1);
  await expect(send).toBeHidden();
  await page.getByRole('button', { name: 'Add 1 recipe' }).click();
  await expect(row.locator('.bulk-status.saved:visible')).toBeVisible();
  expect(calls.photoReads).toHaveLength(1);
  expect(calls.inserts).toHaveLength(1);
  expect(calls.inserts[0].source_url).toBe(LINK);
});

test('add: your recipes still needing review wait at the bottom, newest first, with Review', async ({ page }) => {
  const R = (id, title, extra = {}) => ({ ...SAVED, id, title, created_by: EMAIL, needs_review: true, ...extra });
  const recipes = [
    R(1, 'Healthy Granola', { source_url: 'https://www.cookieandkate.com/granola/', ingredients: ['a', 'b', 'c'], instructions: ['x', 'y'] }),
    R(2, 'Grandma Card', { source_url: null, ingredients: ['a'], instructions: ['x'] }),
    R(3, 'Checked Already', { needs_review: false }),
    R(4, 'Mom Pie', { created_by: 'mom@example.com' }),
  ];
  await setUp(page, { recipes });
  await page.goto(`${ORIGIN}/bulk.html`);
  const waiting = page.locator('.add-waiting');
  await expect(waiting.getByRole('heading', { name: 'Waiting for you' })).toBeVisible();
  await expect(waiting.locator('.add-waiting-name')).toHaveText(['Healthy Granola', 'Grandma Card']);
  await expect(waiting.locator('.add-waiting-note')).toHaveText(['From cookieandkate.com · 3 ingredients, 2 steps', '1 ingredient, 1 step']);
  await expect(waiting.getByRole('link', { name: 'Review Healthy Granola' })).toHaveAttribute('href', '/recipe.html?id=1');
  await expect(waiting.getByRole('link', { name: 'See all that need review' })).toBeHidden();
});

test('add: more than five waiting shows five and a link to the rest; none waiting shows nothing', async ({ page }) => {
  const recipes = [1, 2, 3, 4, 5, 6].map((id) => ({ ...SAVED, id, title: `Recipe ${id}`, created_by: EMAIL, needs_review: true }));
  await setUp(page, { recipes });
  await page.goto(`${ORIGIN}/bulk.html`);
  await expect(page.locator('.add-waiting-row')).toHaveCount(5);
  await expect(page.getByRole('link', { name: 'See all that need review' })).toHaveAttribute('href', '/?review=1');
});

test('add: nothing waiting, no Waiting for you', async ({ page }) => {
  await setUp(page);
  await page.goto(`${ORIGIN}/bulk.html`);
  await expect(page.getByRole('heading', { name: 'Add recipes' })).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('.add-waiting')).toBeHidden();
});
