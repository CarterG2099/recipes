/**
 * The bottom menu: on every page for editors, hidden for visitors, marks the
 * page you're on, and never covers the page, the timers or the save bar.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const RECIPE = {
  ...SAVED, id: 40, title: 'Slow Cooker Bean Dip', created_by: EMAIL,
  ingredients: ['1 can refried beans', '1 cup salsa'],
  instructions: ['Stir together.', 'Cook on high for 2 hours.'],
};
const menu = (page) => page.getByRole('navigation', { name: 'Main' });
const LABELS = ['Recipes', 'Add', 'List', 'Cookbooks', 'Prices'];

const PAGES = [
  ['/', 'Recipes'],
  ['/recipe.html?id=40', 'Recipes'],
  ['/edit.html', 'Add'],
  ['/bulk.html', 'Add'],
  ['/list.html', 'List'],
  ['/cookbooks.html', 'Cookbooks'],
  ['/prices.html', 'Prices'],
];

for (const [url, current] of PAGES) {
  test(`bottom menu: ${url} shows the menu with ${current} marked`, async ({ page }) => {
    await setUp(page, { recipes: [RECIPE] });
    await page.goto(`${ORIGIN}${url}`);
    const nav = menu(page);
    await expect(nav).toBeVisible();
    await expect(nav.getByRole('link')).toHaveText(LABELS);
    await expect(nav.locator('[aria-current="page"]')).toHaveText(current);
    await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  });
}

test('bottom menu: editing a recipe marks no menu item, since it is not Add', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/edit.html?id=40`);
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).locator('[aria-current="page"]')).toHaveCount(0);
});

test('bottom menu: visitors who are not signed in see no menu', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE], signedOut: true });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('.recipe-row')).toHaveCount(1);
  await expect(page.locator('.bottom-nav')).toBeHidden();
});

test('bottom menu: each link goes to its page', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/`);
  await menu(page).getByRole('link', { name: 'List' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/list.html`);
  await menu(page).getByRole('link', { name: 'Prices' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/prices.html`);
  await menu(page).getByRole('link', { name: 'Cookbooks' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html`);
  await menu(page).getByRole('link', { name: 'Add' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/bulk.html`);
  await menu(page).getByRole('link', { name: 'Recipes' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test('bottom menu: the header no longer repeats Add, Cookbooks and Prices', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/`);
  await expect(menu(page)).toBeVisible();
  const header = page.locator('.app-header');
  await expect(header.getByRole('link', { name: /Add recipe|Cookbooks|Prices/ })).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'Sign out' })).toBeVisible();
});

test('bottom menu: the last thing on a page can be scrolled clear of the menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  await expect(menu(page)).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const navTop = (await menu(page).boundingBox()).y;
  const lastBottom = await page.evaluate(() => {
    const main = document.querySelector('main');
    const kids = [...main.querySelectorAll('*')].filter((el) => el.offsetParent && el.getBoundingClientRect().height);
    return Math.max(...kids.map((el) => el.getBoundingClientRect().bottom));
  });
  expect(lastBottom).toBeLessThanOrEqual(navTop + 1);
});

test('bottom menu: a running timer sits above the menu, not under it', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/recipe.html?id=40`);
  await page.locator('.timer-chip:visible').first().click();
  const bar = page.locator('.timer-bar');
  await expect(bar).toBeVisible();
  const barBox = await bar.boundingBox();
  const navBox = await menu(page).boundingBox();
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(navBox.y + 1);
});

test('bottom menu: the edit page save bar stays above the menu', async ({ page }) => {
  await setUp(page, { recipes: [RECIPE] });
  await page.goto(`${ORIGIN}/edit.html?id=40`);
  const save = page.locator('.save-bar');
  await expect(save).toBeVisible();
  const saveBox = await save.boundingBox();
  const navBox = await menu(page).boundingBox();
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(navBox.y + 1);
});
