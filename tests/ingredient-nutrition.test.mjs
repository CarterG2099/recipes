/**
 * Numbers added up from the ingredients: Plates works them out with USDA's
 * figures and writes them onto the recipe (nutrition_source 'ingredients').
 * Here: they're labelled as such, the AI estimate isn't offered over them
 * (Plates would put them back), and changing a number by hand makes it yours.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fakeSupabase } from './helpers/fake-supabase.mjs';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.window = {
  supabase: { createClient: () => fakeSupabase() },
  location: { search: '?id=38', href: '' },
  Alpine: { store: () => ({ showToast() {} }) },
  addEventListener() {},
};
globalThis.Alpine = window.Alpine;
globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
await import('../docs/js/pages/recipe.js');
await import('../docs/js/pages/edit.js');

const FIGURES = { servings_count: 6, calories: 412, protein_g: 48.3, carbs_g: 25.1, fat_g: 8.2, fiber_g: 6.4, sodium_mg: 310 };

test('the recipe page says where the numbers came from', () => {
  const page = window.recipePage();
  const note = (source) => { page.recipe = { ...FIGURES, nutrition_source: source }; return page.nutritionNote; };
  assert.equal(note('ingredients'), 'per serving, 6 servings · added up from the ingredients');
  assert.equal(note('gemini'), 'per serving, 6 servings · estimated by AI');
  assert.equal(note('manual'), 'per serving, 6 servings · entered by hand');
  assert.equal(note('lookup'), 'per serving, 6 servings · looked up from the ingredients, some estimated by AI');
  assert.equal(note(null), 'per serving, 6 servings');
});

test('the edit page labels them, and keeps them as worked out when they aren\'t touched', () => {
  const page = window.editPage();
  Object.assign(page.form, FIGURES, { nutrition_source: 'ingredients', title: 'Chili' });
  page._nutritionBefore = { ...FIGURES };
  assert.equal(page.nutritionSourceLabel, 'Added up from the ingredients — updates when they change');
  assert.equal(page._nutritionPayload().nutrition_source, 'ingredients', 'an edit to the ingredients keeps them Plates\'s to update');
  page.form.calories = 450;
  assert.equal(page._nutritionPayload().nutrition_source, 'manual', 'a number changed by hand is yours, and Plates leaves it');
});

test('Calculate\'s looked-up numbers are labelled on the edit page, and stay so when untouched', () => {
  const page = window.editPage();
  Object.assign(page.form, FIGURES, { nutrition_source: 'lookup', title: 'Chili' });
  page._nutritionBefore = { ...FIGURES };
  assert.equal(page.nutritionSourceLabel, 'Looked up from the ingredients, some estimated by AI — check before trusting');
  assert.equal(page._nutritionPayload().nutrition_source, 'lookup');
  page.form.protein_g = 50;
  assert.equal(page._nutritionPayload().nutrition_source, 'manual');
});

test('the AI estimate isn\'t offered over worked-out numbers; the database allows the new source', async () => {
  const html = await readFile(new URL('../docs/edit.html', import.meta.url), 'utf8');
  assert.match(html, /@click="estimateNutrition\(\)"[^>]*x-show="form\.nutrition_source !== 'ingredients'"/);
  const sql = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.match(sql, /add constraint recipes_nutrition_source_check\s+check \(nutrition_source is null or nutrition_source in \('gemini', 'manual', 'ingredients', 'lookup'\)\)/);
});
