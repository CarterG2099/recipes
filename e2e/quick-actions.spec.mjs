/**
 * Things done without opening the edit form: Calculate macros and tags on the
 * browse list, Calculate nutrition and tags on the recipe page, and Delete at
 * the bottom of a recipe.
 * Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const mine = (id, title, extra = {}) => ({ ...SAVED, id, title, created_by: EMAIL, ...extra });
const NO_MACROS = mine(50, 'Turkey Chili', {
  servings: '6', servings_count: null, tags: ['chili'],
  ingredients: ['2 lb ground turkey', '1 can black beans', '1 onion'],
});
const HAS_MACROS = mine(51, 'Lemon Chicken', { calories: 400, protein_g: 50, carbs_g: 10, fat_g: 10, tags: ['mediterranean'], ingredients: ['1 lb chicken'] });
const NO_INGREDIENTS = mine(52, 'Mystery Dish', { ingredients: [] });
const THEIRS = { ...SAVED, id: 53, title: 'Someone Else Soup', created_by: 'other@example.com', ingredients: ['1 onion'], tags: [] };
const ESTIMATE = {
  servings_count: 6, servings_guessed: false,
  per_serving: { calories: 452.3, protein_g: 48.2, carbs_g: 22.1, fat_g: 17.6, fiber_g: 6.1, sodium_mg: 540 },
  ingredients: [], totals: {},
};

const row = (page, title) => page.locator('.recipe-row', { hasText: title });

// estimate-nutrition saves onto the recipe itself; the reply says what it saved.
// Changing `r` here stands for the server's write, which later reads see.
const SAVED_REPLY = (r) => () => {
  const update = {
    servings_count: 6, calories: 452.3, protein_g: 48.2, carbs_g: 22.1, fat_g: 17.6, fiber_g: 6.1, sodium_mg: 540,
    nutrition_source: 'gemini', nutrition_updated_at: '2026-12-04T12:00:00.000Z',
  };
  Object.assign(r, update);
  return { ...ESTIMATE, saved: true, update };
};
const fresh = (r) => structuredClone(r);
const CALC_KEY = 'recipes:calculating';
const markCalculating = (page, id, ago = 0) =>
  page.addInitScript(([k, i, a]) => localStorage.setItem(k, JSON.stringify({ [i]: Date.now() - a })), [CALC_KEY, id, ago]);
const marks = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}'), CALC_KEY);

test('browse: Calculate macros has the server save the numbers, and shows them in the row without leaving the page', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  const calls = await setUp(page, { recipes: [chili, HAS_MACROS], estimate: SAVED_REPLY(chili) });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  const btn = r.getByRole('button', { name: /Calculate macros/ });
  await expect(btn).toBeVisible();
  await expect(row(page, 'Lemon Chicken').getByRole('button', { name: /Calculate macros/ })).toBeHidden();

  await btn.click();
  await expect(r.locator('.macro-line')).toHaveText(/452 cal\s+48g P 43%\s+22g C 20%\s+18g F 35%/);
  await expect(btn).toBeHidden();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(calls.estimates).toEqual([{ recipe_id: 50, save: true, title: 'Turkey Chili', ingredients: NO_MACROS.ingredients, servings_count: 6 }]);
  // The server saved it; the page writes nothing itself.
  expect(calls.updates).toEqual([]);
  expect(await marks(page)).toEqual({});
});

test('browse: while it calculates, the row says you can leave', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  let release;
  const held = new Promise((res) => { release = res; });
  await setUp(page, { recipes: [chili], estimate: (body) => held.then(() => SAVED_REPLY(chili)(body)) });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await r.getByRole('button', { name: /Calculate macros/ }).click();
  await expect(r.getByText('Calculating…')).toBeVisible();
  await expect(r.locator('.calc-note')).toHaveText("You can leave — it saves when it's done.");
  expect(Object.keys(await marks(page))).toEqual(['50']);
  release();
  await expect(r.locator('.macro-line')).toContainText('452 cal');
  await expect(r.locator('.calc-note')).toBeHidden();
});

test('browse: the connection drops mid-calculation — the numbers the server saved still show up', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  await setUp(page, { recipes: [chili], estimate: (body) => { SAVED_REPLY(chili)(body); return 'drop'; } });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await r.getByRole('button', { name: /Calculate macros/ }).click();
  await expect(r.locator('.macro-line')).toContainText('452 cal');
  await expect(r.locator('.calc-error')).toBeHidden();
});

test('browse: reopened while a calculation is still running, the row waits for it', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  await markCalculating(page, 50, 10_000);
  await setUp(page, { recipes: [chili], estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await expect(r.getByText('Calculating…')).toBeVisible();
  await expect(r.locator('.calc-note')).toBeVisible();
  SAVED_REPLY(chili)();      // the server finishes
  await expect(r.locator('.macro-line')).toContainText('452 cal', { timeout: 10_000 });
});

test('browse: no Calculate button without ingredients, or on someone else\'s recipe', async ({ page }) => {
  await setUp(page, { recipes: [NO_INGREDIENTS, THEIRS, NO_MACROS], admin: false, estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Others' }).click();
  await expect(row(page, 'Someone Else Soup')).toBeVisible();
  await expect(row(page, 'Someone Else Soup').getByRole('button', { name: /Calculate macros/ })).toBeHidden();
  await expect(row(page, 'Someone Else Soup').getByRole('button', { name: /Add a tag to/ })).toBeHidden();
  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(row(page, 'Mystery Dish').getByRole('button', { name: /Calculate macros/ })).toBeHidden();
  await expect(row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ })).toBeVisible();
});

test('browse: when the servings are unknown nothing is saved, and it says so', async ({ page }) => {
  const calls = await setUp(page, {
    recipes: [fresh(NO_MACROS)],
    estimate: { servings_count: null, per_serving: null, saved: false, reason: 'servings' },
  });
  await page.goto(`${ORIGIN}/`);
  await row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ }).click();
  await expect(row(page, 'Turkey Chili').locator('.calc-error')).toContainText("Couldn't tell how many servings");
  expect(calls.updates).toEqual([]);
  await expect(row(page, 'Turkey Chili').locator('.row-macros')).toBeHidden();
  expect(await marks(page)).toEqual({});
});

test('browse: a failed estimate shows a message on the row', async ({ page }) => {
  const calls = await setUp(page, { recipes: [fresh(NO_MACROS)], estimate: { error: 'The estimator is busy right now — please try again in a moment.' } });
  await page.goto(`${ORIGIN}/`);
  await row(page, 'Turkey Chili').getByRole('button', { name: /Calculate macros/ }).click();
  await expect(row(page, 'Turkey Chili').locator('.calc-error')).toContainText('busy');
  expect(calls.updates).toEqual([]);
});

// ---- Calculate nutrition on the recipe page ----

const nutritionBox = (page) => page.locator('.recipe-nutrition');

test('recipe page: a recipe you can change with no numbers is worked out on opening, saved by the server', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  const calls = await setUp(page, { recipes: [chili], estimate: SAVED_REPLY(chili) });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  const btn = page.getByRole('button', { name: /Calculate nutrition/ });
  // Nothing pressed.
  await expect(nutritionBox(page)).toContainText(/452 cal\s+48g protein 43%\s+22g carbs 20%\s+18g fat 35%/);
  await expect(nutritionBox(page)).toContainText('per serving, 6 servings · estimated by AI');
  await expect(btn).toBeHidden();
  await expect(page).toHaveURL(`${ORIGIN}/recipe.html?id=50`);
  expect(calls.estimates).toEqual([{ recipe_id: 50, save: true, title: 'Turkey Chili', ingredients: NO_MACROS.ingredients, servings_count: 6 }]);
  expect(calls.updates).toEqual([]);
  // The phone's copy has the numbers too, for opening it offline.
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('recipes:all')).find((r) => r.id === 50));
  expect(kept.calories).toBe(452.3);
});

test('recipe page: while it calculates it says you can leave; reopened later it is still calculating, then shows the numbers', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  await setUp(page, { recipes: [chili], estimate: 'drop' });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  await expect(page.getByText("You can leave — it saves when it's done.")).toBeVisible();

  // Leave and come back while the server is still working.
  await page.goto(`${ORIGIN}/`);
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  await expect(nutritionBox(page).getByText('Calculating…')).toBeVisible();
  await expect(page.getByText("You can leave — it saves when it's done.")).toBeVisible();

  SAVED_REPLY(chili)();      // the server finishes
  await expect(nutritionBox(page)).toContainText('452 cal', { timeout: 10_000 });
  await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeHidden();
  expect(await marks(page)).toEqual({});
});

test('recipe page: a mark from long ago is ignored, and the button is offered again', async ({ page }) => {
  await markCalculating(page, 50, 4 * 60 * 1000);
  await setUp(page, { recipes: [fresh(NO_MACROS)], estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeEnabled();
  await expect(nutritionBox(page).getByText('Calculating…')).toBeHidden();
});

test('recipe page: unknown servings or a failure say so', async ({ page }) => {
  let reply = { saved: false, reason: 'servings', per_serving: null };
  await setUp(page, { recipes: [fresh(NO_MACROS)], estimate: () => reply });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  const btn = page.getByRole('button', { name: /Calculate nutrition/ });
  await btn.click();
  await expect(nutritionBox(page).locator('.calc-error')).toContainText("Couldn't tell how many servings");
  reply = { error: 'The estimator is busy right now — please try again in a moment.' };
  await btn.click();
  await expect(nutritionBox(page).locator('.calc-error')).toContainText('busy');
});

test('recipe page: no Calculate when it has nutrition, has no ingredients, or is someone else\'s', async ({ page }) => {
  await setUp(page, { recipes: [HAS_MACROS, NO_INGREDIENTS, THEIRS], admin: false });
  // Each waits for something drawn only once the recipe and sign-in are in,
  // so the button's absence is checked on the finished page.
  const cases = [
    [51, page.getByRole('button', { name: /400 cal · / })],
    [52, page.getByRole('link', { name: 'Edit', exact: true })],
    [53, page.getByRole('button', { name: /Copy to mine/ })],
  ];
  for (const [id, ready] of cases) {
    await page.goto(`${ORIGIN}/recipe.html?id=${id}`);
    await expect(ready).toBeVisible();
    await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeHidden();
  }
});

const tagsOf = (scope, cls = '.ct') => scope.locator(`${cls}:not(.ct-add)`);
const picker = (page) => page.getByRole('dialog', { name: 'Add a tag' });

test('browse: tags show on each row; "+" opens a searchable dropdown that adds a tag without leaving the page', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await expect(tagsOf(r)).toHaveText(['chili×']);

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect(picker(page)).toBeVisible();
  const search = picker(page).getByLabel('Search tags');
  await expect(search).toBeFocused();
  // Offers tags in use that this recipe doesn't have yet.
  await expect(picker(page).getByRole('option')).toHaveText(['mediterranean']);

  await search.fill('med');
  await search.press('Enter');
  await expect(picker(page)).toBeHidden();
  await expect(tagsOf(r)).toHaveText(['chili×', 'mediterranean×']);
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toEqual({ id: 'eq.50', body: { tags: ['chili', 'mediterranean'] } });
});

test('browse: typing a new name offers to create it; an existing tag in another case is reused', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await picker(page).getByLabel('Search tags').fill('  weeknight   meals ');
  await picker(page).getByRole('option', { name: 'Create “weeknight meals”' }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0].body).toEqual({ tags: ['chili', 'weeknight meals'] });

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await picker(page).getByLabel('Search tags').fill('MEDITERRANEAN');
  await expect(picker(page).getByRole('option')).toHaveText(['mediterranean']);
  await picker(page).getByLabel('Search tags').press('Enter');
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates[1].body).toEqual({ tags: ['chili', 'weeknight meals', 'mediterranean'] });
});

test('browse: × removes a tag; Escape or a tap outside closes the dropdown without changes', async ({ page }) => {
  const calls = await setUp(page, { recipes: [NO_MACROS, HAS_MACROS] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Turkey Chili');
  await r.getByRole('button', { name: 'Remove tag chili from Turkey Chili' }).click();
  await expect(tagsOf(r)).toHaveCount(0);
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toEqual({ id: 'eq.50', body: { tags: [] } });

  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toBeHidden();
  await r.getByRole('button', { name: 'Add a tag to Turkey Chili' }).click();
  await expect(picker(page)).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(picker(page)).toBeHidden();
  expect(calls.updates).toHaveLength(1);
});

test('browse: someone else\'s recipe shows its tags but no + or ×', async ({ page }) => {
  await setUp(page, { recipes: [{ ...THEIRS, tags: ['soup'] }], admin: false });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: 'Others' }).click();
  const r = row(page, 'Someone Else Soup');
  await expect(tagsOf(r)).toHaveText(['soup×']);
  await expect(r.locator('.ct-x')).toBeHidden();
  await expect(r.getByRole('button', { name: /Add a tag/ })).toBeHidden();
});

test('recipe page: the same + dropdown and ×, and Delete is at the bottom', async ({ page }) => {
  const calls = await setUp(page, { recipes: [HAS_MACROS, NO_MACROS] });
  await page.goto(`${ORIGIN}/recipe.html?id=51`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('Lemon Chicken');
  const tags = tagsOf(page.locator('.cardtags'), '.badge');
  await expect(tags).toHaveText(['mediterranean×']);

  await page.getByRole('button', { name: 'Remove tag mediterranean' }).click();
  await page.getByRole('button', { name: 'Add a tag', exact: true }).click();
  await picker(page).getByRole('option', { name: 'chili' }).click();
  await expect(tags).toHaveText(['chili×']);
  await expect.poll(() => calls.updates.length).toBe(2);
  expect(calls.updates.map((u) => u.body)).toEqual([{ tags: [] }, { tags: ['chili'] }]);

  // Delete: gone from the top, at the end of the recipe, still asks first.
  await expect(page.locator('.recipe-detail .header-actions').getByRole('button', { name: /Delete/ })).toHaveCount(0);
  const del = page.locator('.recipe-danger').getByRole('button', { name: /Delete recipe/ });
  await expect(del).toBeVisible();
  const isLast = await del.evaluate((b) => b.closest('article').lastElementChild === b.closest('.recipe-danger'));
  expect(isLast).toBe(true);
  await del.click();
  await expect(page.getByRole('heading', { name: 'Delete recipe?' })).toBeVisible();
});

test('browse: on a wide screen the + stays on the tags\' line, and time/servings sit on the title line', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'narrow phones wrap tags legitimately');
  const LONG = mine(60, 'Red Chicken & Lentil Chili', {
    prep_time_minutes: 20, cook_time_minutes: 450, servings: '6 (about 2 cups)',
    tags: ['mediterranean', 'high protein', 'crockpot', 'meal prep', 'freezer', 'chili'], ingredients: ['1 onion'],
  });
  await setUp(page, { recipes: [LONG] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Red Chicken & Lentil Chili');
  const lastTag = await r.locator('.ct:not(.ct-add)').last().boundingBox();
  const plus = await r.getByRole('button', { name: /Add a tag to/ }).boundingBox();
  expect(Math.abs(plus.y - lastTag.y)).toBeLessThan(4);
  const title = await r.locator('.row-title').boundingBox();
  const meta = await r.locator('.row-meta').boundingBox();
  await expect(r.locator('.row-meta')).toHaveText('7 hr 50 min · serves 6 (about 2 cups)');
  expect(meta.y).toBeLessThan(title.y + title.height);
  expect(meta.x).toBeGreaterThan(title.x + title.width);
});

test('browse: the tag panel opens in the same place from any "+", and stays put above the keyboard', async ({ page }) => {
  // A stand-in for the browser's visible-area object, so the test can raise "the keyboard".
  await page.addInitScript(() => {
    const vv = new EventTarget();
    vv.offsetTop = 0;
    let keyboard = 0;
    Object.defineProperty(vv, 'height', { get: () => window.innerHeight - keyboard });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    window.__keyboard = (px) => { keyboard = px; vv.dispatchEvent(new Event('resize')); };
  });
  // Plenty of tags, so the list is long enough to run under a keyboard.
  const many = Array.from({ length: 14 }, (_, i) => mine(70 + i, `Soup ${i}`, { tags: [`tag ${i}`], ingredients: ['1 onion'] }));
  await setUp(page, { recipes: many });
  await page.goto(`${ORIGIN}/`);
  const height = await page.evaluate(() => window.innerHeight);
  const plusOf = (n) => row(page, `Soup ${n}`).getByRole('button', { name: `Add a tag to Soup ${n}` });

  await plusOf(0).click();
  await expect(picker(page)).toContainText('Add a tag to Soup 0');
  const fromTop = await picker(page).boundingBox();
  await picker(page).getByRole('button', { name: 'Close' }).click();
  await expect(picker(page)).toBeHidden();

  // A "+" low on the screen opens the panel in exactly the same place.
  const low = plusOf(12);
  await low.scrollIntoViewIfNeeded();
  await low.evaluate((el, h) => window.scrollBy(0, el.getBoundingClientRect().top - (h - 120)), height);
  await low.click();
  await expect(picker(page)).toContainText('Add a tag to Soup 12');
  const fromLow = await picker(page).boundingBox();
  expect(fromLow.x).toBeCloseTo(fromTop.x, 0);
  expect(fromLow.y).toBeCloseTo(fromTop.y, 0);
  expect(fromLow.y).toBeLessThan(40);

  // Keyboard up: the panel doesn't move, and its list shortens to stay above the keyboard.
  const keyboard = Math.round(height * 0.55);
  await page.evaluate((px) => window.__keyboard(px), keyboard);
  await expect.poll(async () => { const b = await picker(page).boundingBox(); return b.y + b.height; })
    .toBeLessThanOrEqual(height - keyboard);
  expect((await picker(page).boundingBox()).y).toBeCloseTo(fromLow.y, 0);
  await expect(picker(page).getByLabel('Search tags')).toBeFocused();
});

test('tags offered are only yours and your household\'s, in the tag panel and the Tags list', async ({ page }) => {
  const PARTNER = 'partner@test.invalid';
  const recipes = [
    mine(90, 'My Soup', { tags: ['soup'], ingredients: ['1 onion'] }),
    mine(91, 'Partner Curry', { tags: ['curry'], created_by: PARTNER }),
    mine(92, 'Mom Pie', { tags: ['pie'], created_by: 'mom@test.invalid' }),
  ];
  await setUp(page, { recipes, household: [EMAIL, PARTNER], admin: false });
  await page.goto(`${ORIGIN}/`);

  await page.getByRole('button', { name: /Tags/ }).click();
  await expect(page.locator('.tag-drawer .tag-chip')).toHaveText(['curry', 'soup']);

  await row(page, 'My Soup').getByRole('button', { name: 'Add a tag to My Soup' }).click();
  await expect(picker(page).getByRole('option')).toHaveText(['curry']);
  // Typing someone else's tag offers to make it, rather than suggesting theirs.
  await picker(page).getByLabel('Search tags').fill('pi');
  await expect(picker(page).getByRole('option')).toHaveText(['Create “pi”']);
});

// ---- worked out without pressing Calculate ----

test('recipe page: one that can\'t be worked out is tried once per version, and Calculate is still offered', async ({ page }) => {
  const chili = fresh(NO_MACROS);
  const calls = await setUp(page, { recipes: [chili], estimate: { error: 'The estimator is busy right now — please try again in a moment.' } });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  await expect(nutritionBox(page).locator('.calc-error')).toContainText('busy');
  await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeEnabled();
  expect(calls.estimates).toHaveLength(1);
  // Opened again unchanged: not tried again on its own.
  await page.reload();
  await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeEnabled();
  await page.waitForTimeout(500);
  expect(calls.estimates).toHaveLength(1);
  // Edited since (a new version): tried again.
  chili.updated_at = '2026-12-28T12:00:00Z';
  await page.reload();
  await expect.poll(() => calls.estimates.length).toBe(2);
});

test('recipe page: nothing is worked out on its own for a recipe you can\'t change, or one without lines', async ({ page }) => {
  const calls = await setUp(page, { recipes: [fresh(THEIRS), fresh(NO_INGREDIENTS)], estimate: ESTIMATE, admin: false });
  await page.goto(`${ORIGIN}/recipe.html?id=53`);
  await expect(page.locator('h1')).toContainText('Someone Else Soup');
  await page.goto(`${ORIGIN}/recipe.html?id=52`);
  await expect(page.locator('h1')).toContainText('Mystery Dish');
  await page.waitForTimeout(500);
  expect(calls.estimates).toEqual([]);
});

test('recipe page: numbers cleared by hand (source manual) are left for the person', async ({ page }) => {
  const calls = await setUp(page, { recipes: [{ ...fresh(NO_MACROS), nutrition_source: 'manual' }], estimate: ESTIMATE });
  await page.goto(`${ORIGIN}/recipe.html?id=50`);
  await expect(page.getByRole('button', { name: /Calculate nutrition/ })).toBeEnabled();
  await page.waitForTimeout(500);
  expect(calls.estimates).toEqual([]);
});

test('recipe page: it waits to know who you are, so an admin\'s slow check still works it out', async ({ page }) => {
  const calls = await setUp(page, { recipes: [fresh(THEIRS)], estimate: ESTIMATE });
  await page.route('**/rest/v1/rpc/is_admin', async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.fulfill({ status: 200, contentType: 'application/json', body: 'true' });
  });
  await page.goto(`${ORIGIN}/recipe.html?id=53`);
  await expect.poll(() => calls.estimates.length, { timeout: 8000 }).toBe(1);
  expect(calls.estimates[0]).toMatchObject({ recipe_id: 53, save: true });
});
