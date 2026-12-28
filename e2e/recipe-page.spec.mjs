/**
 * The recipe page's layout: times in hours, one nutrition and notes panel,
 * icon buttons beside the title, tapping an amount to switch its units, and
 * Cook mode keeping the screen on. Supabase is faked (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const CHILI = {
  ...SAVED, id: 31, title: 'White Chicken Chili', created_by: EMAIL,
  prep_time_minutes: 20, cook_time_minutes: 390, servings_count: 6, nutrition_source: 'manual',
  calories: 448, protein_g: 64, carbs_g: 29, fat_g: 7, notes: 'Freezes up to 3 months.',
  ingredients: ['3 cups chicken broth', '3 lb chicken breast', '3 eggs'],
  instructions: ['Add everything.', 'Cook on low.'],
};

test('recipe page: times over an hour read in hours', async ({ page }) => {
  await setUp(page, { recipes: [CHILI] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-meta > span:visible')).toHaveText(['Hands-on 20 min', 'Cook 6½ hr', 'Total 6 hr 50 min']);
});

test('recipe page: nutrition is a card that folds out to the macros, and the note sits below', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, sodium_mg: 812 }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const head = page.getByRole('button', { name: /448 cal · 64 g protein a serving/ });
  await expect(head).toContainText('per serving, 6 servings · entered by hand');
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  const card = page.locator('.recipe-nutrition');
  await expect(card.locator('.macro-line')).toBeHidden();
  await head.click();
  await expect(head).toHaveAttribute('aria-expanded', 'true');
  await expect(card.locator('.macro-line')).toHaveText(/448 cal\s+64g protein 57%\s+29g carbs 26%\s+7g fat 14%/);
  const widths = await card.locator('.macro-bar > span').evaluateAll((s) => s.map((x) => x.style.width));
  expect(widths).toEqual(['57%', '26%', '14%']);
  await expect(card.locator('.nf-serving')).toHaveText(/Serving size\s*1\/6 of the recipe\s*$/);
  await expect(card.locator('.nf-row')).toHaveText([
    /Total Fat\s*7g\s*9%/, /Sodium\s*812mg\s*35%/, /Total Carbohydrate\s*29g\s*11%/, /Protein\s*64g\s*$/,
  ]);
  await expect(card.locator('.nf-rule')).toBeHidden();
  await head.click();
  await expect(card.locator('.macro-line')).toBeHidden();
  await expect(page.locator('.recipe-note')).toHaveText('Freezes up to 3 months.');
});

test('recipe page: the label shows the serving size and the whole label when Calculate worked every line out', async ({ page }) => {
  const label_nutrients = { saturated_fat_g: 1.2, trans_fat_g: null, cholesterol_mg: 95, sugars_g: 3.1, added_sugars_g: null, calcium_mg: 130, iron_mg: 1.8 };
  await setUp(page, { recipes: [{ ...CHILI, sodium_mg: 812, fiber_g: 6, serving_grams: 415, label_nutrients }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await page.getByRole('button', { name: /448 cal · 64 g protein a serving/ }).click();
  const label = page.locator('.nutrition-label');
  await expect(label.locator('.nf-title')).toHaveText('Nutrition Facts');
  await expect(label.locator('.nf-serving')).toHaveText(/Serving size\s*1\/6 of the recipe \(about 415 g\)/);
  await expect(label.locator('.nf-calories')).toHaveText(/Calories\s*448/);
  await expect(label.locator('.nf-row')).toHaveText([
    /Total Fat\s*7g\s*9%/, /Saturated Fat\s*1.2g\s*6%/, /Cholesterol\s*95mg\s*32%/, /Sodium\s*812mg\s*35%/,
    /Total Carbohydrate\s*29g\s*11%/, /Dietary Fiber\s*6g\s*21%/, /Total Sugars\s*3.1g\s*$/, /Protein\s*64g\s*$/,
    /Calcium\s*130mg\s*10%/, /Iron\s*1.8mg\s*10%/,
  ]);
  await expect(label.locator('.nf-rule')).toBeVisible();
  await expect(label.locator('.nf-sugar-note')).toBeHidden();
});

test('recipe page: an added-sugars line comes with a note on what it counts', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, label_nutrients: { sugars_g: 3, added_sugars_g: 0 } }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await page.getByRole('button', { name: /448 cal · 64 g protein a serving/ }).click();
  const label = page.locator('.nutrition-label');
  await expect(label.locator('.nf-row.nf-in-2')).toHaveText(/Added Sugars\s*0g\s*0%/);
  await expect(label.locator('.nf-sugar-note')).toBeVisible();
  await expect(label.locator('.nf-sugar-note')).toContainText('Added sugars count only what store products list');
});

test('recipe page: a note with no nutrition still shows, alone', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, calories: null, protein_g: null, carbs_g: null, fat_g: null, created_by: 'someone@test.invalid' }], admin: false });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-note')).toBeVisible();
  await expect(page.locator('.recipe-nutrition')).toBeHidden();
});

test('recipe page: Favorite, Share and Edit are icons on the title\'s row', async ({ page }) => {
  await setUp(page, { recipes: [CHILI] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const title = await page.locator('.recipe-detail h1').boundingBox();
  for (const icon of [page.getByRole('button', { name: 'Favorite' }), page.getByRole('button', { name: 'Share' }), page.getByRole('link', { name: 'Edit', exact: true })]) {
    await expect(icon).toBeVisible();
    const box = await icon.boundingBox();
    expect(box.y).toBeLessThan(title.y + title.height);     // beside the title, not below it
    expect(box.x).toBeGreaterThan(title.x + title.width - 1);
    expect(box.width).toBeLessThan(48);
  }
  const fav = page.getByRole('button', { name: 'Favorite' });
  await expect(fav).toHaveAttribute('aria-pressed', 'false');
  await fav.click();
  await expect(fav).toHaveAttribute('aria-pressed', 'true');
});

test('recipe page: tapping the amount switches its units; tapping the rest ticks it off', async ({ page }) => {
  await setUp(page, { recipes: [CHILI] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const rows = page.locator('.ingredient-list.checkable li');
  const amount = (i) => rows.nth(i).locator('.ing-amount');
  await expect(amount(0)).toHaveText('3 cups');
  await expect(amount(2)).toBeHidden();                    // "3 eggs" has nothing to switch
  await expect(page.locator('.unit-swap:visible')).toHaveCount(0);   // no ⇄ buttons on the lines

  await amount(0).click();
  await expect(rows.nth(0)).toHaveText(/^\s*24 fl oz chicken broth/);
  await expect(rows.nth(0)).not.toHaveClass(/checked/);

  await rows.nth(0).getByText('chicken broth').click();
  await expect(rows.nth(0)).toHaveClass(/checked/);
});

test('recipe page: tapping a chopped onion\'s amount shows about how many onions it is', async ({ page }) => {
  await setUp(page, { recipes: [{ ...CHILI, ingredients: ['½ cup yellow onion, finely chopped', '3 eggs'] }] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  const onion = page.locator('.ingredient-list.checkable li').nth(0);
  await expect(onion).toHaveText(/^\s*½ cup yellow onion, finely chopped/);   // as written until tapped
  await expect(onion).not.toContainText('medium');

  await onion.locator('.ing-amount').click();
  await expect(onion).toHaveText(/^\s*2 ¾ oz yellow onion, finely chopped \(~½ medium onion\)/);
  await onion.locator('.ing-amount').click();
  await expect(onion).toHaveText(/^\s*80 g yellow onion, finely chopped \(~½ medium onion\)/);
});

test('recipe page: no Keep screen on button; Cook mode keeps the screen on until Done', async ({ page }) => {
  await page.addInitScript(() => {
    window.__wake = [];
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: {
      request: async () => {
        window.__wake.push('on');
        const lock = { addEventListener() {}, release: async () => { window.__wake.push('off'); } };
        return lock;
      },
    } });
  });
  await setUp(page, { recipes: [CHILI] });
  await page.goto(`${ORIGIN}/recipe.html?id=31`);
  await expect(page.locator('.recipe-detail h1')).toHaveText('White Chicken Chili');
  await expect(page.getByRole('button', { name: /Keep screen on|Screen staying on/ })).toHaveCount(0);

  await page.getByRole('button', { name: /Start cooking/ }).click();
  await expect.poll(() => page.evaluate(() => window.__wake)).toEqual(['on']);
  await page.getByRole('button', { name: /Done/ }).click();
  await expect.poll(() => page.evaluate(() => window.__wake)).toEqual(['on', 'off']);
});

const PESTO = {
  ...SAVED, id: 32, title: 'Creamy Pesto Pasta', created_by: EMAIL, servings_count: 4,
  ingredients: ['Lighter Homemade Pesto:', '2 cups basil leaves', '2 garlic cloves', 'Creamy Pesto Sauce:', '1 cup cottage cheese'],
  ingredient_items: [
    null,
    { qty: 2, unit: 'cup', size: null, name: 'basil leaf', staple: false },
    { qty: 2, unit: 'clove', size: null, name: 'garlic', staple: false },
    null,
    { qty: 1, unit: 'cup', size: null, name: 'cottage cheese', staple: false },
  ],
  instructions: ['Make the pesto.', 'Make the sauce.'],
};

test('recipe page: ingredient sections show as headings, not lines to tick off, scaled or priced', async ({ page }) => {
  await setUp(page, { recipes: [PESTO], prices: [{ id: 1, name: 'Cottage Cheese', size: '24 oz', price: 3.48, ingredient_key: null }] });
  await page.goto(`${ORIGIN}/recipe.html?id=32`);
  const rows = page.locator('.ingredient-list.checkable li');
  await expect(page.getByRole('heading', { level: 4 })).toHaveCount(2);
  await expect(page.getByRole('heading', { level: 4 }).locator('> span:first-child')).toHaveText(['Lighter Homemade Pesto', 'Creamy Pesto Sauce']);
  await expect(rows.nth(0)).toHaveClass(/ing-heading/);
  await expect(rows.nth(1)).not.toHaveClass(/ing-heading/);
  await expect(rows.nth(4).locator('.ing-cost')).toHaveText('~$1.16');
  await expect(rows.nth(0).locator('.ing-cost')).toBeHidden();
  await rows.nth(0).click();
  await expect(rows.nth(0)).not.toHaveClass(/checked/);
  await rows.nth(1).click();
  await expect(rows.nth(1)).toHaveClass(/checked/);
  // Twice the batch: the amounts double, the headings stay as they are.
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(rows.nth(1)).toContainText('4 cups basil leaves');
  await expect(rows.nth(3).locator('> span:first-child')).toHaveText('Creamy Pesto Sauce');

  // The same in Cook mode's ingredient list.
  await page.getByRole('button', { name: /Start cooking/ }).click();
  await page.getByRole('button', { name: /Ingredients/ }).click();
  const sheet = page.locator('.cook-sheet li');
  await expect(sheet.nth(3)).toHaveText('Creamy Pesto Sauce');
  await expect(sheet.nth(3)).toHaveClass(/ing-heading/);
  await sheet.nth(3).click();
  await expect(sheet.nth(3)).not.toHaveClass(/checked/);
});

test('recipe page: a heading with a number in it is still a heading; a line starting with an amount is not', async ({ page }) => {
  await setUp(page, {
    recipes: [{
      ...PESTO,
      ingredients: ['For the 9x13 pan:', '1 cup cottage cheese', 'Topping (makes ½ cup):', '¾ cup water, mixed with:'],
      ingredient_items: [null, PESTO.ingredient_items[4], null, { qty: 0.75, unit: 'cup', size: null, name: 'water', staple: true }],
    }],
    prices: [{ id: 1, name: 'Cottage Cheese', size: '24 oz', price: 3.48, ingredient_key: null }],
  });
  await page.goto(`${ORIGIN}/recipe.html?id=32`);
  const rows = page.locator('.ingredient-list.checkable li');
  await expect(page.getByRole('heading', { level: 4 }).locator('> span:first-child')).toHaveText(['For the 9x13 pan', 'Topping (makes ½ cup)']);
  await expect(rows.nth(1).locator('.ing-cost')).toHaveText('~$1.16');
  await expect(rows.nth(0).locator('.ing-cost')).toBeHidden();
  await rows.nth(0).click();
  await expect(rows.nth(0)).not.toHaveClass(/checked/);
  await rows.nth(3).click();
  await expect(rows.nth(3)).toHaveClass(/checked/);
});

test('recipe page: a Plates tick that an edit has moved onto a heading is dropped', async ({ page }) => {
  await setUp(page, { recipes: [PESTO] });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
  const run = { id: 'run1', recipe_id: 32, times: 1, lines: [{ i: 0, done: true }, { i: 1, done: true }], extras: [], food_id: null, updated_at: new Date().toISOString() };
  await page.route('**/rest/v1/rpc/is_member', (r) => r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: 'true' }));
  await page.route('**/rest/v1/cook_runs**', (r) => (r.request().method() === 'OPTIONS'
    ? r.fulfill({ status: 200, headers: cors, body: '' })
    : r.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(r.request().method() === 'GET' ? [run] : null) })));
  await page.goto(`${ORIGIN}/recipe.html?id=32`);
  const rows = page.locator('.ingredient-list.checkable li');
  await expect(rows.nth(2)).toBeVisible();
  await expect(rows.nth(1)).toHaveClass(/checked/);
  await expect(rows.nth(0)).not.toHaveClass(/checked/);
});
