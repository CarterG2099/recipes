/**
 * The browse list's macro line, macro bar and plant chips. Supabase is faked
 * (see fakes.mjs).
 */
import { test, expect } from '@playwright/test';
import { setUp, ORIGIN, SAVED, EMAIL } from './fakes.mjs';

const CHILI = {
  ...SAVED, id: 38, title: 'High-Protein White Chicken Chili', created_by: EMAIL,
  calories: 463, protein_g: 68, carbs_g: 28, fat_g: 7,
  ingredients: [
    '3 lb boneless skinless chicken breast', '2 cans (15 oz) great northern beans, drained and rinsed',
    '1 onion, diced', '2 poblano peppers (or green bell peppers), diced', '1 cup frozen corn',
    '2 cans (4 oz) diced green chiles', '4 cloves garlic, minced', '1 tsp chili powder', '1 tsp lemon pepper', '1 lime, juiced',
  ],
};
const PLAIN = { ...SAVED, id: 31, title: 'Plain Chicken', created_by: EMAIL, ingredients: ['2 lb chicken breast', '1 tsp salt'] };

const row = (page, title) => page.locator('.recipe-row', { hasText: title });

test('browse: a recipe with nutrition shows calories, each macro in grams and %, and a matching bar', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'White Chicken Chili');
  await expect(r.locator('.macro-line')).toHaveText(/463 cal\s+68g P 59%\s+28g C 24%\s+7g F 14%/);
  const widths = await r.locator('.macro-bar > span').evaluateAll((spans) => spans.map((s) => s.style.width));
  expect(widths).toEqual(['59%', '24%', '14%']);
  await expect(r.locator('.macro-bar')).toHaveAttribute('aria-label', 'Protein 59%, carbs 24%, fat 14% of calories');
});

test('browse: plant chips count each kind, and seasonings are not counted', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const chips = row(page, 'White Chicken Chili').locator('.plant-chip');
  await expect(chips).toHaveText(['🌱 7 plants', '🥬 5 veg', '🍎 1 fruit', '🫘 1 legume']);
  await expect(row(page, 'White Chicken Chili').locator('.row-plants'))
    .toHaveAttribute('title', /onion/);
});

const timed = (id, title, prep, cook, protein) => ({
  ...SAVED, id, title, created_by: EMAIL, prep_time_minutes: prep, cook_time_minutes: cook,
  calories: 400, protein_g: protein, carbs_g: 30, fat_g: 8, ingredients: [],
});
const FILTERABLE = [
  timed(1, 'Quick Salad', 10, 0, 20),          // 10 min, 20%
  timed(2, 'Stir Fry', 20, 25, 45),             // 45 min, 45%
  timed(3, 'Crockpot Chili', 20, 390, 55),      // 410 min, 55%
  timed(4, 'Roast', 40, 70, 26),                // 110 min, 26%
];
const titles = (page) => page.locator('.recipe-row .row-title > span:nth-child(2)');

test('browse: filters for total time, prep time and protein, with a count and Clear', async ({ page }) => {
  await setUp(page, { recipes: FILTERABLE });
  await page.goto(`${ORIGIN}/`);
  await expect(titles(page)).toHaveCount(4);
  const filters = page.getByRole('button', { name: /Filters/ });
  await expect(page.locator('#browse-filters')).toBeHidden();
  await filters.click();

  const group = (name) => page.getByRole('group', { name });
  // Nothing is on to start: no count, and "Any" is picked in every group.
  await expect(filters.locator('.chip-count')).toBeHidden();
  for (const name of ['Total time', 'Hands-on time', 'Protein']) {
    await expect(group(name).getByRole('button', { name: 'Any' })).toHaveClass(/active/);
  }

  await group('Total time').getByRole('button', { name: 'Slow cook (2 hr+)' }).click();
  await expect(titles(page)).toHaveText(['Crockpot Chili']);
  // Each row's own time line still works with a time filter on.
  await expect(page.locator('.recipe-row .row-meta')).toHaveText('6 hr 50 min');
  await expect(filters).toContainText('1');

  await group('Total time').getByRole('button', { name: 'Any' }).click();
  await group('Hands-on time').getByRole('button', { name: 'Under 30 min' }).click();
  await expect(titles(page)).toHaveText(['Quick Salad', 'Stir Fry', 'Crockpot Chili']);

  await group('Protein').getByRole('button', { name: '40%+' }).click();
  await expect(titles(page)).toHaveText(['Stir Fry', 'Crockpot Chili']);
  await expect(filters).toContainText('2');

  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(titles(page)).toHaveCount(4);
  await expect(filters.locator('.chip-count')).toBeHidden();
  // Under an hour in minutes, longer in hours.
  await expect(page.locator('.recipe-row .row-meta')).toHaveText(['10 min', '45 min', '6 hr 50 min', '1 hr 50 min']);
});

test('browse: sort by most protein %', async ({ page }) => {
  await setUp(page, { recipes: FILTERABLE });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.getByRole('group', { name: 'Sort by' }).getByRole('button', { name: 'Most protein %' }).click();
  await expect(page.getByRole('button', { name: /Filters/ })).toContainText('1');
  await expect(titles(page)).toHaveText(['Crockpot Chili', 'Stir Fry', 'Roast', 'Quick Salad']);
});

test('browse: calories and plants filters, and "-word" in search leaves recipes out', async ({ page }) => {
  // CHILI: 463 cal, 7 plants, has lime. PLAIN: no nutrition, no plants.
  const LIGHT = { ...PLAIN, id: 32, title: 'Light Soup', calories: 320, protein_g: 30, carbs_g: 30, fat_g: 8,
    ingredients: ['1 onion', '2 carrots', '2 celery stalks', '1 zucchini', '1 can white beans', '8 oz mushrooms'] };
  await setUp(page, { recipes: [CHILI, PLAIN, LIGHT] });
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('button', { name: /Filters/ }).click();
  const group = (name) => page.getByRole('group', { name });

  await group('Calories per serving').getByRole('button', { name: '400–500' }).click();
  await expect(titles(page)).toHaveText(['High-Protein White Chicken Chili']);
  await group('Calories per serving').getByRole('button', { name: 'Under 400' }).click();
  await expect(titles(page)).toHaveText(['Light Soup']);
  await group('Calories per serving').getByRole('button', { name: 'Any' }).click();

  await group('Plants').getByRole('button', { name: '5+' }).click();
  await expect(titles(page)).toHaveText(['High-Protein White Chicken Chili', 'Light Soup']);
  await expect(page.getByRole('button', { name: /Filters/ })).toContainText('1');
  await page.getByRole('button', { name: 'Clear filters' }).click();

  await page.fill('input[type=search]', '-mushroom');
  await expect(titles(page)).toHaveText(['High-Protein White Chicken Chili', 'Plain Chicken']);
  await page.fill('input[type=search]', 'chicken -lime');
  await expect(titles(page)).toHaveText(['Plain Chicken']);
});

test('browse: potential recipes are hidden, with a note that shows them', async ({ page }) => {
  const TRYING = { ...PLAIN, id: 33, title: 'Trying This Chili', tags: ['potential', 'chili'] };
  const TRYING2 = { ...PLAIN, id: 34, title: 'Trying This Soup', tags: ['potential'] };
  await setUp(page, { recipes: [CHILI, PLAIN, TRYING, TRYING2] });
  await page.goto(`${ORIGIN}/`);
  await expect(titles(page)).toHaveText(['High-Protein White Chicken Chili', 'Plain Chicken']);
  await expect(page.locator('.potential-note')).toContainText('2 potential recipes are hidden.');

  await page.getByRole('button', { name: 'Show them' }).click();
  await expect(titles(page)).toHaveText(['Trying This Chili', 'Trying This Soup']);
  await expect(page.locator('.tag-chip', { hasText: 'potential' })).toHaveClass(/active/);
  await expect(page.locator('.potential-note')).toBeHidden();

  await page.getByRole('button', { name: /Tags/ }).click();
  await page.locator('.tag-chip', { hasText: 'potential' }).click();
  await expect(titles(page)).toHaveCount(2);
  await expect(page.locator('.potential-note')).toBeVisible();

  // A search finds them without the tag, and the note goes.
  await page.getByLabel('Search recipes').fill('soup');
  await expect(titles(page)).toHaveText(['Trying This Soup']);
  await expect(page.locator('.potential-note')).toBeHidden();
});

test('browse: tags fold away behind a Tags button; Mine, Others and Favorites stay out', async ({ page }) => {
  const SOUP = { ...PLAIN, id: 35, title: 'Bean Soup', tags: ['soup'] };
  await setUp(page, { recipes: [CHILI, PLAIN, { ...CHILI, id: 39, title: 'Other Chili', tags: ['chili'] }, SOUP] });
  await page.goto(`${ORIGIN}/`);
  for (const name of ['Mine', 'Others', '⭐ Favorites']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  const toggle = page.getByRole('button', { name: /Tags/ });
  const soup = page.locator('.tag-chip', { hasText: 'soup' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(soup).toBeHidden();

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await soup.click();
  await expect(titles(page)).toHaveText(['Bean Soup']);

  // Folded up again, the button still shows a tag is on.
  await toggle.click();
  await expect(soup).toBeHidden();
  await expect(toggle.locator('.chip-count')).toHaveText('1');
  await expect(toggle).toHaveClass(/active/);
  await expect(titles(page)).toHaveText(['Bean Soup']);
});

test('browse: no macro line without nutrition, and no plant chips without plants', async ({ page }) => {
  await setUp(page, { recipes: [CHILI, PLAIN] });
  await page.goto(`${ORIGIN}/`);
  const r = row(page, 'Plain Chicken');
  await expect(r.locator('.row-title')).toBeVisible();
  await expect(r.locator('.row-macros')).toBeHidden();
  await expect(r.locator('.row-plants')).toBeHidden();
});

const RECIPES = [
  { ...SAVED, id: 51, title: 'Beef Stew', created_by: EMAIL, ingredients: ['1 lb beef'], instructions: ['Finish with lemon.'], tags: [] },
  { ...SAVED, id: 52, title: 'Garlic Chicken', created_by: EMAIL, ingredients: ['2 tbsp lemon juice'], instructions: [], tags: [] },
  { ...SAVED, id: 53, title: 'Lemon Bars', created_by: EMAIL, ingredients: ['1 cup sugar'], instructions: [], tags: [] },
  { ...SAVED, id: 54, title: 'Chicken Soup', created_by: EMAIL, ingredients: ['broth'], instructions: [], tags: [] },
];

test('browse: searching puts title matches first, then ingredients, then steps', async ({ page }) => {
  await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/`);
  await page.getByLabel('Search recipes').fill('lemon');
  await expect(titles(page)).toHaveText(['Lemon Bars', 'Garlic Chicken', 'Beef Stew']);
});

test('browse: the 3 recipes opened last are at the top, newest first, until searching', async ({ page }) => {
  await setUp(page, { recipes: RECIPES });
  await page.goto(`${ORIGIN}/`);
  await expect(page.locator('.recent')).toBeHidden();
  for (const id of [51, 52, 53, 54, 52]) {
    await page.goto(`${ORIGIN}/recipe.html?id=${id}`);
    await expect(page.locator('h1')).toHaveText(RECIPES.find((r) => r.id === id).title);
  }
  await page.goto(`${ORIGIN}/`);
  const recent = page.locator('.recent-card .recent-name');
  await expect(recent).toHaveText(['Garlic Chicken', 'Chicken Soup', 'Lemon Bars']);
  await expect(page.locator('.recent-card').first()).toHaveAttribute('href', '/recipe.html?id=52');
  await expect(titles(page)).toHaveCount(4);
  await page.getByLabel('Search recipes').fill('soup');
  await expect(page.locator('.recent')).toBeHidden();
  await page.getByLabel('Search recipes').fill('');
  await expect(recent).toHaveCount(3);
  await page.locator('.recent-card').first().click();
  await expect(page).toHaveURL(/recipe\.html\?id=52/);
});
