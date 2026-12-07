/**
 * "Which one did you use?" while cooking for Plates: a line's product is one of
 * the household's foods, saved on the cook's line and as the household's pick
 * for that ingredient (plates.ingredient_products), the same rows Plates writes.
 * Supabase is faked (see fakes.mjs); the Plates tables are kept here.
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const PARFAIT = {
  ...SAVED, id: 33, title: 'Yogurt Parfait', created_by: EMAIL, servings_count: 2,
  ingredients: ['Base:', '1 cup greek yogurt', '1 cup kefir'],
  ingredient_items: [
    null,
    { qty: 1, unit: 'cup', size: null, name: 'greek yogurt', staple: false },
    { qty: 1, unit: 'cup', size: null, name: 'kefir', staple: false },
  ],
  instructions: ['Stir.'],
};
// The Great Value tub's label: 100 kcal in a 170 g serving.
const TUB = { id: 'f-tub', name: 'Greek Plain Nonfat Yogurt', brand: 'Great Value', serving_qty: 1, serving_unit: 'serving',
  serving_size: 170, serving_size_unit: 'g', calories: 100, protein_g: 17, carbs_g: 7, fat_g: 0, fiber_g: 0 };
// A kefir that never said how much a serving is.
const KEFIR = { id: 'f-kefir', name: 'Plain Kefir', brand: 'Lifeway', serving_qty: 1, serving_unit: 'serving', calories: 110, protein_g: 11 };
// Aana picked an older tub for greek yogurt in Plates.
const AANAS = { id: 'p1', owner_email: 'aana@example.com', ingredient_key: 'greek yogurt', food_id: 'f-old', name: 'Old Tub',
  basis: 'g', per100: { calories: 70 }, updated_at: '2026-12-01T00:00:00Z' };

async function plates(page, { member = true, products = [AANAS], foods = [TUB, KEFIR] } = {}) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const json = (route, body, status = 200) => route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const db = { products: products.map((p) => ({ ...p })), foods: foods.map((f) => ({ ...f })), runs: [] };
  const writes = { products: [], foods: [], runs: [], searches: [] };
  await page.route('**/rest/v1/rpc/is_member', (route) => (route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 200, headers: cors, body: '' }) : json(route, member)));
  await page.route('**/rest/v1/cook_runs**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors, body: '' });
    if (req.method() === 'GET') return json(route, []);
    const row = req.postDataJSON();
    writes.runs.push(row);
    return json(route, null, 201);
  });
  await page.route('**/rest/v1/ingredient_products**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors, body: '' });
    const { searchParams } = new URL(req.url());
    if (req.method() === 'GET') return json(route, db.products.filter((p) => !p.deleted_at));
    const body = req.postDataJSON();
    if (req.method() === 'POST') {
      writes.products.push({ insert: body });
      db.products.push({ owner_email: EMAIL, ...body });
    } else {
      const id = searchParams.get('id')?.replace(/^eq\./, '');
      writes.products.push({ update: id, ...body });
      Object.assign(db.products.find((p) => p.id === id), body);
    }
    return json(route, null, req.method() === 'POST' ? 201 : 204);
  });
  await page.route('**/rest/v1/foods**', (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors, body: '' });
    const { searchParams } = new URL(req.url());
    if (req.method() === 'GET') {
      const or = searchParams.get('or') ?? '';
      writes.searches.push(or);
      const term = (or.match(/%([^%]*)%/)?.[1] ?? '').toLowerCase();
      return json(route, db.foods.filter((f) => `${f.brand} ${f.name}`.toLowerCase().includes(term)));
    }
    const id = searchParams.get('id')?.replace(/^eq\./, '');
    writes.foods.push({ update: id, ...req.postDataJSON() });
    return json(route, null, 204);
  });
  return { db, writes };
}

const rows = (page) => page.locator('.ingredient-list.checkable li');
const lastRun = (writes) => writes.runs.at(-1);
const runLine = (writes, i) => lastRun(writes)?.lines.find((l) => l.i === i);

test('cooking for Plates: the household\'s pick shows on the line, and another of your foods can be picked', async ({ page }) => {
  await setUp(page, { recipes: [PARFAIT] });
  const { writes, db } = await plates(page);
  await page.goto(`${ORIGIN}/recipe.html?id=33`);
  await page.getByRole('button', { name: /Cook for Plates/ }).click();
  await expect(rows(page).nth(1).locator('.plates-tag')).toHaveText('Old Tub');      // Aana's pick, from Plates
  await expect(rows(page).nth(2).locator('.plates-tag')).toBeHidden();

  await rows(page).nth(1).getByRole('button', { name: /Change what you used/ }).click();
  const panel = rows(page).nth(1).locator('.plates-product');
  await expect(panel).toContainText('Which one did you use? Old Tub');
  await panel.getByLabel('Search your foods').fill('greek');
  await panel.getByRole('button', { name: 'Great Value Greek Plain Nonfat Yogurt' }).click();

  // Her row is updated, keeping its id and owner, as Plates does.
  await expect.poll(() => writes.products.length).toBe(1);
  const [w] = writes.products;
  expect(w.update).toBe('p1');
  expect([w.ingredient_key, w.food_id, w.name, w.basis, w.per100.calories]).toEqual(['greek yogurt', 'f-tub', 'Great Value Greek Plain Nonfat Yogurt', 'g', 58.82]);
  expect(w.updated_at).toBeTruthy();
  expect(db.products[0].owner_email).toBe('aana@example.com');
  // And this cook's line has it, ticked off.
  await expect.poll(() => runLine(writes, 1)?.product?.food_id).toBe('f-tub');
  expect(runLine(writes, 1)).toMatchObject({ i: 1, done: true, product: { food_id: 'f-tub', name: 'Great Value Greek Plain Nonfat Yogurt', basis: 'g' } });
  await expect(rows(page).nth(1)).toHaveClass(/checked/);
  await expect(rows(page).nth(1).locator('.plates-tag')).toHaveText('Great Value Greek Plain Nonfat Yogurt');
  expect(writes.searches[0]).toBe('(name.ilike."%greek%",brand.ilike."%greek%")');
});

test('cooking for Plates: the generic match forgets the household\'s pick and says so on the line', async ({ page }) => {
  await setUp(page, { recipes: [PARFAIT] });
  const { writes, db } = await plates(page);
  await page.goto(`${ORIGIN}/recipe.html?id=33`);
  await page.getByRole('button', { name: /Cook for Plates/ }).click();
  await rows(page).nth(1).getByRole('button', { name: /Change what you used/ }).click();
  await rows(page).nth(1).getByRole('button', { name: 'Use the generic match' }).click();

  await expect.poll(() => writes.products.length).toBe(1);
  expect(writes.products[0]).toMatchObject({ update: 'p1' });
  expect(writes.products[0].deleted_at).toBeTruthy();
  expect(writes.products[0].updated_at).toBe(writes.products[0].deleted_at);
  expect(db.products[0].deleted_at).toBeTruthy();
  await expect.poll(() => runLine(writes, 1)).toEqual({ i: 1, product: null });
  await expect(rows(page).nth(1).locator('.plates-tag')).toBeHidden();
});

test('cooking for Plates: a food that never said how much a serving is is asked once, kept on the food, and made the household\'s pick', async ({ page }) => {
  await setUp(page, { recipes: [PARFAIT] });
  const { writes } = await plates(page);
  await page.goto(`${ORIGIN}/recipe.html?id=33`);
  await page.getByRole('button', { name: /Cook for Plates/ }).click();
  await rows(page).nth(2).getByRole('button', { name: /Change what you used/ }).click();
  const panel = rows(page).nth(2).locator('.plates-product');
  await expect(panel).toContainText('Which one did you use? Generic');
  await panel.getByLabel('Search your foods').fill('kefir');
  await panel.getByRole('button', { name: 'Lifeway Plain Kefir' }).click();
  await expect(panel).toContainText('How much is one serving of Lifeway Plain Kefir?');
  expect(writes.products).toEqual([]);
  await panel.getByLabel('One serving', { exact: true }).fill('240');
  await panel.getByLabel('Serving unit').selectOption('ml');
  await panel.getByRole('button', { name: 'Use it' }).click();

  await expect.poll(() => writes.products.length).toBe(1);
  expect(writes.foods).toEqual([expect.objectContaining({ update: 'f-kefir', serving_size: 240, serving_size_unit: 'ml' })]);
  const { insert } = writes.products[0];
  expect(insert.id).toMatch(/^[0-9a-f-]{36}$/);
  expect([insert.ingredient_key, insert.food_id, insert.basis, insert.per100.calories]).toEqual(['kefir', 'f-kefir', 'ml', 45.83]);
  await expect.poll(() => runLine(writes, 2)?.product?.basis).toBe('ml');
});

test('cooking for Plates: a cook\'s own choice wins over the household\'s pick', async ({ page }) => {
  await setUp(page, { recipes: [PARFAIT] });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  await plates(page);
  const run = { id: 'r1', recipe_id: 33, times: 1, lines: [{ i: 1, product: null }], extras: [], food_id: null, updated_at: new Date().toISOString() };
  await page.route('**/rest/v1/cook_runs**', (route) => (route.request().method() === 'GET'
    ? route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify([run]) })
    : route.fallback()));
  await page.goto(`${ORIGIN}/recipe.html?id=33`);
  await expect(page.locator('.plates-hint')).toBeVisible();
  await expect(rows(page).nth(1).locator('.plates-tag')).toBeHidden();
  await rows(page).nth(1).getByRole('button', { name: /Change what you used/ }).click();
  await expect(rows(page).nth(1).locator('.plates-product')).toContainText('Which one did you use? Generic');
});

test('not a Plates member: no product choice, and the household\'s picks are never asked for', async ({ page }) => {
  await setUp(page, { recipes: [PARFAIT] });
  const asked = [];
  page.on('request', (r) => { if (/ingredient_products|\/foods/.test(r.url())) asked.push(r.url()); });
  await plates(page, { member: false });
  await page.goto(`${ORIGIN}/recipe.html?id=33`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Yogurt Parfait');
  await expect(page.getByRole('button', { name: /Cook for Plates/ })).toBeHidden();
  await expect(page.locator('.plates-product')).toHaveCount(0);
  expect(asked).toEqual([]);
});
