import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  servingsCountFrom, perServing, hasNutrition, nutritionChanged, nutritionLine, MACROS, macroSplit, estimateUpdate,
} from '../docs/js/nutrition.js';

// ---- servings ---------------------------------------------------------------
// The `servings` column is free text. These are the shapes actually in the table
// plus the ones nothing stops someone typing.

test('servingsCountFrom reads a plain number', () => {
  assert.equal(servingsCountFrom('4'), 4);
  assert.equal(servingsCountFrom('18'), 18);
  assert.equal(servingsCountFrom(' 6 '), 6);
  assert.equal(servingsCountFrom(6), 6);
});

test('servingsCountFrom takes the lower bound of a range', () => {
  // Fewer servings means bigger per-serving numbers — the safer error for a log.
  assert.equal(servingsCountFrom('4-6'), 4);
  assert.equal(servingsCountFrom('4 to 6 servings'), 4);
  assert.equal(servingsCountFrom('12 cookies'), 12);
});

test('servingsCountFrom is null when there is no leading number', () => {
  assert.equal(servingsCountFrom('a loaf'), null);
  assert.equal(servingsCountFrom('about 8'), null, 'a word first is left for the human');
  assert.equal(servingsCountFrom(''), null);
  assert.equal(servingsCountFrom(null), null);
  assert.equal(servingsCountFrom(undefined), null);
  assert.equal(servingsCountFrom('0'), null, 'zero servings is not a count you can divide by');
});

// ---- per serving --------------------------------------------------------------

test('perServing divides every macro and rounds to a tenth', () => {
  const totals = { calories: 1000, protein_g: 61, carbs_g: 100, fat_g: 33, fiber_g: 10, sodium_mg: 1234 };
  assert.deepEqual(perServing(totals, 3), {
    calories: 333.3, protein_g: 20.3, carbs_g: 33.3, fat_g: 11, fiber_g: 3.3, sodium_mg: 411.3,
  });
});

test('perServing keeps an unknown macro unknown', () => {
  const out = perServing({ calories: 400, protein_g: null, carbs_g: '', fat_g: 10 }, 2);
  assert.equal(out.calories, 200);
  assert.equal(out.protein_g, null, 'null in, null out — never zero');
  assert.equal(out.carbs_g, null, 'an empty field is also unknown');
  assert.equal(out.fat_g, 5);
  assert.equal(out.fiber_g, null, 'a macro absent from the totals is unknown');
});

test('perServing refuses a count it cannot divide by', () => {
  const totals = { calories: 400 };
  assert.equal(perServing(totals, 0), null);
  assert.equal(perServing(totals, -2), null);
  assert.equal(perServing(totals, null), null);
  assert.equal(perServing(totals, 'four'), null);
});

// ---- presence and change --------------------------------------------------------

test('hasNutrition is true with any one macro and false with none', () => {
  assert.equal(hasNutrition({ calories: 300 }), true);
  assert.equal(hasNutrition({ sodium_mg: 0 }), true, 'zero is a value');
  assert.equal(hasNutrition({ calories: null, protein_g: '' }), false);
  assert.equal(hasNutrition({}), false);
  assert.equal(hasNutrition(null), false);
});

test('nutritionChanged compares as numbers, so a round trip is unchanged', () => {
  const stored = { calories: 420, protein_g: 32, servings_count: 4 };
  const form = { calories: '420', protein_g: '32', servings_count: '4' };
  assert.equal(nutritionChanged(stored, form), false);
});

test('nutritionChanged notices one edited field, including servings', () => {
  const stored = { calories: 420, protein_g: 32, servings_count: 4 };
  assert.equal(nutritionChanged(stored, { ...stored, protein_g: 30 }), true);
  assert.equal(nutritionChanged(stored, { ...stored, servings_count: 6 }), true);
  assert.equal(nutritionChanged(stored, { ...stored, calories: null }), true, 'clearing a value is a change');
});

test('nutritionChanged treats a missing field and null as the same thing', () => {
  assert.equal(nutritionChanged({ calories: 100 }, { calories: 100, fiber_g: null }), false);
  assert.equal(nutritionChanged(undefined, {}), false);
});

// ---- display --------------------------------------------------------------------

test('nutritionLine reads the four headline macros and skips unknowns', () => {
  assert.equal(
    nutritionLine({ calories: 419.6, protein_g: 32.4, carbs_g: 40, fat_g: 11.5 }),
    '420 kcal · 32 g protein · 40 g carbs · 12 g fat',
  );
  assert.equal(nutritionLine({ calories: 200, fat_g: 3 }), '200 kcal · 3 g fat');
  assert.equal(nutritionLine({}), '');
  assert.equal(nutritionLine(null), '');
});

test('macroSplit: each macro as grams and a share of the stated calories', () => {
  assert.deepEqual(macroSplit({ calories: 463, protein_g: 68, carbs_g: 28, fat_g: 7 }), {
    calories: 463,
    protein: { g: 68, pct: 59 }, carbs: { g: 28, pct: 24 }, fat: { g: 7, pct: 14 },
  });
});

test('macroSplit: grams worth more than the stated calories use the grams\' total, so shares never pass 100', () => {
  const s = macroSplit({ calories: 100, protein_g: 20, carbs_g: 20, fat_g: 10 });
  assert.equal(s.calories, 100);
  assert.deepEqual([s.protein.pct, s.carbs.pct, s.fat.pct], [32, 32, 36]);
});

test('macroSplit: missing calories falls back to the grams; numeric strings work', () => {
  const s = macroSplit({ calories: null, protein_g: '30', carbs_g: '10', fat_g: '0' });
  assert.equal(s.calories, 160);
  assert.deepEqual([s.protein.pct, s.carbs.pct, s.fat.pct], [75, 25, 0]);
});

test('macroSplit: null unless protein, carbs and fat are all known', () => {
  assert.equal(macroSplit({ calories: 400, protein_g: 30, carbs_g: 40 }), null);
  assert.equal(macroSplit({ calories: 400, protein_g: 30, carbs_g: '', fat_g: 10 }), null);
  assert.equal(macroSplit({}), null);
  assert.equal(macroSplit(null), null);
  assert.equal(macroSplit({ calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }), null);
});

test('estimateUpdate: per-serving numbers saved as the estimator\'s, rounded to one decimal', () => {
  const now = new Date('2026-12-02T12:00:00Z');
  const est = {
    servings_count: 6,
    per_serving: { calories: 452.345, protein_g: 41.06, carbs_g: 30, fat_g: 12.94, fiber_g: null, sodium_mg: 610.5 },
  };
  assert.deepEqual(estimateUpdate(est, now), {
    servings_count: 6, calories: 452.3, protein_g: 41.1, carbs_g: 30, fat_g: 12.9, fiber_g: null, sodium_mg: 610.5,
    nutrition_source: 'gemini', nutrition_updated_at: '2026-12-02T12:00:00.000Z',
  });
});

test('estimateUpdate: nothing to save without per-serving numbers', () => {
  assert.equal(estimateUpdate({ servings_count: null, per_serving: null, warning: 'Enter how many servings' }), null);
  assert.equal(estimateUpdate(null), null);
});

test('MACROS is the six columns the schema has, in the order the form shows them', () => {
  assert.deepEqual(MACROS, ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg']);
});
