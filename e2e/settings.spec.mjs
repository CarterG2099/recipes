/**
 * Settings: the gear in the header opens a sheet with how amounts show (kept
 * on this device and used by every recipe), the people who can edit (admins),
 * and Sign out. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const RECIPE = { ...SAVED, id: 40, title: 'Milk Bread', created_by: EMAIL, ingredients: ['2 cups milk', '1 lb flour'] };
const EDITORS = [
  { email: EMAIL, is_admin: true, display_name: 'Carter' },
  { email: 'mom@example.com', is_admin: false, display_name: null },
];
const sheet = (page) => page.getByRole('dialog', { name: 'Settings' });
const gear = (page) => page.locator('.app-header').getByRole('button', { name: 'Settings' });
const lines = (page) => page.locator('.ingredient-list.checkable li');

test('settings: the gear opens the sheet on every page; Done and the backdrop close it', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE], editors: EDITORS });
  for (const path of ['/', '/recipe.html?id=40', '/list.html', '/prices.html', '/bulk.html', '/cookbooks.html', '/edit.html', '/admin.html']) {
    await page.goto(`${ORIGIN}${path}`);
    await gear(page).click();
    await expect(sheet(page), path).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Done' }).click();
    await expect(sheet(page), path).toBeHidden();
    await gear(page).click();
    await page.locator('.settings:not(.list-menu) > .settings-catch').click({ position: { x: 20, y: 20 } });
    await expect(sheet(page), path).toBeHidden();
  }
  await expect(page.locator('.app-header').getByRole('link', { name: 'Admin' })).toHaveCount(0);
});

test('settings: units chosen there are how every recipe opens, and stay after a reload', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  await expect(lines(page).first()).toContainText('2 cups milk');
  await gear(page).click();
  const metric = sheet(page).getByRole('button', { name: 'Metric' });
  await metric.click();
  await expect(metric).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet(page)).toContainText('Grams and millilitres.');
  await expect(lines(page).first()).toContainText(/ml milk/);
  await page.reload();
  await expect(lines(page).first()).toContainText(/ml milk/);
  // The page's own switch changes the setting too.
  await page.getByRole('button', { name: 'US', exact: true }).click();
  await gear(page).click();
  await expect(sheet(page).getByRole('button', { name: 'US' })).toHaveAttribute('aria-pressed', 'true');
});

test('settings: admins see the people who can edit, with a link to change them', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE], editors: EDITORS, admin: true });
  await page.goto(`${ORIGIN}/`);
  await gear(page).click();
  const people = sheet(page).locator('.settings-people li');
  await expect(people).toHaveCount(2);
  await expect(people.nth(0)).toContainText('Carter');
  await expect(people.nth(0)).toContainText('Admin');
  await expect(people.nth(1)).toContainText('mom@example.com');
  await expect(people.nth(1)).toContainText('Can edit');
  await expect(sheet(page).getByRole('link', { name: 'Add or change people' })).toHaveAttribute('href', '/admin.html');
});

test('settings: an editor who isn\'t an admin sees no people; visitors have no gear', async ({ page, browser }) => {
  await setUp(page, { recipes: [RECIPE], editors: EDITORS, admin: false });
  await page.goto(`${ORIGIN}/`);
  await gear(page).click();
  await expect(sheet(page).getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expect(sheet(page).getByText('People', { exact: true })).toBeHidden();
  await expect(sheet(page).locator('.settings-people li')).toHaveCount(0);

  // Its own browser, so the editor's sign-in isn't shared.
  const visitor = await (await browser.newContext()).newPage();
  await setUp(visitor, { recipes: [RECIPE], signedOut: true });
  await visitor.goto(`${ORIGIN}/`);
  await expect(visitor.locator('.recipe-row')).toHaveCount(1);
  await expect(gear(visitor)).toBeHidden();
});
