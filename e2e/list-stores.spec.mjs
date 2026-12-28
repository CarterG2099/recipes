/**
 * The shopping list split by store: stores you name, a store each food
 * remembers, adding straight to a store, taking a line off just this list,
 * and foods you usually have. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';
import { storedItem } from '../docs/js/ingredients.js';

const recipe = (id, title, lines) => ({
  ...SAVED, id, title, created_by: EMAIL, ingredients: lines, ingredient_items: lines.map(storedItem), servings: '4',
});
const BARS = recipe(42, 'Key Bars', ['3 limes', '2 eggs', '1 tsp vanilla extract', '1/2 cup brown sugar']);
const ON = { recipes: [{ id: 1, recipe_id: 42, times: 1 }] };
const line = (page, text) => page.locator('.list-line', { hasText: text });
const store = (page, name) => page.getByRole('region', { name, exact: true });
const menu = (page, name) => page.getByRole('dialog', { name });

test('stores: without any, the list looks as before; the first store splits it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'lime')).toBeVisible();
  await expect(page.locator('.list-store-head:visible')).toHaveCount(0);
  await page.getByRole('button', { name: '+ Split the list by store' }).click();
  await page.getByLabel('Store name', { exact: true }).fill('Costco');
  await page.getByRole('button', { name: 'Add store' }).click();
  expect(calls.listWrites).toContainEqual({ table: 'stores', upsert: { name: 'Costco', position: 0 } });
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco']);
  await expect(store(page, 'Costco')).toContainText('Nothing here yet.');
});

test('stores: picking a store moves a line there and remembers it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Walmart', 'Costco'] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Walmart', 'Costco']);
  // No store buttons under each line, to keep the list uncrowded: it's done from the line's ⋯.
  await expect(page.locator('.list-line button', { hasText: /^(Walmart|Costco)$/ })).toHaveCount(0);
  await line(page, 'egg').getByRole('button', { name: /More for/ }).click();
  await menu(page, 'eggs').getByRole('button', { name: 'Costco' }).click();
  await expect(store(page, 'Costco').locator('.list-line')).toHaveCount(1);
  await expect(store(page, 'Costco')).toContainText('eggs');
  expect(calls.listWrites).toContainEqual({ table: 'foods', upsert: { food: 'egg', store: 'Costco' } });
  await menu(page, 'eggs').getByRole('button', { name: 'Done' }).click();
  // Including a new store.
  await line(page, 'lime').getByRole('button', { name: /More for/ }).click();
  const m = menu(page, 'limes');
  await m.getByRole('button', { name: '+ New store' }).click();
  await m.getByLabel('New store name').fill("Smith's");
  await m.getByRole('button', { name: 'Add store' }).click();
  await m.getByRole('button', { name: 'Done' }).click();
  await expect(store(page, "Smith's")).toContainText('limes');
  // The store is kept for next time.
  await page.reload();
  await expect(store(page, 'Costco')).toContainText('eggs');
  await expect(store(page, "Smith's")).toContainText('limes');
});

test('stores: a remembered store sorts a new list, and the section shows its own total', async ({ page }) => {
  await setUp(page, {
    recipes: [BARS],
    prices: [{ id: 1, name: 'Great Value Large Eggs', size: '12 ct', price: 3.12, seen_on: '2026-12-01', ingredient_key: null }],
    list: { ...ON, stores: ['Costco'], foods: [{ food: 'egg', store: 'Costco' }] },
  });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(store(page, 'Costco').locator('.list-line')).toHaveCount(1);
  await expect(store(page, 'Costco').locator('.list-store-note')).toHaveText('1 left · about $3.12');
  await expect(store(page, 'No store yet').locator('.list-line')).toHaveCount(3);
  // A store with something in it can't be removed.
  await expect(page.getByRole('button', { name: 'Remove Costco' })).toHaveCount(0);
});

test('stores: each store has its own add box; the top box adds with no store', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Costco'], foods: [{ food: 'egg', store: 'Costco' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: '+ Add to Costco' }).click();
  // Ready to type straight away, with no tap on the box.
  await expect(page.getByLabel('Add something to Costco')).toBeFocused();
  await page.keyboard.type('Paper towels');
  await expect(page.getByLabel('Add something to Costco')).toHaveValue('Paper towels');
  await store(page, 'Costco').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(store(page, 'Costco')).toContainText('Paper towels');
  expect(calls.listWrites).toContainEqual({ table: 'foods', upsert: { food: 'extra:paper towels', store: 'Costco' } });
  await page.getByLabel('Add something else to the list').fill('Foil');
  await page.locator('form.list-extra').first().getByRole('button', { name: 'Add', exact: true }).click();
  await expect(store(page, 'No store yet')).toContainText('Foil');
});

test('stores: the store add box can be cancelled with ✕ or Escape, adding nothing', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Costco'], foods: [{ food: 'egg', store: 'Costco' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const open = page.getByRole('button', { name: '+ Add to Costco' });
  const box = page.getByLabel('Add something to Costco');
  await open.click();
  await page.getByRole('button', { name: 'Cancel adding to Costco' }).click();
  await expect(box).toBeHidden();
  await expect(open).toBeVisible();
  // Something typed is thrown away, not added on the way out.
  await open.click();
  await expect(box).toBeFocused();
  await page.keyboard.type('Paper towels');
  await page.getByRole('button', { name: 'Cancel adding to Costco' }).click();
  await expect(box).toBeHidden();
  await open.click();
  await expect(box).toHaveValue('');
  await expect(box).toBeFocused();
  await page.keyboard.type('Foil');
  await expect(box).toHaveValue('Foil');
  await page.keyboard.press('Escape');
  await expect(box).toBeHidden();
  await page.waitForTimeout(300);
  await expect(store(page, 'Costco')).not.toContainText('Paper towels');
  await expect(store(page, 'Costco')).not.toContainText('Foil');
  expect(calls.listWrites.filter((w) => w.table === 'foods' && String(w.upsert?.food).startsWith('extra:'))).toEqual([]);
});

test('stores: an empty store can be removed, and its foods go back to no store', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Walmart', 'Costco'], foods: [{ food: 'cracker', store: 'Costco' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(page.getByRole('button', { name: 'Remove Walmart' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove Costco' }).click();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Walmart']);
  expect(calls.listWrites).toContainEqual({ table: 'stores', delete: { name: 'eq.Costco' } });
  expect(calls.listWrites).toContainEqual({ table: 'foods', update: { store: null }, where: { store: 'eq.Costco' } });
});

test('take off: a recipe\'s line leaves just this list, and Put back brings it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await line(page, 'brown sugar').getByRole('button', { name: /More for/ }).click();
  await menu(page, 'brown sugar').getByRole('button', { name: 'Take off this list' }).click();
  await expect(line(page, 'brown sugar')).toHaveCount(0);
  await expect(menu(page, 'brown sugar')).toBeHidden();
  expect(calls.listWrites.some((w) => w.table === 'items' && /^off:brown sugar/.test(w.upsert?.item))).toBe(true);
  await expect(page.locator('.list-off')).toContainText('1 taken off this list');
  await page.reload();
  await expect(line(page, 'brown sugar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Put back' }).click();
  await expect(line(page, 'brown sugar')).toBeVisible();
  await expect(page.locator('.list-off')).toBeHidden();
  expect(calls.listWrites).toContainEqual({ table: 'items', delete: { item: 'eq.off:brown sugar|ml' } });
});

test('usually have: moves a food to "You probably have these" for good, and back', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await line(page, 'vanilla extract').getByRole('button', { name: /More for/ }).click();
  await menu(page, 'vanilla extract').getByRole('button', { name: /^I usually have this/ }).click();
  await expect(line(page, 'vanilla extract')).toHaveCount(0);
  await expect.poll(() => calls.listWrites).toContainEqual({ table: 'foods', upsert: { food: 'vanilla extract', usually_have: true } });
  await page.getByRole('button', { name: /^You probably have these/ }).click();
  await expect(page.locator('.list-staples')).toContainText('vanilla extract');
  // Out of it this time: back on the list, where it can be undone for good.
  await page.locator('.list-staples').getByRole('button', { name: 'vanilla extract' }).click();
  await line(page, 'vanilla extract').getByRole('button', { name: /More for/ }).click();
  await menu(page, 'vanilla extract').getByRole('button', { name: /^I don't usually have this/ }).click();
  await expect.poll(() => calls.listWrites).toContainEqual({ table: 'foods', upsert: { food: 'vanilla extract', usually_have: false } });
  await page.reload();
  await expect(line(page, 'vanilla extract')).toBeVisible();
});

test('usually have: survives "Start a new list"; stores do too', async ({ page }) => {
  await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Costco'], foods: [{ food: 'vanilla extract', usually_have: true }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'vanilla extract')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start a new list' }).click();
  await expect(page.locator('.list-empty')).toBeVisible();
  await page.getByRole('button', { name: '+ Add a recipe' }).click();
  await page.getByRole('button', { name: 'Key Bars' }).click();
  await expect(line(page, 'lime')).toBeVisible();
  await expect(line(page, 'vanilla extract')).toHaveCount(0);
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco']);
});

test('prices: a line at a store is priced from that store, else says whose price it is', async ({ page }) => {
  await setUp(page, {
    recipes: [BARS],
    prices: [
      { id: 1, name: 'Great Value Large Eggs', size: '12 ct', price: 3.12, store: 'Walmart', seen_on: '2026-12-01', ingredient_key: null },
      { id: 2, name: 'Kirkland Large Eggs', size: '12 ct', price: 2.40, store: 'Costco Wholesale', seen_on: '2026-12-01', ingredient_key: null },
      { id: 3, name: 'Great Value Brown Sugar', size: '32 oz', price: 2.12, store: 'Walmart', seen_on: '2026-12-01', ingredient_key: null },
      { id: 4, name: 'Fresh Lime', size: 'each', price: 0.33, store: 'Walmart', seen_on: '2026-12-01', ingredient_key: null },
    ],
    list: { ...ON, stores: ['Walmart', 'Costco'], foods: [{ food: 'egg', store: 'Costco' }, { food: 'brown sugar', store: 'Costco' }, { food: 'lime', store: 'Gone' }] },
  });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'eggs').locator('.list-price')).toHaveText('$2.40');
  await expect(line(page, 'eggs').locator('.list-note')).not.toContainText('price');
  await expect(line(page, 'brown sugar').locator('.list-price')).toHaveText('$2.12');
  await expect(line(page, 'brown sugar').locator('.list-note')).toContainText('Walmart price');
  // A store that was removed is no store: priced as before, nothing to say.
  await expect(line(page, 'lime').locator('.list-price')).not.toHaveText('No price');
  await expect(line(page, 'lime').locator('.list-note')).not.toContainText('price');
  // Moved to Walmart, the eggs take Walmart's price.
  await page.getByRole('button', { name: 'More for eggs' }).click();
  await menu(page, 'eggs').getByRole('button', { name: 'Walmart', exact: true }).click();
  await menu(page, 'eggs').getByRole('button', { name: 'Done' }).click();
  await expect(line(page, 'eggs').locator('.list-price')).toHaveText('$3.12');
});

test('stores: moved up or down, the order sticks', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Walmart', 'Costco', "Smith's"] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: 'Order & rename' }).click();
  const sheet = menu(page, 'Your stores');
  await expect(sheet.getByRole('button', { name: 'Move Walmart up' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: "Move Smith's down" })).toBeDisabled();
  await sheet.getByRole('button', { name: 'Move Costco up' }).click();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco', 'Walmart', "Smith's"]);
  await expect.poll(() => calls.listWrites.filter((w) => w.table === 'stores' && w.update)).toEqual([
    { table: 'stores', update: { position: 0 }, where: { name: 'eq.Costco' } },
    { table: 'stores', update: { position: 1 }, where: { name: 'eq.Walmart' } },
    { table: 'stores', update: { position: 2 }, where: { name: "eq.Smith's" } },
  ]);
  await page.reload();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco', 'Walmart', "Smith's"]);
});

test('stores: renamed, a store keeps its foods', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Walmart', 'Costoc'], foods: [{ food: 'egg', store: 'Costoc' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: 'Order & rename' }).click();
  const sheet = menu(page, 'Your stores');
  await sheet.getByLabel('Name of Costoc').fill('Costco');
  await sheet.getByLabel('Name of Costoc').press('Enter');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(store(page, 'Costco')).toContainText('eggs');
  expect(calls.listWrites).toContainEqual({ table: 'stores', update: { name: 'Costco' }, where: { name: 'eq.Costoc' } });
  await expect.poll(() => calls.listWrites).toContainEqual({ table: 'foods', update: { store: 'Costco' }, where: { store: 'eq.Costoc' } });
  await page.reload();
  await expect(store(page, 'Costco')).toContainText('eggs');
  // A name that's taken is refused.
  await page.getByRole('button', { name: 'Order & rename' }).click();
  await sheet.getByLabel('Name of Costco').fill('Walmart');
  await sheet.getByLabel('Name of Costco').press('Enter');
  await expect(page.locator('.toast')).toContainText("There's already a store called Walmart.");
  await expect(page.locator('.toast')).toHaveClass(/toast--error/);
  // Looked at once: waiting would pass when the toast times out.
  expect(await page.locator('.toast').getByRole('button', { name: 'Undo' }).isVisible()).toBe(false);
  await expect(sheet.getByLabel('Name of Costco')).toHaveValue('Costco');
});

test('stores: a new store goes last, and any store can be removed from the sheet', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Walmart'], foods: [{ food: 'egg', store: 'Walmart' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await page.getByRole('button', { name: '+ New store' }).click();
  await page.getByLabel('Store name', { exact: true }).fill('Costco');
  await page.getByRole('button', { name: 'Add store' }).click();
  expect(calls.listWrites).toContainEqual({ table: 'stores', upsert: { name: 'Costco', position: 1 } });
  await page.getByRole('button', { name: 'Order & rename' }).click();
  await menu(page, 'Your stores').getByRole('button', { name: 'Remove Walmart' }).click();
  await menu(page, 'Your stores').getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco']);
  await expect(store(page, 'No store yet')).toContainText('eggs');
});

test('stores: a food priced at more than one store shows each, cheapest marked', async ({ page }) => {
  const egg = (id, name, price, store) => ({ id, name, size: '12 ct', price, store, seen_on: '2026-12-10', ingredient_key: 'egg', source: null });
  await setUp(page, {
    recipes: [BARS], list: ON,
    prices: [egg(1, 'Great Value Large Eggs, 12 ct', 2.5, 'Walmart'), egg(2, 'Kroger Large Eggs, 12 ct', 2.1, "Smith's")],
  });
  await page.goto(`${ORIGIN}/list.html`);
  const compare = line(page, 'eggs').getByLabel('Prices for eggs');
  await expect(compare.locator('span')).toHaveText(["Smith's $2.10 · cheapest", 'Walmart $2.50']);
  await expect(compare.locator('.cheapest')).toHaveText("Smith's $2.10 · cheapest");
  // Only one store has a price for limes, so there's nothing to compare.
  await expect(line(page, 'lime').locator('.list-compare')).toBeHidden();
  await expect(line(page, 'lime').getByRole('checkbox')).toHaveAccessibleName(/^3 limes\b(?!.*Prices for)/);
});

async function drag(page, target, dx, dy = 0) {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  const x = box.x + box.width * 0.7;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x + (dx * i) / 8, y + (dy * i) / 8);
  await page.mouse.up();
}

test('swipe: a line swiped left is taken off the list, and Put back brings it', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'brown sugar')).toBeVisible();
  await drag(page, line(page, 'brown sugar'), -220);
  await expect(line(page, 'brown sugar')).toHaveCount(0);
  expect(calls.listWrites).toContainEqual({ table: 'items', upsert: { item: 'off:brown sugar|ml', name: 'brown sugar', checked: false } });
  // Nothing else was ticked by the swipe.
  expect(calls.listWrites.filter((w) => w.upsert?.checked === true)).toEqual([]);
  await page.getByRole('button', { name: 'Put back' }).click();
  await expect(line(page, 'brown sugar')).toBeVisible();
});

test('swipe: a short swipe, a swipe right or scrolling up and down leaves the line, unticked', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  const sugar = line(page, 'brown sugar');
  await expect(sugar).toBeVisible();
  await drag(page, sugar, -40);
  await drag(page, sugar, 200);
  await drag(page, sugar, -30, 120);
  await expect(sugar).toBeVisible();
  await expect(sugar.getByRole('checkbox')).not.toBeChecked();
  await expect(sugar).not.toHaveClass(/swiping/);
  expect(calls.listWrites).toEqual([]);
  // A plain tap still ticks it.
  await sugar.getByRole('checkbox').check();
  await expect(sugar.getByRole('checkbox')).toBeChecked();
});

test('swipe: a hand-added line swiped left is gone', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, items: [{ id: 9, item: 'extra:foil', name: 'Foil' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  await expect(line(page, 'Foil')).toBeVisible();
  await drag(page, line(page, 'Foil'), -220);
  await expect(line(page, 'Foil')).toHaveCount(0);
  expect(calls.listWrites).toContainEqual({ table: 'items', delete: { item: 'eq.extra:foil' } });
});

test('edit: an edited line stays at its store, priced there, and a typed-in item edited gets a price too', async ({ page }) => {
  const chicken = (id, price, store, seen_on) => ({ id, name: 'Chicken Breast', size: '1 lb', price, store, seen_on, ingredient_key: null });
  await setUp(page, {
    recipes: [BARS],
    list: { ...ON, stores: ['Costco'], items: [{ id: 9, item: 'extra:chicken', name: 'chicken' }], foods: [{ food: 'extra:chicken', store: 'Costco' }, { food: 'egg', store: 'Costco' }] },
    // Walmart's is the newer, so only being at Costco gives Costco's price.
    prices: [chicken(1, 4, 'Walmart', '2026-12-10'), chicken(2, 3, 'Costco', '2026-11-01')],
  });
  await page.goto(`${ORIGIN}/list.html`);
  const costco = store(page, 'Costco');
  await expect(costco.locator('.list-line', { hasText: 'chicken' }).locator('.list-price')).toBeHidden();
  await costco.locator('.list-line', { hasText: 'chicken' }).locator('.list-name').dblclick();
  await page.getByLabel('Edit chicken').fill('2 lb chicken breast');
  await page.getByLabel('Edit chicken').press('Enter');
  const edited = costco.locator('.list-line', { hasText: 'chicken breast' });
  await expect(edited.locator('.list-price')).toBeVisible();
  await expect(edited.locator('.list-price')).toHaveText('$6.00');
  // A staple typed in is still something to buy, not put with the staples.
  await costco.locator('.list-line', { hasText: 'egg' }).locator('.list-name').dblclick();
  await page.getByLabel('Edit eggs').fill('1 tsp salt');
  await page.getByLabel('Edit eggs').press('Enter');
  await expect(costco.locator('.list-line', { hasText: 'salt' }).locator('.list-name strong')).toHaveText('1 tsp');
});

test('undo: a line taken off, a typed-in line taken off and an edit each come back with Undo', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, items: [{ id: 9, item: 'extra:foil', name: 'Foil', checked: true }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const toast = page.locator('.toast');
  const undo = toast.getByRole('button', { name: 'Undo' });

  await line(page, 'lime').getByRole('button', { name: 'More for limes' }).click();
  await menu(page, 'limes').getByRole('button', { name: 'Take off this list' }).click();
  await expect(line(page, 'lime')).toHaveCount(0);
  await expect(toast).toContainText('Took limes off the list');
  // A toast that replaces another starts its countdown bar again.
  const bar = await toast.locator('.toast-progress').elementHandle();
  await line(page, 'vanilla').getByRole('button', { name: 'More for vanilla extract' }).click();
  await menu(page, 'vanilla extract').getByRole('button', { name: 'Take off this list' }).click();
  await expect(toast).toContainText('Took vanilla extract off the list');
  expect(await bar.evaluate((e) => e.isConnected)).toBe(false);
  await undo.click();
  await expect(line(page, 'vanilla')).toBeVisible();
  await expect(line(page, 'lime')).toHaveCount(0);
  expect(calls.listWrites.at(-1)).toEqual({ table: 'items', delete: { item: expect.stringMatching(/^eq\.off:vanilla extract\|/) } });
  await page.getByRole('button', { name: 'Put back' }).click();
  await expect(line(page, 'lime')).toBeVisible();

  await drag(page, line(page, 'Foil'), -220);
  await expect(line(page, 'Foil')).toHaveCount(0);
  await expect(toast).toContainText('Took Foil off the list');
  await undo.click();
  await expect(line(page, 'Foil').getByRole('checkbox')).toBeChecked();
  expect(calls.listWrites.at(-1)).toEqual({ table: 'items', upsert: { item: 'extra:foil', name: 'Foil', checked: true } });

  await line(page, 'egg').locator('.list-name').dblclick();
  await page.getByLabel('Edit eggs').fill('6 eggs');
  await page.getByLabel('Edit eggs').press('Enter');
  await expect(line(page, 'egg')).toContainText('6 eggs');
  await expect(toast).toContainText('Changed to 6 eggs');
  await undo.click();
  await expect(line(page, 'egg').locator('.list-name')).toHaveText('2 eggs');
  expect(calls.listWrites.at(-1)).toEqual({ table: 'items', delete: { item: expect.stringMatching(/^eq\.edit:egg\|/) } });
  // Undoing a change to an edit goes back to the edit before it.
  await line(page, 'egg').locator('.list-name').dblclick();
  await page.getByLabel('Edit eggs').fill('6 eggs');
  await page.getByLabel('Edit eggs').press('Enter');
  await page.waitForTimeout(500);
  await line(page, 'egg').locator('.list-name').dblclick();
  await page.getByLabel('Edit eggs').fill('12 eggs');
  await page.getByLabel('Edit eggs').press('Enter');
  await expect(toast).toContainText('Changed to 12 eggs');
  await undo.click();
  await expect(line(page, 'egg').locator('.list-name')).toHaveText('6 eggs');
});

test('undo: a store removed comes back in its place with its foods; a rename is undone', async ({ page }) => {
  const calls = await setUp(page, { recipes: [BARS], list: { ...ON, stores: ['Costco', 'Walmart'], foods: [{ food: 'egg', store: 'Costco' }] } });
  await page.goto(`${ORIGIN}/list.html`);
  const toast = page.locator('.toast');
  await page.getByRole('button', { name: 'Order & rename' }).click();
  const sheet = menu(page, 'Your stores');
  await sheet.getByRole('button', { name: 'Remove Costco' }).click();
  await expect(toast).toContainText('Removed Costco');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Walmart']);
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco', 'Walmart']);
  await expect(store(page, 'Costco')).toContainText('eggs');
  await expect.poll(() => calls.listWrites).toContainEqual({ table: 'foods', upsert: { food: 'egg', store: 'Costco' } });
  expect(calls.listWrites).toContainEqual({ table: 'stores', upsert: { name: 'Costco', position: 0 } });
  await page.reload();
  await expect(page.locator('.list-store-name:visible')).toHaveText(['No store yet', 'Costco', 'Walmart']);
  await expect(store(page, 'Costco')).toContainText('eggs');

  await page.getByRole('button', { name: 'Order & rename' }).click();
  await sheet.getByLabel('Name of Costco').fill('Sams');
  await sheet.getByLabel('Name of Costco').press('Enter');
  await expect(toast).toContainText('Renamed Costco to Sams');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(store(page, 'Costco')).toContainText('eggs');
  await expect.poll(() => calls.listWrites.at(-1)).toEqual({ table: 'foods', update: { store: 'Costco' }, where: { store: 'eq.Sams' } });
  // Undoing it doesn't offer to undo the undo.
  expect(await toast.locator('.toast-msg').textContent()).toBe('');
});

test('undo: the toast is a white card, clear of the tabs at the bottom', async ({ page }) => {
  await setUp(page, { recipes: [BARS], list: ON });
  await page.goto(`${ORIGIN}/list.html`);
  await line(page, 'lime').getByRole('button', { name: 'More for limes' }).click();
  await menu(page, 'limes').getByRole('button', { name: 'Take off this list' }).click();
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Took limes off the list');
  await page.waitForTimeout(300);   // past its fade in
  expect(await toast.evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(255, 255, 255)');
  const nav = page.locator('.bottom-nav');
  if (await nav.isVisible()) {
    const [t, n] = [await toast.boundingBox(), await nav.boundingBox()];
    expect(t.y + t.height).toBeLessThanOrEqual(n.y);
  }
});
