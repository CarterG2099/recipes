/**
 * Calculate working nutrition out from the ingredients (estimate-nutrition's
 * lookup.js): Plates' own workOut, on the food data Plates keeps, with foods
 * nobody has kept looked up through lookup-usda, and only what is still not
 * worked out left to the AI. Runs the test copy of Plates' measures.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as m from './helpers/measures.js';

const { workOut, ingredientLookup, referenceLoader } = await import('../supabase/functions/estimate-nutrition/lookup.js');
const { estimateColumns } = await import('../supabase/functions/estimate-nutrition/save.js');

const RECIPE = {
  id: 9,
  title: 'Turkey Chili',
  ingredients: ['2 lb ground turkey', '1 can black beans, drained', '1 package taco seasoning', 'salt to taste', '2 lb ground turkey'],
  ingredient_items: [
    { qty: 2, unit: 'lb', size: null, name: 'ground turkey' },
    { qty: 1, unit: 'can', size: null, name: 'black beans' },
    { qty: 1, unit: 'package', size: null, name: 'taco seasoning' },
    { qty: null, unit: null, size: null, name: 'salt' },
    { qty: 2, unit: 'lb', size: null, name: 'ground turkey' },
  ],
};

const per100 = (calories, protein_g, carbs_g, fat_g, fiber_g = null, sodium_mg = null) => ({ calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg });
const TURKEY = { name: 'Turkey, ground, raw', source: 'usda', per100: per100(150, 19.7, 0, 8.3, null, 58) };
const BEANS = { name: 'Black Beans (Canned)', source: 'fatsecret', per100: per100(91, 6, 16, 0.3, 7, 384) };
// Ground turkey's nutrition is already kept by the household.
const KEPT = [{ ingredient_key: 'ground turkey', per100: TURKEY.per100, usda_name: TURKEY.name, source: 'usda', updated_at: '2026-11-01' }];
const AI_LINE = () => ({ calories: 30, protein_g: 0, carbs_g: 4, fat_g: 0, fiber_g: 0, sodium_mg: 1000 });

function deps(found, { nutrition = KEPT, measures = [], ai = (texts) => texts.map(AI_LINE) } = {}) {
  const log = { looked: [], asked: [] };
  return {
    log,
    m,
    reference: async () => ({ nutrition, measures }),
    lookUp: async (k) => { log.looked.push(k); return found[k] ?? null; },
    estimateLines: async (texts) => { log.asked.push(texts); return ai(texts); },
  };
}

test('kept nutrition is used, other foods are looked up once, and only what is still not worked out goes to the AI', async () => {
  const d = deps({ 'canned black beans': BEANS });
  const out = await workOut(RECIPE, 6, d);
  assert.deepEqual(d.log.looked, ['canned black beans'], 'turkey is kept already; the package can\'t be weighed; salt has no amount');
  assert.deepEqual(d.log.asked, [['1 package taco seasoning']], 'the AI is given the line as written');
  assert.deepEqual(out.lines.map((l) => [l.i, l.how, l.grams, l.match]), [
    [0, 'usda', 907, 'Turkey, ground, raw'],
    [1, 'fatsecret', 425, 'Black Beans (Canned)'],
    [2, 'ai', null, null],
    [3, 'none', null, null],
    [4, 'usda', 907, 'Turkey, ground, raw'],
  ]);
  assert.equal(out.source, 'lookup');
});

test('the totals are Plates\' add-up of the lines it worked out plus the AI\'s lines, per serving, rounded as Plates does', async () => {
  const out = await workOut(RECIPE, 7, deps({ 'canned black beans': BEANS }));
  const turkey = 2 * 2 * 453.592 / 100;    // two lines of 2 lb, in hundreds of grams
  const beans = 4.25;                       // a can, 425 g
  const r1 = (n) => Math.round(n * 10) / 10;
  assert.equal(out.perServing.calories, Math.round((Math.round(turkey * 150 + beans * 91) + 30) / 7));
  assert.equal(out.perServing.protein_g, r1((r1(turkey * 19.7 + beans * 6) + 0) / 7));
  assert.equal(out.perServing.fiber_g, null, 'a figure a match leaves out makes it unknown, as in Plates');
  assert.equal(out.perServing.sodium_mg, Math.round((Math.round(turkey * 58 + beans * 384) + 1000) / 7));
  assert.deepEqual(Object.keys(out.perServing), m.FIGURES);
});

test('a weight Plates has learned lets a line be weighed instead of guessed', async () => {
  const measures = [{ ingredient_key: 'taco seasoning', unit: 'package', grams: 28, updated_at: '2026-11-01' }];
  const seasoning = { name: 'Taco seasoning', source: 'usda', per100: per100(300, 6, 60, 3, 10, 7000) };
  const d = deps({ 'canned black beans': BEANS, 'taco seasoning': seasoning }, { measures });
  const out = await workOut(RECIPE, 6, d);
  assert.deepEqual(d.log.asked, []);
  assert.deepEqual(out.lines[2], { i: 2, text: '1 package taco seasoning', how: 'usda', grams: 28, match: 'Taco seasoning' });
  assert.equal(out.source, 'ingredients');
});

test('a figure the AI leaves out is unknown, not zero', async () => {
  const d = deps({ 'canned black beans': BEANS }, { ai: (texts) => texts.map(() => ({ ...AI_LINE(), protein_g: null })) });
  const out = await workOut(RECIPE, 6, d);
  assert.equal(out.perServing.protein_g, null);
  assert.equal(typeof out.perServing.calories, 'number');
});

test('a line with no amount counts as nothing, and isn\'t sent to the AI', async () => {
  const recipe = { ingredients: ['salt to taste', '1 cup rice'], ingredient_items: [{ qty: null, unit: null, name: 'salt' }, { qty: 1, unit: 'package', name: 'rice' }] };
  const d = deps({});
  const out = await workOut(recipe, 4, d);
  assert.deepEqual(d.log.asked, [['1 cup rice']]);
  assert.deepEqual(d.log.looked, []);
  assert.deepEqual(out.lines.map((l) => l.how), ['none', 'ai']);
});

test('a recipe with no amounts at all is left for the caller to estimate whole, not saved blank', async () => {
  const recipe = { ingredients: ['salt to taste', 'olive oil'], ingredient_items: [{ qty: null, unit: null, name: 'salt' }, { qty: null, unit: null, name: 'olive oil' }] };
  const d = deps({});
  assert.equal(await workOut(recipe, 4, d), null);
  assert.deepEqual(d.log.asked, []);
});

test('a line the parser couldn\'t name goes to the AI whole; headings and blanks don\'t', async () => {
  const recipe = { ...RECIPE, ingredients: [...RECIPE.ingredients, '1,5 kg potatoes', 'For the topping:', ' '], ingredient_items: [...RECIPE.ingredient_items, null, null, null] };
  const d = deps({ 'canned black beans': BEANS });
  const out = await workOut(recipe, 6, d);
  assert.deepEqual(d.log.asked, [['1 package taco seasoning', '1,5 kg potatoes']]);
  assert.deepEqual(out.lines.map((l) => [l.i, l.how]).slice(-1), [[5, 'ai']]);
  assert.equal(out.source, 'lookup');
});

test('an AI answer with too few or too many rows fails rather than counting lines as nothing', async () => {
  await assert.rejects(workOut(RECIPE, 6, deps({ 'canned black beans': BEANS }, { ai: () => [] })), /answered for 0 of 1 lines/);
  await assert.rejects(workOut(RECIPE, 6, deps({ 'canned black beans': BEANS }, { ai: () => [AI_LINE(), AI_LINE()] })), /2 of 1/);
});

test('a figure below zero, or servings that aren\'t a positive number, give no figure', async () => {
  const neg = await workOut(RECIPE, 6, deps({ 'canned black beans': BEANS }, { ai: () => [{ ...AI_LINE(), calories: -500 }] }));
  assert.equal(neg.perServing.calories, null);
  assert.notEqual(neg.perServing.protein_g, null);
  for (const servings of [-2, 1e-320]) {
    const out = await workOut(RECIPE, servings, deps({ 'canned black beans': BEANS }));
    assert.equal(out.perServing.calories, null, String(servings));
  }
});

test('a lookup that fails, or finds a food without figures, leaves that food to the AI', async () => {
  const d = deps({});
  d.lookUp = async () => { throw new Error('down'); };
  const out = await workOut(RECIPE, 6, d);
  assert.deepEqual(d.log.asked, [['1 can black beans, drained', '1 package taco seasoning']]);
  assert.notEqual(out.perServing.calories, null);
  const d2 = deps({ 'canned black beans': { name: 'Beans', source: 'usda', per100: null } });
  const out2 = await workOut(RECIPE, 6, d2);
  assert.deepEqual(d2.log.asked, [['1 can black beans, drained', '1 package taco seasoning']]);
  assert.notEqual(out2.perServing.calories, null);
});

test('nothing found: every counted line is the AI\'s, and labelled so', async () => {
  const d = deps({}, { nutrition: [] });
  const out = await workOut(RECIPE, 6, d);
  assert.deepEqual(d.log.asked, [['2 lb ground turkey', '1 can black beans, drained', '1 package taco seasoning', '2 lb ground turkey']]);
  assert.equal(out.source, 'gemini');
  assert.equal(out.perServing.calories, Math.round(120 / 6));
});

test('a recipe whose lines were never read is left for the caller to estimate whole', async () => {
  assert.equal(await workOut({ ...RECIPE, ingredient_items: null }, 6, deps({})), null);
  assert.equal(await workOut({ ...RECIPE, ingredient_items: [] }, 6, deps({})), null);
});

test('an AI failure fails the calculation rather than saving partial numbers', async () => {
  const d = deps({}, { ai: () => { throw new Error('The estimator is busy right now'); } });
  await assert.rejects(workOut(RECIPE, 6, d), /busy/);
});

test('a line with no text of its own is given to the AI by name', async () => {
  const d = deps({});
  await workOut({ ingredients: [], ingredient_items: [{ qty: 1, unit: 'package', name: 'taco seasoning' }] }, 1, d);
  assert.deepEqual(d.log.asked, [['taco seasoning']]);
});

test('the reference is asked for as the caller; when it can\'t be had, there is none', async () => {
  const calls = [];
  const body = { nutrition: KEPT, measures: [{ ingredient_key: 'x', unit: 'cup', grams: 1 }], products: [] };
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => body }; };
  const load = referenceLoader({ fetchFn, url: 'https://x.supabase.co/functions/v1/lookup-usda', authorization: 'Bearer me', apikey: 'anon' });
  assert.deepEqual(await load(), { nutrition: body.nutrition, measures: body.measures });
  assert.equal(calls[0].init.headers.Authorization, 'Bearer me');
  assert.deepEqual(JSON.parse(calls[0].init.body), { mode: 'reference' });
  const refused = referenceLoader({ fetchFn: async () => ({ ok: false, status: 403 }), url: 'u', authorization: 'a', apikey: 'k' });
  assert.deepEqual(await refused(), { nutrition: [], measures: [] });
  const offline = referenceLoader({ fetchFn: async () => { throw new Error('down'); }, url: 'u', authorization: 'a', apikey: 'k' });
  assert.deepEqual(await offline(), { nutrition: [], measures: [] });
});

// ---- asking lookup-usda ---------------------------------------------------------

test('a lookup asks lookup-usda as the caller, in ingredient mode with FatSecret as the backup, and takes its best match', async () => {
  const calls = [];
  const fetchFn = async (url, init) => { calls.push({ url, init }); return { ok: true, json: async () => ({ results: [BEANS, TURKEY] }) }; };
  const lookUp = ingredientLookup({ fetchFn, url: 'https://x.supabase.co/functions/v1/lookup-usda', authorization: 'Bearer me', apikey: 'anon' });
  assert.equal(await lookUp('canned black beans'), BEANS);
  assert.equal(calls[0].url, 'https://x.supabase.co/functions/v1/lookup-usda');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer me');
  assert.equal(calls[0].init.headers.apikey, 'anon');
  assert.deepEqual(JSON.parse(calls[0].init.body), { mode: 'ingredient', query: 'canned black beans', fatsecret: true });
});

test('no match, a refusal or no network is no lookup, never a failure', async () => {
  const answer = (res) => ingredientLookup({ fetchFn: async () => res, url: 'u', authorization: 'a', apikey: 'k' });
  assert.equal(await answer({ ok: true, json: async () => ({ results: [] }) })('x'), null);
  assert.equal(await answer({ ok: false, status: 403, json: async () => ({ error: 'Not a Plates member.' }) })('x'), null);
  const offline = ingredientLookup({ fetchFn: async () => { throw new Error('down'); }, url: 'u', authorization: 'a', apikey: 'k' });
  assert.equal(await offline('x'), null);
});

// ---- saved as -------------------------------------------------------------------

test('the saved source is the calculation\'s, or the AI\'s when it doesn\'t say', () => {
  const draft = { servings_count: 6, per_serving: { calories: 400 } };
  assert.equal(estimateColumns({ ...draft, source: 'lookup' }).nutrition_source, 'lookup');
  assert.equal(estimateColumns({ ...draft, source: 'ingredients' }).nutrition_source, 'ingredients');
  assert.equal(estimateColumns(draft).nutrition_source, 'gemini');
});

// ---- the rest of the label and one serving's weight --------------------------

const SEASONING = { name: 'Taco seasoning', source: 'usda', per100: { ...per100(300, 6, 60, 3, 10, 7000), saturated_fat_g: 0.5, calcium_mg: 200 } };
const FULL = { 'canned black beans': { ...BEANS, per100: { ...BEANS.per100, saturated_fat_g: 0.1, calcium_mg: 30 } }, 'taco seasoning': SEASONING };
const FULL_KEPT = [{ ...KEPT[0], per100: { ...TURKEY.per100, saturated_fat_g: 2.3, calcium_mg: 20 } }];
const WEIGHED = [{ ingredient_key: 'taco seasoning', unit: 'package', grams: 28, updated_at: '2026-11-01' }];

test('every line worked out: the rest of the label and one serving\'s weight come from Plates\' add-up', async () => {
  const out = await workOut(RECIPE, 6, deps(FULL, { nutrition: FULL_KEPT, measures: WEIGHED }));
  assert.equal(out.source, 'ingredients');
  const grams = 2 * (2 * 453.592) + 425 + 28;   // both turkey lines, a can, a package; salt counts as nothing
  assert.equal(out.servingGrams, Math.round(grams / 6));
  const r1 = (n) => Math.round(n * 10) / 10;
  assert.equal(out.label.saturated_fat_g, r1((2 * 2 * 453.592 / 100 * 2.3 + 4.25 * 0.1 + 0.28 * 0.5) / 6));
  assert.equal(out.label.calcium_mg, Math.round((2 * 2 * 453.592 / 100 * 20 + 4.25 * 30 + 0.28 * 200) / 6));
  assert.equal(out.label.sugars_g, null, 'a figure no food reported is unknown, not zero');
  assert.deepEqual(Object.keys(out.label), m.LABEL_FIGURES);
});

test('any line left to the AI: no rest of the label and no serving weight, rather than short ones', async () => {
  const out = await workOut(RECIPE, 6, deps({ 'canned black beans': FULL['canned black beans'] }, { nutrition: FULL_KEPT }));
  assert.equal(out.source, 'lookup');
  assert.equal(out.label, null);
  assert.equal(out.servingGrams, null);
});

test('the rest of the label and the serving weight are saved with the numbers', async () => {
  const out = await workOut(RECIPE, 6, deps(FULL, { nutrition: FULL_KEPT, measures: WEIGHED }));
  const cols = estimateColumns({ servings_count: 6, per_serving: out.perServing, serving_grams: out.servingGrams, label_nutrients: out.label, source: out.source });
  assert.equal(cols.serving_grams, out.servingGrams);
  assert.deepEqual(cols.label_nutrients, out.label);
});
