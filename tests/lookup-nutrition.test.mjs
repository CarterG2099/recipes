/**
 * Calculate working nutrition out from the ingredients (estimate-nutrition's
 * lookup.js): each line weighed and looked up through Plates' lookup-usda,
 * USDA then FatSecret, with only what neither finds left to the AI.
 *
 * Plates' measures.js is stood in for by fakes with its shapes: nutritionLines
 * gives { i, name, key, nutritionKey, qty, unit }, gramsOf gives { grams },
 * { need } or { grams: null }.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { workOut, ingredientLookup, FIGURES } = await import('../supabase/functions/estimate-nutrition/lookup.js');
const { estimateColumns } = await import('../supabase/functions/estimate-nutrition/save.js');

const RECIPE = {
  id: 9,
  title: 'Turkey Chili',
  ingredients: ['2 lb ground turkey', '1 can black beans, drained', '1 package taco seasoning', 'salt to taste', '2 lb ground turkey'],
  ingredient_items: [
    { qty: 2, unit: 'lb', name: 'ground turkey' },
    { qty: 1, unit: 'can', name: 'black beans' },
    { qty: 1, unit: 'package', name: 'taco seasoning' },
    { qty: null, unit: null, name: 'salt' },
    { qty: 2, unit: 'lb', name: 'ground turkey' },
  ],
};

const nutritionLines = (r) => (r.ingredient_items ?? []).map((it, i) => ({
  i, name: it.name, key: it.name, nutritionKey: it.unit === 'can' ? `canned ${it.name}` : it.name, qty: it.qty, unit: it.unit,
})).filter((l) => l.name);
const gramsOf = (qty, unit) => (unit === 'lb' ? { grams: qty * 453.592 } : unit === 'can' ? { grams: qty * 425 } : { need: unit });

const per100 = (calories, protein_g, carbs_g, fat_g, fiber_g = null, sodium_mg = null) => ({ calories, protein_g, carbs_g, fat_g, fiber_g, sodium_mg });
const TURKEY = { name: 'Turkey, ground, raw', source: 'usda', per100: per100(150, 19.7, 0, 8.3, null, 58) };
const BEANS = { name: 'Black Beans (Canned)', source: 'fatsecret', per100: per100(91, 6, 16, 0.3, 7, 384) };
const AI_LINE = (calories) => ({ calories, protein_g: 0, carbs_g: 4, fat_g: 0, fiber_g: 0, sodium_mg: 1000 });

function deps(found, ai = (texts) => texts.map((t) => AI_LINE(/salt/.test(t) ? 0 : 30))) {
  const log = { looked: [], asked: [] };
  return {
    log,
    nutritionLines,
    gramsOf,
    lookUp: async (k) => { log.looked.push(k); return found[k] ?? null; },
    estimateLines: async (texts) => { log.asked.push(texts); return ai(texts); },
  };
}

test('each weighed line is looked up once, and only what can\'t be weighed or found goes to the AI', async () => {
  const d = deps({ 'ground turkey': TURKEY, 'canned black beans': BEANS });
  const out = await workOut(RECIPE, 6, d);
  assert.deepEqual(d.log.looked, ['ground turkey', 'canned black beans'], 'turkey twice is one lookup; the package and the salt can\'t be weighed');
  assert.deepEqual(d.log.asked, [['1 package taco seasoning', 'salt to taste']], 'the AI is given the lines as written');
  assert.deepEqual(out.lines.map((l) => [l.i, l.how, l.grams, l.match]), [
    [0, 'usda', 907, 'Turkey, ground, raw'],
    [1, 'fatsecret', 425, 'Black Beans (Canned)'],
    [2, 'ai', null, null],
    [3, 'ai', null, null],
    [4, 'usda', 907, 'Turkey, ground, raw'],
  ]);
  assert.equal(out.source, 'lookup');
});

test('the totals are each line\'s grams of its per-100 g figures plus the AI\'s lines, per serving, rounded as Plates does', async () => {
  const out = await workOut(RECIPE, 6, deps({ 'ground turkey': TURKEY, 'canned black beans': BEANS }));
  const turkey = 2 * 2 * 453.592 / 100;    // two lines of 2 lb, in hundreds of grams
  const beans = 4.25;
  assert.equal(out.perServing.calories, Math.round((turkey * 150 + beans * 91 + 30 + 0) / 6));
  assert.equal(out.perServing.protein_g, Math.round(((turkey * 19.7 + beans * 6) / 6) * 10) / 10);
  assert.equal(out.perServing.fiber_g, Math.round(((beans * 7 + 0 + 0) / 6) * 10) / 10, 'a figure USDA leaves out adds nothing');
  assert.equal(out.perServing.sodium_mg, Math.round((turkey * 58 + beans * 384 + 2000) / 6));
  assert.deepEqual(Object.keys(out.perServing), FIGURES);
});

test('every line found: no AI, and it counts as added up from the ingredients', async () => {
  const recipe = { ...RECIPE, ingredients: RECIPE.ingredients.slice(0, 2), ingredient_items: RECIPE.ingredient_items.slice(0, 2) };
  const d = deps({ 'ground turkey': TURKEY, 'canned black beans': BEANS });
  const out = await workOut(recipe, 4, d);
  assert.deepEqual(d.log.asked, []);
  assert.equal(out.source, 'ingredients');
});

test('nothing found: all of it is the AI\'s, and labelled so', async () => {
  const d = deps({});
  const out = await workOut(RECIPE, 6, d);
  assert.equal(d.log.asked[0].length, 5);
  assert.equal(out.source, 'gemini');
});

test('a recipe whose lines were never read into amounts is left for the caller to estimate whole', async () => {
  assert.equal(await workOut({ ...RECIPE, ingredient_items: null }, 6, deps({})), null);
  assert.equal(await workOut({ ...RECIPE, ingredient_items: [] }, 6, deps({})), null);
});

test('an AI failure fails the calculation rather than saving partial numbers', async () => {
  const d = deps({ 'ground turkey': TURKEY }, () => { throw new Error('The estimator is busy right now'); });
  await assert.rejects(workOut(RECIPE, 6, d), /busy/);
});

test('a line with no text of its own is given to the AI by name', async () => {
  const d = deps({});
  await workOut({ ingredients: [], ingredient_items: [{ qty: 1, unit: 'package', name: 'taco seasoning' }] }, 1, d);
  assert.deepEqual(d.log.asked, [['taco seasoning']]);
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
