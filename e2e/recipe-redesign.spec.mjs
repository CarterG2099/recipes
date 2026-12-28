/**
 * The recipe page's layout from the mock-up: Start cooking beside Add to list,
 * the cost and nutrition cards, each price's source and age, the batch beside
 * Ingredients, and "What went in?" after cook mode for Plates members.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const LINES = ['1 (16 ounce) can refried beans', '1 cup chunky salsa', '1 cup shredded Monterey Jack cheese', '2 tsp cumin seed'];
const DIP = {
  ...SAVED, id: 59, title: 'The Best Bean Dip', created_by: EMAIL, ingredients: LINES, ingredient_items: LINES.map(storedItem),
  instructions: ['Stir it together.', 'Bake until bubbly.'], servings: '6', servings_count: 6,
  calories: 98, protein_g: 5.7, carbs_g: 5.3, fat_g: 6,
};
const ago = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const PRICES = [
  { id: 1, name: 'Great Value Refried Beans', size: '16 oz', price: 0.98, seen_on: ago(40), checked_on: ago(2), ingredient_key: null, source: 'serpapi', store: 'Walmart' },
  { id: 2, name: 'Chunky salsa', size: '16 oz', price: 2.5, seen_on: ago(3), ingredient_key: null, store: 'Estimate' },
  { id: 3, name: 'Shredded Monterey Jack Cheese', size: '8 oz', price: 2.24, seen_on: ago(1), ingredient_key: null, store: 'WinCo Foods', source: null },
];
const rows = (page) => page.locator('.ingredient-list.checkable li');

test('recipe: Start cooking is the big button, with Add to list beside it', async ({ page }) => {
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  const cook = page.getByRole('button', { name: 'Start cooking' });
  const list = page.locator('.list-toggle');
  await expect(list).toBeVisible();
  const [a, b] = [await cook.boundingBox(), await list.boundingBox()];
  expect(Math.abs(a.y - b.y)).toBeLessThan(4);
  expect(a.x).toBeLessThan(b.x);
  expect(a.width).toBeGreaterThan(b.width);
  expect(a.height).toBeGreaterThanOrEqual(50);
  await cook.click();
  await expect(page.locator('.cook-overlay')).toBeVisible();
});

test('recipe: the batch control sits on the Ingredients heading', async ({ page }) => {
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  const batch = page.getByRole('group', { name: 'Batch size' });
  await expect(batch).toContainText('1× batch');
  await expect(batch).toContainText('Serves 6');
  // After the nutrition card has settled, which can move the heading.
  await expect(page.locator('.recipe-nutrition .calc-btn')).toBeEnabled();
  const heading = await page.getByRole('heading', { name: 'Ingredients' }).boundingBox();
  const box = await batch.boundingBox();
  expect(box.y).toBeLessThan(heading.y + heading.height);
  expect(box.y + box.height).toBeGreaterThan(heading.y);
  await batch.getByRole('button', { name: 'More' }).click();
  await expect(batch).toContainText('1 ½× batch');
  await expect(batch).toContainText('Serves 9');
});

test('recipe: each price says where it is from and how old, and the cost card folds out', async ({ page }) => {
  await setUp(page, { recipes: [DIP], prices: PRICES });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await expect(rows(page).nth(0).locator('.price-src')).toBeVisible();
  await expect(rows(page).nth(0).locator('.price-src')).toHaveText('Walmart · 2 days ago');
  await expect(rows(page).nth(0).locator('.price-src')).toHaveClass(/store/);
  await expect(rows(page).nth(1).locator('.price-src')).toHaveText('Estimate');
  await expect(rows(page).nth(2).locator('.price-src')).toHaveText('WinCo Foods · yesterday');
  await expect(rows(page).nth(2).locator('.price-src')).toHaveClass(/mine/);
  await expect(rows(page).nth(3).locator('.price-src')).toBeHidden();

  const head = page.getByRole('button', { name: /a batch/ });
  await expect(head).toContainText('1 not priced yet');
  await expect(page.locator('#cost-more')).toBeHidden();
  await head.click();
  await expect(page.locator('#cost-more')).toContainText("Each price shows where it's from");
  await expect(head).toHaveAttribute('aria-expanded', 'true');
});

test('recipe: with no prices the cost card says where to add them; signed out there is none', async ({ page }) => {
  await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await expect(page.locator('.cost-card')).toContainText('No prices for these yet');
  await expect(page.getByRole('button', { name: /a batch/ })).toHaveCount(0);
});

test('cook mode: the last step finishes; a Plates member then says what went in and sends it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP], plates: { member: true, runs: [] } });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await expect(page.getByRole('button', { name: /Finish/ })).toBeHidden();
  await page.getByRole('button', { name: 'Next →' }).click();
  await expect(page.getByRole('button', { name: 'Next →' })).toBeHidden();
  await page.getByRole('button', { name: 'Finish · What went in?' }).click();

  const sheet = page.getByRole('dialog', { name: 'What went in?' });
  await expect(sheet).toBeVisible();
  await expect(page.locator('.cook-overlay')).toBeHidden();
  await expect(sheet.locator('.went-line')).toHaveCount(4);
  await sheet.getByRole('group', { name: '1 cup chunky salsa' }).getByRole('button', { name: 'Skipped' }).click();
  const jack = sheet.getByRole('group', { name: /Monterey Jack/ });
  await jack.getByRole('button', { name: 'Different' }).click();
  await expect(jack.getByRole('button', { name: 'Different' })).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByLabel(/How much 1 cup shredded Monterey Jack cheese you used/).fill('0.5');
  await sheet.getByLabel('Something not in the recipe').fill('green chiles');
  await sheet.getByLabel('Amount').fill('4');
  await sheet.getByLabel('Unit of what you added').selectOption('oz');
  await sheet.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(sheet).toContainText('Added: 4 oz green chiles');
  await sheet.getByRole('button', { name: 'Send to Plates' }).click();

  await expect(sheet).toContainText('Sent to Plates');
  await expect(sheet).toContainText('The Best Bean Dip, 1× batch, 2 changes from the recipe.');
  await expect(sheet.getByRole('link', { name: 'Open Plates' })).toHaveAttribute('href', 'https://plates.cartergividen.com/');
  expect(calls.cookWrites).toHaveLength(1);
  const row = calls.cookWrites[0];
  expect(row.recipe_id).toBe(59);
  expect(row.times).toBe(1);
  expect(row.lines.map((l) => [l.i, l.status, l.qty, l.unit])).toEqual([
    [0, 'as written', null, null], [1, 'skipped', null, null], [2, 'changed', 0.5, 'cup'], [3, 'as written', null, null],
  ]);
  expect(row.extras.map((x) => [x.name, x.qty, x.unit])).toEqual([['green chiles', 4, 'oz']]);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
  await expect(rows(page).nth(1).locator('.plates-tag')).toHaveText('skipped');
});

test('cook mode: not a Plates member, Finish just closes it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [DIP] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  await page.getByRole('button', { name: 'Next →' }).click();
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await expect(page.locator('.cook-overlay')).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'What went in?' })).toBeHidden();
  expect(calls.cookWrites).toHaveLength(0);
});

test('cook mode: swiping the step left goes to the next step, right goes back, and scrolling does neither', async ({ page }) => {
  await setUp(page, { recipes: [{ ...DIP, instructions: ['Stir it together.', 'Spread it in a dish.', 'Bake until bubbly.'] }] });
  await page.goto(`${ORIGIN}/recipe.html?id=59`);
  await page.getByRole('button', { name: 'Start cooking' }).click();
  const step = page.locator('.cook-step');
  const top = page.locator('.cook-top');
  const swipe = (dx, dy) => step.evaluate((el, [dx, dy]) => {
    const at = (x, y) => [new Touch({ identifier: 1, target: el, clientX: x, clientY: y })];
    el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: at(200, 300), changedTouches: at(200, 300) }));
    el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: at(200 + dx, 300 + dy) }));
  }, [dx, dy]);

  await expect(top).toContainText('Step 1 of 3');
  await swipe(-120, 5);
  await expect(top).toContainText('Step 2 of 3');
  await expect(step).toContainText('Spread it in a dish.');
  await swipe(-70, -200);                   // scrolling a long step, a little sideways
  await expect(top).toContainText('Step 2 of 3');
  await swipe(-120, 0);
  await expect(top).toContainText('Step 3 of 3');
  await swipe(-120, 0);                     // the last step stays put; Finish is a tap
  await expect(top).toContainText('Step 3 of 3');
  await expect(page.locator('.cook-overlay')).toBeVisible();
  await swipe(120, 0);
  await expect(top).toContainText('Step 2 of 3');
  await swipe(150, -20);
  await swipe(150, 0);                      // the first step stays put
  await expect(top).toContainText('Step 1 of 3');
});
