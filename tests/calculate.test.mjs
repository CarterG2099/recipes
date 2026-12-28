/**
 * Calculate on the browse list and recipe page: estimate-nutrition saves the
 * estimate onto the recipe itself (save.js), so leaving the page loses
 * nothing, and the page waits for the saved numbers (nutrition.js), picking
 * the wait back up from the mark kept on the phone (offline.js).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeSupabase } from './helpers/fake-supabase.mjs';

const kept = new Map();
globalThis.localStorage = {
  getItem: (k) => (kept.has(k) ? kept.get(k) : null),
  setItem: (k, v) => kept.set(k, String(v)),
  removeItem: (k) => kept.delete(k),
};

const { estimateColumns, saveEstimate } = await import('../supabase/functions/estimate-nutrition/save.js');
const { calcRequest, calculateNutrition, waitForSaved, CALC_COLUMNS } = await import('../docs/js/nutrition.js');
const { calculating, CALC_WAIT_MS } = await import('../docs/js/offline.js');

const NOW = new Date('2026-12-04T12:00:00Z');
const PER = { calories: 452.3, protein_g: 41.1, carbs_g: 30, fat_g: 12.9, fiber_g: null, sodium_mg: 610.5 };
const LABEL = { saturated_fat_g: 3.2, sugars_g: null, calcium_mg: 120 };
const DRAFT = { servings_count: 6, per_serving: PER, serving_grams: 340, label_nutrients: LABEL, ingredients: [], totals: {} };
const SAVED_COLUMNS = {
  servings_count: 6, ...PER, serving_grams: 340, label_nutrients: LABEL,
  nutrition_source: 'gemini', nutrition_updated_at: '2026-12-04T12:00:00.000Z',
};

// ---- the server's save -------------------------------------------------------

test('estimateColumns: per-serving numbers saved as the estimator\'s', () => {
  assert.deepEqual(estimateColumns(DRAFT, NOW), SAVED_COLUMNS);
});

test('estimateColumns: no serving weight or rest of the label saves them as unknown', () => {
  const out = estimateColumns({ servings_count: 6, per_serving: PER }, NOW);
  assert.equal(out.serving_grams, null);
  assert.equal(out.label_nutrients, null);
});

test('estimateColumns: nothing to save without per-serving numbers', () => {
  assert.equal(estimateColumns({ servings_count: null, per_serving: null }), null);
  assert.equal(estimateColumns(null), null);
});

test('saveEstimate writes only onto a recipe that still has no nutrition', async () => {
  const sb = fakeSupabase({ 'public.recipes': { data: [{ id: 7 }], error: null } });
  const out = await saveEstimate(sb, 7, DRAFT, NOW);
  assert.deepEqual(out, { saved: true, update: SAVED_COLUMNS });
  assert.equal(sb.calls.length, 1);
  assert.deepEqual(sb.calls[0].steps, [
    ['update', SAVED_COLUMNS], ['eq', 'id', 7],
    ['is', 'calories', null], ['is', 'protein_g', null], ['is', 'carbs_g', null],
    ['is', 'fat_g', null], ['is', 'fiber_g', null], ['is', 'sodium_mg', null],
    ['select', 'id'],
  ]);
});

test('saveEstimate: nothing written when the servings are unknown', async () => {
  const sb = fakeSupabase();
  assert.deepEqual(await saveEstimate(sb, 7, { per_serving: null }), { saved: false, reason: 'servings' });
  assert.equal(sb.calls.length, 0);
});

test('saveEstimate: no row matched — numbers typed in meanwhile, or not theirs to change', async () => {
  const answer = (row) => (q) => (q.steps[0][0] === 'update' ? { data: [], error: null } : { data: row, error: null });
  const typed = fakeSupabase({ 'public.recipes': answer({ calories: 300, protein_g: null }) });
  assert.deepEqual(await saveEstimate(typed, 7, DRAFT), { saved: false, reason: 'has_nutrition' });
  const hidden = fakeSupabase({ 'public.recipes': answer(null) });
  assert.deepEqual(await saveEstimate(hidden, 7, DRAFT), { saved: false, reason: 'not_allowed' });
  const empty = fakeSupabase({ 'public.recipes': answer({ calories: null }) });
  assert.deepEqual(await saveEstimate(empty, 7, DRAFT), { saved: false, reason: 'not_allowed' });
});

test('saveEstimate: a database error is thrown, not reported as saved', async () => {
  const sb = fakeSupabase({ 'public.recipes': { data: null, error: { message: 'boom' } } });
  await assert.rejects(saveEstimate(sb, 7, DRAFT), /boom/);
});

// ---- the mark kept on the phone ------------------------------------------------

test('calculating: marked, remembered for three minutes, then forgotten', () => {
  kept.clear();
  const t = NOW.getTime();
  assert.equal(calculating.since(5, t), null);
  calculating.mark(5, t);
  calculating.mark(6, t);
  assert.equal(calculating.since(5, t + 1000), t);
  assert.equal(calculating.since(5, t + CALC_WAIT_MS), null);
  calculating.forget(5);
  assert.equal(calculating.since(5, t), null);
  assert.equal(calculating.since(6, t), t);
});

// ---- pressing Calculate ------------------------------------------------------

test('calcRequest asks for a save of this recipe, with servings read from the text', () => {
  assert.deepEqual(calcRequest({ id: 9, title: 'Chili', ingredients: [' 1 onion ', '', '2 lb beef'], servings: '4-6' }), {
    recipe_id: 9, save: true, title: 'Chili', ingredients: ['1 onion', '2 lb beef'], servings_count: 4,
  });
  assert.equal(calcRequest({ id: 9, ingredients: [], servings: '4', servings_count: 8 }).servings_count, 8);
});

/** deps with a clock that moves only when it sleeps. */
function deps({ invoke, rows = [] } = {}) {
  let t = NOW.getTime();
  const log = { invoked: [], fetched: 0, slept: [] };
  return {
    log,
    invoke: async (name, body) => { log.invoked.push([name, body]); return invoke(body); },
    fetchRow: async () => {
      const r = rows[Math.min(log.fetched++, rows.length - 1)];
      if (r instanceof Error) throw r;
      return r ?? null;
    },
    marks: calculating,
    sleep: async (ms) => { log.slept.push(ms); t += ms; },
    now: () => t,
    every: 5000,
  };
}
const CHILI = { id: 9, title: 'Chili', ingredients: ['1 onion'], servings: '4' };

test('calculateNutrition: saved by the server — its columns come back and the mark is cleared', async () => {
  kept.clear();
  const d = deps({ invoke: () => ({ ...DRAFT, saved: true, update: SAVED_COLUMNS }) });
  assert.deepEqual(await calculateNutrition(CHILI, d), { update: SAVED_COLUMNS });
  assert.deepEqual(d.log.invoked, [['estimate-nutrition', calcRequest(CHILI)]]);
  assert.equal(calculating.since(9, d.now()), null);
});

test('calculateNutrition: while it runs, the phone remembers it was pressed', async () => {
  kept.clear();
  let during;
  const d = deps({ invoke: () => { during = calculating.since(9, NOW.getTime()); return { saved: true, update: {} }; } });
  await calculateNutrition(CHILI, d);
  assert.equal(during, NOW.getTime());
});

test('calculateNutrition: unknown servings, not allowed, or a server error say so and stop', async () => {
  kept.clear();
  const say = async (invoke) => (await calculateNutrition(CHILI, deps({ invoke }))).message;
  assert.match(await say(() => ({ saved: false, reason: 'servings' })), /how many servings/);
  assert.match(await say(() => ({ saved: false, reason: 'not_allowed' })), /only the recipe's owner/);
  assert.match(await say(() => { throw new Error('The estimator is busy right now'); }), /busy/);
  assert.match(await say(() => { throw new Error('Nutrition estimator error (400)'); }), /Couldn't calculate/);
  assert.equal(calculating.since(9, NOW.getTime()), null);
});

test('calculateNutrition: the connection drops — waits for the numbers the server saves', async () => {
  kept.clear();
  const row = { id: 9, ...SAVED_COLUMNS, title: 'Chili' };
  const d = deps({
    invoke: () => { throw new Error('Failed to send a request to the Edge Function'); },
    rows: [{ calories: null }, new Error('Load failed'), row],
  });
  const out = await calculateNutrition(CHILI, d);
  assert.deepEqual(out, { update: SAVED_COLUMNS });
  assert.deepEqual(Object.keys(out.update), CALC_COLUMNS);
  assert.deepEqual(d.log.slept, [5000, 5000]);
  assert.equal(calculating.since(9, d.now()), null);
});

test('calculateNutrition: numbers typed in meanwhile are shown, not replaced', async () => {
  kept.clear();
  const typed = { calories: 300, protein_g: 20, servings_count: 2, nutrition_source: 'manual' };
  const d = deps({ invoke: () => ({ saved: false, reason: 'has_nutrition' }), rows: [typed] });
  const out = await calculateNutrition(CHILI, d);
  assert.equal(out.update.calories, 300);
  assert.equal(out.update.nutrition_source, 'manual');
});

test('waitForSaved gives up three minutes after Calculate was pressed', async () => {
  kept.clear();
  const d = deps({ rows: [{ calories: null }] });
  calculating.mark(9, d.now() - 60_000);
  const out = await waitForSaved(9, d);
  assert.match(out.message, /Couldn't calculate/);
  assert.equal(d.log.slept.length, (CALC_WAIT_MS - 60_000) / 5000);
  assert.equal(calculating.since(9, NOW.getTime()), null);
});
