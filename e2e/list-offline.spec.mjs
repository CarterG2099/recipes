/**
 * The shopping list with no signal: the copy kept on the phone opens, and what
 * is checked off, taken off or added waits on the phone until the signal is
 * back, then is sent. Supabase is faked (see fakes.mjs); "no signal" is every
 * Supabase request failing as a dropped connection does.
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const recipe = (id, title, lines) => ({
  ...SAVED, id, title, created_by: EMAIL, ingredients: lines, ingredient_items: lines.map(storedItem), servings: '4',
});
const DIP = recipe(40, 'Bean Dip', ['1 (16 ounce) can refried beans', '1 cup shredded Monterey Jack cheese', '2 limes']);
const ON = { recipes: [{ id: 1, recipe_id: 40, times: 1 }] };
const line = (page, text) => page.locator('.list-line', { hasText: text });
const SUPABASE = 'https://hyxttezhchkihuubyprb.supabase.co/**';
const drop = (route) => route.abort('internetdisconnected');
const noSignal = (page) => page.route(SUPABASE, drop);
const signalBack = async (page) => {
  await page.unroute(SUPABASE, drop);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
};

test('offline: the list last loaded opens, says so, and keeps its prices and counts', async ({ page }) => {
  await setUp(page, {
    recipes: [DIP], list: ON,
    prices: [{ id: 1, name: 'Refried Beans', size: '16 oz', price: 0.98, store: 'Walmart', seen_on: '2026-12-10', ingredient_key: null }],
  });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'refried bean')).toContainText('$0.98');
  await noSignal(page);
  await page.reload();
  await expect(line(page, 'refried bean')).toContainText('$0.98');
  await expect(line(page, 'monterey jack')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'No signal' })).toBeVisible();
  await expect(page.locator('.form-error')).toBeHidden();
  await expect(page).toHaveURL(`${ORIGIN}/list.html`);
});

test('offline: checking off, taking off and adding wait on the phone, then are sent when the signal is back', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-loading')).toBeHidden();
  await noSignal(page);
  await line(page, 'refried bean').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'More for limes' }).click();
  await page.getByRole('dialog', { name: 'limes' }).getByRole('button', { name: 'Take off this list' }).click();
  await page.getByLabel('Add something else to the list').fill('Foil');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'No signal' })).toBeVisible();
  await expect(page.getByText("Couldn't save that")).toHaveCount(0);
  expect(calls.listWrites).toEqual([]);

  // Closed and opened again with no signal: still as left.
  await page.reload();
  await expect(line(page, 'refried bean').getByRole('checkbox')).toBeChecked();
  await expect(line(page, 'lime')).toHaveCount(0);
  await expect(line(page, 'Foil')).toBeVisible();

  await signalBack(page);
  await expect(page.getByRole('status').filter({ hasText: 'No signal' })).toBeHidden();
  expect(calls.listWrites).toEqual([
    { table: 'items', upsert: { item: expect.stringMatching(/^refried bean\|/), checked: true } },
    { table: 'items', upsert: { item: expect.stringMatching(/^off:lime\|/), name: 'limes', checked: false } },
    { table: 'items', upsert: { item: 'extra:foil', name: 'Foil', checked: false } },
  ]);
  // Sent once: another load sends nothing again.
  await page.reload();
  await expect(line(page, 'refried bean').getByRole('checkbox')).toBeChecked();
  expect(calls.listWrites).toHaveLength(3);
});

test('offline: a newer change to a line replaces the one waiting, even if the page closes while sending it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-loading')).toBeHidden();
  await noSignal(page);
  await line(page, 'refried bean').getByRole('checkbox').check();
  await expect(page.getByRole('status').filter({ hasText: 'No signal' })).toBeVisible();
  await page.unroute(SUPABASE, drop);
  // Signal again. While unchecking it is still on its way, what waits on the
  // phone (sent if the page closes now) is already the uncheck, not the check.
  let sending;
  const hold = (route) => (!sending && route.request().method() === 'POST' ? (sending = route) : route.fallback());
  await page.route(SUPABASE, hold);
  await line(page, 'refried bean').getByRole('checkbox').uncheck();
  await expect.poll(() => Boolean(sending)).toBe(true);
  const waiting = await page.evaluate(() => JSON.parse(localStorage.getItem('recipes:list:pending')));
  expect(Object.values(waiting).map((w) => w.upsert.checked)).toEqual([false]);
  await sending.fallback();
  await page.unroute(SUPABASE, hold);
  // Once the server has it, nothing waits.
  await expect.poll(() => page.evaluate(() => localStorage.getItem('recipes:list:pending'))).toBe('{}');
  await page.reload();
  await expect(line(page, 'refried bean').getByRole('checkbox')).not.toBeChecked();
  expect(calls.listWrites.map((w) => w.upsert.checked)).toEqual([false]);
});

test('offline: with no copy kept, it goes home as before', async ({ page }) => {
  await setUp(page, { recipes: [DIP], list: ON });
  await noSignal(page);
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test('offline: the copy kept is the latest the list loaded, not just the first', async ({ page }) => {
  await setUp(page, { recipes: [DIP], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-loading')).toBeHidden();
  await expect(line(page, 'lime')).toBeVisible();
  // Someone else in the household empties the list; coming back to the app loads it again.
  const emptied = (route) => (route.request().method() === 'GET' ? route.fulfill({ json: [], headers: { 'access-control-allow-origin': '*' } }) : route.fallback());
  await page.route('https://hyxttezhchkihuubyprb.supabase.co/rest/v1/shopping_list_recipes**', emptied);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(line(page, 'lime')).toHaveCount(0);
  await noSignal(page);
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'No signal' })).toBeVisible();
  await expect(line(page, 'lime')).toHaveCount(0);
});
