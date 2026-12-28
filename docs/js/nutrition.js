/**
 * nutrition.js — the arithmetic behind the nutrition panel. Pure, so it is
 * tested; the network and the DOM stay in edit.js.
 */

import { parseQty } from './cooking.js';
import { isOffline } from './offline.js';

// The same figures, kept to the same places, as FIGURES and PLACES in Plates'
// measures.js, so a recipe reads the same in both apps. Copied rather than
// loaded because the edit page and the offline copy need them at once.
export const MACROS = ['calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg'];
export const PLACES = { calories: 0, sodium_mg: 0, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 };

/**
 * A servings count from the free-text `servings` column.
 *
 * "4" and "18" are the common case. A range like "4-6" takes the LOWER bound on
 * purpose: fewer servings means larger per-serving numbers, and overstating
 * what you ate is the safer error for a calorie log. Anything without a
 * leading number ("a loaf") is null and left for the human.
 */
export function servingsCountFrom(text) {
  if (text == null) return null;
  const s = String(text).trim();
  if (!s) return null;

  const direct = parseQty(s);
  if (direct != null && direct > 0) return direct;

  const lead = s.match(/^(\d+(?:[.,]\d+)?|\d+\s*\/\s*\d+|\d+\s+\d+\s*\/\s*\d+)/);
  if (!lead) return null;
  const n = parseQty(lead[1].replace(',', '.'));
  return n != null && n > 0 ? n : null;
}

/** Per-serving figures from totals, rounded as PLACES says. Null stays null; a zero count gives nothing. */
export function perServing(totals, count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return null;
  const out = {};
  for (const m of MACROS) {
    const v = totals?.[m];
    const scale = 10 ** PLACES[m];
    out[m] = v == null || v === '' ? null : Math.round((Number(v) / n) * scale) / scale;
  }
  return out;
}

/** True when the row has a number in any macro column. */
export function hasNutrition(row) {
  return MACROS.some((m) => row?.[m] != null && row[m] !== '');
}

/**
 * What the numbers were worked out from: the ingredient lines and the serving
 * count, plus the numbers themselves. Taken when the edit page loads a recipe
 * and again after each estimate.
 */
export function nutritionBasis(form) {
  const norm = (v) => (v == null || v === '' ? null : Number(v));
  const numbers = {};
  for (const m of MACROS) numbers[m] = norm(form?.[m]);
  return {
    lines: (form?.ingredients || []).map((s) => String(s).trim()).filter(Boolean),
    servings: norm(form?.servings_count),
    numbers,
  };
}

/**
 * Whether the numbers on the form are out of date: the ingredients or the
 * serving count changed since `basis` was taken, and the numbers didn't
 * (typing new ones in by hand makes them current again).
 */
export function nutritionStale(basis, form) {
  if (!basis || !hasNutrition(form)) return false;
  const now = nutritionBasis(form);
  const linesChanged = JSON.stringify(now.lines) !== JSON.stringify(basis.lines) || now.servings !== basis.servings;
  const numbersChanged = MACROS.some((m) => now.numbers[m] !== basis.numbers[m]);
  return linesChanged && !numbersChanged;
}

/**
 * Did any nutrition field change between two forms?
 *
 * Compared as numbers, so "12" and 12 are the same value and an untouched form
 * round-trips as unchanged — which is what decides whether saving flips the
 * source to `manual` and stamps nutrition_updated_at.
 */
export function nutritionChanged(before, after) {
  const norm = (v) => (v == null || v === '' ? null : Number(v));
  return [...MACROS, 'servings_count'].some((k) => norm(before?.[k]) !== norm(after?.[k]));
}

/** "420 kcal · 32 g protein · 40 g carbs · 12 g fat", skipping what is unknown. */
export function nutritionLine(row) {
  if (!row) return '';
  const parts = [];
  if (row.calories != null) parts.push(`${Math.round(row.calories)} kcal`);
  if (row.protein_g != null) parts.push(`${Math.round(row.protein_g)} g protein`);
  if (row.carbs_g != null) parts.push(`${Math.round(row.carbs_g)} g carbs`);
  if (row.fat_g != null) parts.push(`${Math.round(row.fat_g)} g fat`);
  return parts.join(' · ');
}

// ---- Calculate (browse list and recipe page) ----------------------------------
// The estimate-nutrition function saves the numbers itself and keeps going if
// the page closes, so here is only asking for it and waiting for the result.
// The network, storage and timer come in as `deps` to keep this testable:
//   invoke(name, body), fetchRow(id), marks (offline.js `calculating`),
//   sleep(ms), now(), every (ms between looks), waitMs (how long to look).

/** The columns Calculate fills, as read back from a recipe row. */
export const CALC_COLUMNS = ['servings_count', ...MACROS, 'serving_grams', 'label_nutrients', 'nutrition_source', 'nutrition_updated_at'];

const SERVINGS_MESSAGE = "Couldn't tell how many servings it makes — add that in Edit, then try again.";
const FAILED_MESSAGE = "Couldn't calculate it just now. Try again in a moment.";

/** What estimate-nutrition is sent to estimate a recipe and save it. */
export function calcRequest(r) {
  return {
    recipe_id: r.id,
    save: true,
    title: r.title,
    ingredients: (r.ingredients || []).map((s) => String(s).trim()).filter(Boolean),
    servings_count: r.servings_count ?? servingsCountFrom(r.servings),
  };
}

/** The network dropped (or the app was put away) before the reply came. */
function lostTouch(e) {
  return isOffline(e) || /Failed to send a request/i.test(String(e?.message ?? ''));
}

function columnsOf(row) {
  const out = {};
  for (const k of CALC_COLUMNS) out[k] = row[k] ?? null;
  return out;
}

/**
 * Press Calculate: resolves { update } with the columns now saved on the
 * recipe, or { message } saying why not.
 */
export async function calculateNutrition(recipe, deps) {
  deps.marks.mark(recipe.id, deps.now());
  let reply;
  try {
    reply = await deps.invoke('estimate-nutrition', calcRequest(recipe));
  } catch (e) {
    // The server carries on without us; look for what it saves.
    if (lostTouch(e)) return waitForSaved(recipe.id, deps);
    deps.marks.forget(recipe.id);
    return { message: /busy/i.test(e?.message || '') ? 'The estimator is busy — try again in a moment.' : FAILED_MESSAGE };
  }
  if (reply?.saved) {
    deps.marks.forget(recipe.id);
    return { update: reply.update };
  }
  // Someone typed numbers in meanwhile: show theirs.
  if (reply?.reason === 'has_nutrition') return waitForSaved(recipe.id, deps);
  deps.marks.forget(recipe.id);
  if (reply?.reason === 'servings') return { message: SERVINGS_MESSAGE };
  if (reply?.reason === 'not_allowed') return { message: "Couldn't save it — only the recipe's owner can change its nutrition." };
  return { message: FAILED_MESSAGE };
}

/**
 * Look at the recipe until the server's numbers are on it, or until it has been
 * too long since Calculate was pressed. Same results as calculateNutrition.
 */
export async function waitForSaved(id, deps) {
  const every = deps.every ?? 5000;
  const until = (deps.marks.since(id, deps.now()) ?? deps.now()) + (deps.waitMs ?? 3 * 60 * 1000);
  for (;;) {
    let row = null;
    try { row = await deps.fetchRow(id); } catch (_) { /* no signal yet; look again */ }
    if (hasNutrition(row)) {
      deps.marks.forget(id);
      return { update: columnsOf(row) };
    }
    if (deps.now() >= until) {
      deps.marks.forget(id);
      return { message: FAILED_MESSAGE };
    }
    await deps.sleep(every);
  }
}

/**
 * Each macro's share of the calories in a serving, for the browse list.
 *
 * Protein and carbs are 4 kcal a gram, fat 9. Shares are of the stated
 * calories, so they can add up to a little under 100 (fiber, rounding); if the
 * grams come to more than the stated calories, or calories are missing, the
 * grams' own total is used instead. Null unless protein, carbs and fat are all known.
 */
export function macroSplit(row) {
  const g = (k) => (row?.[k] == null || row[k] === '' ? null : Number(row[k]));
  const p = g('protein_g'), c = g('carbs_g'), f = g('fat_g');
  if (p == null || c == null || f == null) return null;
  const fromGrams = p * 4 + c * 4 + f * 9;
  const stated = g('calories');
  const total = Math.max(stated || 0, fromGrams);
  if (!total) return null;
  const pct = (kcal) => Math.round((kcal / total) * 100);
  return {
    calories: Math.round(stated ?? fromGrams),
    protein: { g: Math.round(p), pct: pct(p * 4) },
    carbs: { g: Math.round(c), pct: pct(c * 4) },
    fat: { g: Math.round(f), pct: pct(f * 9) },
  };
}

// ---- the Nutrition Facts label ----------------------------------------------
// In a label's order, with the FDA daily values Plates' food.js LABEL_ROWS and
// LABEL_MICROS use, so the two apps' labels read the same. The six stored
// columns come from the recipe row; the rest from label_nutrients, which
// Calculate fills when Plates' add-up worked out every line. Only rows with a
// number print, so a recipe with just the six still gets a real, short label.
export const LABEL_ROWS = [
  { key: 'fat_g',           name: 'Total Fat',          unit: 'g',  dv: 78,   indent: 0, bold: true },
  { key: 'saturated_fat_g', name: 'Saturated Fat',      unit: 'g',  dv: 20,   indent: 1 },
  { key: 'trans_fat_g',     name: 'Trans Fat',          unit: 'g',  dv: null, indent: 1 },
  { key: 'cholesterol_mg',  name: 'Cholesterol',        unit: 'mg', dv: 300,  indent: 0, bold: true },
  { key: 'sodium_mg',       name: 'Sodium',             unit: 'mg', dv: 2300, indent: 0, bold: true },
  { key: 'carbs_g',         name: 'Total Carbohydrate', unit: 'g',  dv: 275,  indent: 0, bold: true },
  { key: 'fiber_g',         name: 'Dietary Fiber',      unit: 'g',  dv: 28,   indent: 1 },
  { key: 'sugars_g',        name: 'Total Sugars',       unit: 'g',  dv: null, indent: 1 },
  { key: 'added_sugars_g',  name: 'Added Sugars',       unit: 'g',  dv: 50,   indent: 2 },
  { key: 'protein_g',       name: 'Protein',            unit: 'g',  dv: null, indent: 0, bold: true },
];
export const LABEL_MICROS = [
  { key: 'vitamin_d_mcg',   name: 'Vitamin D',   unit: 'mcg', dv: 20 },
  { key: 'calcium_mg',      name: 'Calcium',     unit: 'mg',  dv: 1300 },
  { key: 'iron_mg',         name: 'Iron',        unit: 'mg',  dv: 18 },
  { key: 'potassium_mg',    name: 'Potassium',   unit: 'mg',  dv: 4700 },
  { key: 'vitamin_a_mcg',   name: 'Vitamin A',   unit: 'mcg', dv: 900 },
  { key: 'vitamin_c_mg',    name: 'Vitamin C',   unit: 'mg',  dv: 90 },
  { key: 'vitamin_b12_mcg', name: 'Vitamin B12', unit: 'mcg', dv: 2.4 },
  { key: 'magnesium_mg',    name: 'Magnesium',   unit: 'mg',  dv: 420 },
  { key: 'zinc_mg',         name: 'Zinc',        unit: 'mg',  dv: 11 },
];

const known = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/**
 * "1/6 of the recipe (about 55 g)": one serving, and its weight when the
 * ingredients' weights gave one. Null without a servings count.
 */
export function servingSize(row) {
  const n = Number(row?.servings_count);
  if (!(n > 0)) return null;
  const part = Number.isInteger(n) ? (n === 1 ? 'The whole recipe' : `1/${n} of the recipe`) : `1 of ${n} servings`;
  const g = Number(row?.serving_grams);
  return known(row?.serving_grams) && g > 0 ? `${part} (about ${Math.round(g)} g)` : part;
}

function printed(defs, figures) {
  return defs.filter((r) => known(figures[r.key])).map((r) => {
    const value = Number(figures[r.key]);
    return {
      ...r,
      amount: `${Math.round(value * 10) / 10}${r.unit}`,
      percent: r.dv ? Math.round((value / r.dv) * 100) : null,
    };
  });
}

/** The label for a recipe row: { serving, calories, rows, micros }, only what it has numbers for. */
export function nutritionLabel(row) {
  const extra = row?.label_nutrients && typeof row.label_nutrients === 'object' ? row.label_nutrients : {};
  // The stored columns win over anything of the same name in label_nutrients.
  const figures = { ...extra };
  for (const m of MACROS) figures[m] = row?.[m];
  return {
    serving: servingSize(row),
    calories: known(row?.calories) ? Math.round(Number(row.calories)) : null,
    rows: printed(LABEL_ROWS, figures),
    micros: printed(LABEL_MICROS, figures),
  };
}
