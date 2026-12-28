/**
 * Kitchen notes (/notes.html): general cooking tips anyone can read, reached
 * from a header button on every page; editors add, change, reorder and remove
 * sections in place. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN } from './fakes.mjs';

const NOTES = [
  { id: 1, position: 0, title: 'Protein in baking', tips: ['Whey: dries and toughens when baked.', 'Keep it out of muffins.'] },
  { id: 2, position: 1, title: 'Lean meat', tips: ['"90/10" is by weight: about half the calories are fat.'] },
];

const card = (page, title) => page.locator('.note-card').filter({ has: page.getByRole('heading', { name: title }) });

test('notes: every page has the header button, and the page reads the tips with their lead-ins bold', async ({ page }) => {
  await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await page.getByRole('link', { name: 'Kitchen notes' }).click();
  await expect(page).toHaveURL(/\/notes\.html$/);
  await expect(page.getByRole('link', { name: 'Kitchen notes' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.note-card h2')).toHaveText(['Protein in baking', 'Lean meat']);
  const tips = card(page, 'Protein in baking').locator('.note-tips li');
  await expect(tips).toHaveText([/Whey:\s*dries and toughens when baked\./, /Keep it out of muffins\./]);
  await expect(tips.nth(0).locator('strong')).toHaveText('Whey:');
  await expect(tips.nth(1).locator('strong')).toBeHidden();
  // The lead-in stops at the first colon; later colons stay in the tip.
  await expect(card(page, 'Lean meat').locator('li strong')).toHaveText('"90/10" is by weight:');
});

test('notes: signed out, the tips show and nothing can be changed', async ({ page }) => {
  await setUp(page, { notes: NOTES, signedOut: true });
  await page.goto(`${ORIGIN}/notes.html`);
  await expect(page.locator('.note-card h2')).toHaveText(['Protein in baking', 'Lean meat']);
  await expect(page.getByRole('button', { name: /Add a section/ })).toBeHidden();
  await expect(page.getByRole('button', { name: /^Edit / })).toHaveCount(0);
  await expect(page.locator('.note-tools').first()).toBeHidden();
});

test('notes: an editor adds a section, one tip a line, at the end', async ({ page }) => {
  const calls = await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/notes.html`);
  await page.getByRole('button', { name: '+ Add a section' }).click();
  await page.getByLabel('Section title').fill('  Eggs  ');
  await page.getByLabel('Tips, one a line').fill('- Room temperature: whips higher.\n\n• Older eggs peel easier.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.noteWrites.length).toBe(1);
  expect(calls.noteWrites[0].insert).toEqual({
    title: 'Eggs', tips: ['Room temperature: whips higher.', 'Older eggs peel easier.'], position: 2, created_by: 'editor@example.com',
  });
  await expect(page.locator('.note-card h2')).toHaveText(['Protein in baking', 'Lean meat', 'Eggs']);
});

test('notes: a section needs a title', async ({ page }) => {
  const calls = await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/notes.html`);
  await page.getByRole('button', { name: '+ Add a section' }).click();
  await page.getByLabel('Tips, one a line').fill('A tip');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.notes-error')).toHaveText('Give the section a title.');
  expect(calls.noteWrites).toEqual([]);
});

test('notes: editing a section shows its tips one a line, and saves the change', async ({ page }) => {
  const calls = await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/notes.html`);
  await page.getByRole('button', { name: 'Edit Protein in baking' }).click();
  const box = page.getByLabel('Tips, one a line');
  await expect(box).toHaveValue('Whey: dries and toughens when baked.\nKeep it out of muffins.');
  await box.fill('Whey: dries and toughens when baked.\nCasein: bakes moist.');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => calls.noteWrites.length).toBe(1);
  expect(calls.noteWrites[0]).toEqual({ update: { title: 'Protein in baking', tips: ['Whey: dries and toughens when baked.', 'Casein: bakes moist.'] }, id: 1 });
  await expect(card(page, 'Protein in baking').locator('.note-tips li')).toHaveText([/Whey:/, /Casein:\s*bakes moist\./]);
});

test('notes: moving a section down swaps it with the next, and the ends can\'t move further', async ({ page }) => {
  const calls = await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/notes.html`);
  await expect(page.getByRole('button', { name: 'Move Protein in baking up' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Move Lean meat down' })).toBeDisabled();
  await page.getByRole('button', { name: 'Move Protein in baking down' }).click();
  await expect(page.locator('.note-card h2')).toHaveText(['Lean meat', 'Protein in baking']);
  expect(calls.noteWrites).toEqual([{ update: { position: 0 }, id: 2 }, { update: { position: 1 }, id: 1 }]);
});

test('notes: deleting asks first, and a no keeps it', async ({ page }) => {
  const calls = await setUp(page, { notes: NOTES });
  await page.goto(`${ORIGIN}/notes.html`);
  await page.getByRole('button', { name: 'Edit Lean meat' }).click();
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Delete' }).click();
  expect(calls.noteWrites).toEqual([]);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => calls.noteWrites.length).toBe(1);
  expect(calls.noteWrites[0]).toEqual({ delete: 2 });
  await expect(page.locator('.note-card h2')).toHaveText(['Protein in baking']);
});
