/**
 * plates-cook.js — cooking a recipe for Plates, the household's nutrition app.
 *
 * Plates works out a cooked batch's macros from the recipe plus what actually
 * went in: a line skipped (no poblanos at the store), a different amount used
 * (7 oz of green chiles), or something the recipe doesn't have. It keeps that
 * as one row per cook in plates.cook_runs, and this page fills in the same row
 * while you cook, so the batch screen in Plates opens already filled in.
 *
 * The row, as Plates reads it:
 *   recipe_id, times (the Batch ×),
 *   lines  [{ i, done, status: 'as written' | 'changed' | 'skipped', qty, unit }]
 *          — i is the line's place in recipe.ingredients (headings included),
 *            which is also its place in ingredient_items; qty and unit only
 *            for 'changed'
 *   extras [{ id, name, qty, unit }]
 *   food_id — set by Plates when the batch is weighed, which finishes the cook.
 *
 * Only Plates members can read or write the table (RLS on plates.can_read), so
 * the page asks plates.is_member() before showing any of this.
 */

/** Units offered for what you used: the line's own first, then the common ones (as Plates offers). */
export const UNITS = ['g', 'oz', 'lb', 'cup', 'tbsp', 'tsp', 'each'];

export function unitsFor(unit) {
  return unit && !UNITS.includes(unit) ? [unit, ...UNITS] : UNITS;
}

/** A cook is picked up again for two days after it was last touched, as Plates does. */
export const RESUME_MS = 2 * 86_400_000;

/** A new cook of this recipe, made this many times. */
export function newRun(recipeId, times, id) {
  return { id, recipe_id: Number(recipeId), times: Number(times) || 1, lines: [], extras: [] };
}

/**
 * The amount the recipe asks for on line i, made `times` times, the way Plates
 * counts it: "2 cans (15 oz) beans" is 30 oz. Null for a heading, or a line
 * with no amount.
 */
export function plannedOf(items, i, times) {
  const item = items?.[i];
  if (!item || !String(item.name ?? '').trim()) return null;
  const sized = item.qty != null && item.size?.qty > 0 && item.size?.unit;
  const qty = sized ? item.qty * item.size.qty : item.qty;
  return {
    name: String(item.name).trim(),
    qty: qty == null ? null : Math.round(qty * Number(times) * 100) / 100,
    unit: (sized ? item.size.unit : item.unit) ?? null,
  };
}

/** Whether line i is an ingredient Plates can count (not a heading, not unread). */
export function trackable(items, i) {
  return Boolean(items?.[i] && String(items[i].name ?? '').trim());
}

/** Line i's part of the cook, or a blank one. */
export function lineOf(run, i) {
  return (run?.lines ?? []).find((l) => l.i === i) ?? { i, done: false, status: 'as written' };
}

/**
 * The cook with line i's fields merged in. Fields this page doesn't know (ones
 * Plates may add) are kept.
 */
export function withLine(run, i, fields) {
  const before = (run.lines ?? []).find((l) => l.i === i) ?? { i };
  const rest = (run.lines ?? []).filter((l) => l.i !== i);
  return { ...run, lines: [...rest, { ...before, ...fields }].sort((a, b) => a.i - b.i) };
}

/**
 * What saving a line as written, skipped, or as an amount used writes, or null
 * when the amount isn't a number. Any of them ticks the line off.
 */
export function lineChange(status, qty, unit) {
  if (status !== 'changed') return { status, qty: null, unit: null, done: true };
  if (String(qty ?? '').trim() === '') return null;
  const n = Number(qty);
  if (!(n >= 0)) return null;
  return { status, qty: n, unit, done: true };
}

/** "skipped", "used 7 oz", or '' for a line cooked as written. */
export function lineTag(line) {
  if (line?.status === 'skipped') return 'skipped';
  if (line?.status === 'changed') return `used ${[line.qty, line.unit].filter((x) => x != null && x !== '').join(' ')}`;
  return '';
}

/** The cook with an added ingredient, or null when the name or amount is missing. */
export function withExtra(run, { name, qty, unit }, id) {
  const n = Number(qty);
  if (!String(name ?? '').trim() || String(qty ?? '').trim() === '' || !(n > 0)) return null;
  return { ...run, extras: [...(run.extras ?? []), { id, name: String(name).trim(), qty: n, unit }] };
}

export function withoutExtra(run, id) {
  return { ...run, extras: (run.extras ?? []).filter((x) => x.id !== id) };
}

/** Which lines are ticked, as the page's checkedIng map. */
export function checkedOf(run) {
  return Object.fromEntries((run?.lines ?? []).filter((l) => l.done).map((l) => [l.i, true]));
}

// ---- the database --------------------------------------------------------------

/** Whether the signed-in person uses Plates. */
export async function isMember(supabase) {
  const { data, error } = await supabase.schema('plates').rpc('is_member');
  return !error && data === true;
}

/** The household's latest unfinished cook of this recipe from the last two days, or null. */
export async function openRun(supabase, recipeId, now = Date.now()) {
  const { data, error } = await supabase.schema('plates').from('cook_runs')
    .select('id, recipe_id, times, lines, extras, food_id, updated_at')
    .eq('recipe_id', Number(recipeId))
    .is('food_id', null)
    .is('deleted_at', null)
    .gt('updated_at', new Date(now - RESUME_MS).toISOString())
    .order('updated_at', { ascending: false })
    .limit(1);
  if (error) throw error;
  return data?.[0] ?? null;
}

/**
 * Save the cook. owner_email and food_id are never sent: a new row takes the
 * signed-in email from the column default, and a row Plates has finished stays
 * finished. updated_at moves on every save because Plates syncs by it.
 */
export async function saveRun(supabase, run, now = new Date()) {
  const row = {
    id: run.id,
    recipe_id: Number(run.recipe_id),
    times: Number(run.times) || 1,
    lines: run.lines ?? [],
    extras: run.extras ?? [],
    updated_at: now.toISOString(),
  };
  const { error } = await supabase.schema('plates').from('cook_runs').upsert(row, { onConflict: 'id' });
  if (error) throw error;
  return row;
}
