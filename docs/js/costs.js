/**
 * costs.js — showing what a recipe's ingredients cost. The numbers are worked
 * out in the database (recipe_costs() in supabase/schema.sql) from the
 * recipe owner's price list and kept up to date there as prices change; this
 * only turns them into what the recipe page shows, at the chosen batch size.
 *
 * recipe.ingredient_costs has one entry per ingredient line:
 *   null | { staple: true } | { none: true } | { price_id, cost, estimate, auto }
 */

import { fmtMoney } from './prices.js';

/**
 * What to show at the right of ingredient line i:
 *   kind 'priced'  — text is the cost ("$1.20", "~$0.24" when estimated)
 *        'unknown' — it counts toward the total but has no cost yet ("—")
 *        'none'    — someone chose "no price" ("—", faint)
 *        'skip'    — staples and non-ingredients: nothing shown
 */
export function lineCost(entry, scale = 1) {
  if (!entry || entry.staple) return { kind: 'skip', text: '' };
  if (entry.none) return { kind: 'none', text: '—' };
  if (entry.cost == null) return { kind: 'unknown', text: '—' };
  const text = fmtMoney(Number(entry.cost) * scale);
  return { kind: 'priced', text: entry.estimate ? `~${text}` : text, estimate: !!entry.estimate };
}

/**
 * The line under the ingredients: the batch total at this scale, per serving,
 * and how many lines aren't priced. Null when nothing is priced.
 */
export function costSummary(recipe, scale = 1) {
  const lines = (recipe?.ingredient_costs || []).map((e) => lineCost(e, scale));
  const priced = lines.filter((l) => l.kind === 'priced');
  const unpriced = lines.filter((l) => l.kind === 'unknown').length;
  if (recipe?.cost_total == null || !priced.length) return null;
  const total = Number(recipe.cost_total) * scale;
  const servings = Number(recipe.servings_count) * scale;
  const estimate = priced.some((l) => l.estimate);
  const mark = estimate ? '~' : '';
  return {
    total: `${mark}${fmtMoney(total)}`,
    perServing: servings > 0 ? `${mark}${fmtMoney(total / servings)}` : '',
    unpriced,
  };
}

/** Whether a recipe has any ingredient that could be priced (so a cost column means something). */
export function hasCostLines(recipe) {
  return (recipe?.ingredient_costs || []).some((e) => e && !e.staple);
}

/**
 * The recipe's price_picks after choosing for ingredient `name`: a price id,
 * null for "no price", or 'auto' to go back to matching by name.
 */
export function withPick(picks, name, choice) {
  const key = String(name ?? '').trim().toLowerCase();
  const next = { ...(picks || {}) };
  if (choice === 'auto') delete next[key];
  else next[key] = choice;
  return next;
}
