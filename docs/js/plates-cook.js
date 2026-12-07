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
 * A line can also say which product went in (`product`: { food_id, name,
 * basis: 'g' | 'ml', per100 }), one of the household's foods in place of the
 * generic match; `product: null` is the generic match chosen for this cook,
 * and no `product` at all means the household's last pick for that
 * ingredient (plates.ingredient_products, one live row per ingredient_key).
 * Plates counts it when the batch is weighed; this page only records it.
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

/** "skipped", "used 7 oz · Great Value Greek Yogurt", or '' for a line cooked as written with no product. */
export function lineTag(line, product = null) {
  if (line?.status === 'skipped') return 'skipped';
  const used = line?.status === 'changed' ? `used ${[line.qty, line.unit].filter((x) => x != null && x !== '').join(' ')}` : '';
  return [used, product?.name].filter(Boolean).join(' · ');
}

// ---- the product you used ----------------------------------------------------------
// As Plates' cook.js does it, so a pick made in either app reads the same in both.

/** A food's figures, as Plates keeps them (food.js MACROS). */
export const FOOD_FIGURES = [
  'calories', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'sodium_mg',
  'saturated_fat_g', 'trans_fat_g', 'cholesterol_mg',
  'sugars_g', 'added_sugars_g',
  'vitamin_d_mcg', 'calcium_mg', 'iron_mg', 'potassium_mg',
  'vitamin_a_mcg', 'vitamin_c_mg', 'vitamin_b12_mcg', 'magnesium_mg', 'zinc_mg',
];

/** Each unit a food's serving can be measured in, as grams or millilitres. */
const MEASURED = {
  g: ['g', 1], kg: ['g', 1000], oz: ['g', 28.349523125], lb: ['g', 453.59237],
  ml: ['ml', 1], l: ['ml', 1000], 'fl oz': ['ml', 29.5735295625],
};
const round2 = (n) => Math.round(n * 100) / 100;

/**
 * One of the household's foods per 100 g, or per 100 ml for one measured by
 * volume: its figures are for serving_qty of its serving_unit, which is a
 * weight or volume itself or a serving that records its own. {basis, per100},
 * or null when nothing says how much a serving is.
 */
export function per100OfFood(food) {
  const unit = (food?.serving_unit ?? '').trim().toLowerCase();
  const sizeUnit = (food?.serving_size_unit ?? '').trim().toLowerCase();
  const qty = Number(food?.serving_qty) || 1;
  let amount = null;
  if (MEASURED[unit]) amount = [MEASURED[unit][0], qty * MEASURED[unit][1]];
  else if (Number(food?.serving_size) > 0 && MEASURED[sizeUnit]) {
    amount = [MEASURED[sizeUnit][0], qty * Number(food.serving_size) * MEASURED[sizeUnit][1]];
  }
  if (!amount || food?.calories == null) return null;
  const [basis, total] = amount;
  return {
    basis,
    per100: Object.fromEntries(FOOD_FIGURES.map((f) => [f, food[f] == null ? null : round2((Number(food[f]) * 100) / total)])),
  };
}

/** "Great Value Greek Plain Nonfat Yogurt": the brand once, then the name. */
export function productName(food) {
  const brand = (food?.brand ?? '').trim();
  const name = (food?.name ?? '').trim();
  return brand && !name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${name}` : name;
}

/** What a line keeps of the household's pick, so changing the food later doesn't change the batch. */
export function productSnapshot(row) {
  return row ? { food_id: row.food_id ?? null, name: row.name, basis: row.basis ?? 'g', per100: row.per100 } : null;
}

/** The household's live pick for ingredient `key`, the latest if two people kept one, or null. */
export function productFor(key, rows) {
  return (rows ?? []).filter((r) => !r.deleted_at && r.ingredient_key === key)
    .sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')))[0] ?? null;
}

/** The product line i is made with: this cook's own (even none), else the household's pick for `key`. */
export function productOf(run, i, key, rows) {
  const line = (run?.lines ?? []).find((l) => l.i === i);
  if (line && 'product' in line) return line.product;
  return key ? productSnapshot(productFor(key, rows)) : null;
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

// ---- kept on this phone ----------------------------------------------------------
// Every cook this page saves is also kept here, so a tick with no signal is not
// lost: it waits, marked pending, and goes to Plates when the signal is back.
// The whole row is sent each time, so the latest copy is all that's kept.

/** localStorage as a small JSON store; empty when it's unavailable. */
export const phone = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* full or unavailable */ } },
};

const COOKS = 'plates:cooks';

/** Keep a cook here, pending until Plates has it. */
export function keep(store, run, pending, now = Date.now()) {
  const all = store.get(COOKS) ?? {};
  all[run.id] = { run, pending, at: now };
  store.set(COOKS, all);
}

/** The cooks still waiting to reach Plates. */
export function pendingRuns(store) {
  return Object.values(store.get(COOKS) ?? {}).filter((c) => c.pending).map((c) => c.run);
}

/** The latest cook of this recipe kept here from the last two days, or null. */
export function keptRun(store, recipeId, now = Date.now()) {
  return Object.values(store.get(COOKS) ?? {})
    .filter((c) => Number(c.run.recipe_id) === Number(recipeId) && now - c.at < RESUME_MS)
    .sort((a, b) => b.at - a.at)[0]?.run ?? null;
}

/** Plates has no open cook of this recipe (it was weighed): drop the ones kept that were sent. */
export function forgetSent(store, recipeId) {
  const all = store.get(COOKS) ?? {};
  for (const [id, c] of Object.entries(all)) {
    if (!c.pending && Number(c.run.recipe_id) === Number(recipeId)) delete all[id];
  }
  store.set(COOKS, all);
}

// ---- the database --------------------------------------------------------------

/**
 * Whether the signed-in person uses Plates. With no signal, the last answer
 * for this email stands, so cooking for Plates works offline too.
 */
export async function isMember(supabase, store = phone) {
  const { data: { session } = {} } = await supabase.auth.getSession();
  const key = `plates:member:${String(session?.user?.email ?? '').toLowerCase()}`;
  if (!session) return false;
  const { data, error } = await supabase.schema('plates').rpc('is_member');
  if (error) return store.get(key) === true;
  store.set(key, data === true);
  return data === true;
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

const FOOD_COLUMNS = ['id', 'name', 'brand', 'serving_qty', 'serving_unit', 'serving_size', 'serving_size_unit', 'owner_email', ...FOOD_FIGURES].join(', ');

/** The household's remembered products (plates.ingredient_products), live ones only. */
export async function loadProducts(supabase) {
  const { data, error } = await supabase.schema('plates').from('ingredient_products')
    .select('id, owner_email, ingredient_key, food_id, name, basis, per100, updated_at')
    .is('deleted_at', null);
  if (error) throw error;
  return data ?? [];
}

/** The household's foods whose name or brand has `query` in it, up to 20, by name. */
export async function searchFoods(supabase, query) {
  const term = String(query ?? '').replace(/[%_,()"\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!term) return [];
  const { data, error } = await supabase.schema('plates').from('foods')
    .select(FOOD_COLUMNS)
    .is('deleted_at', null)
    .or(`name.ilike."%${term}%",brand.ilike."%${term}%"`)
    .order('name')
    .limit(20);
  if (error) throw error;
  return data ?? [];
}

/**
 * Keep `food` as the household's product for ingredient `key`: the live row for
 * it is updated (its id and owner kept), else a new one is made with `id`.
 * updated_at moves on every write because Plates syncs by it. Returns the row.
 */
export async function rememberProduct(supabase, key, food, rows, id, now = new Date()) {
  const per = per100OfFood(food);
  if (!per) throw new Error("That food doesn't say how much a serving is.");
  const fields = {
    ingredient_key: key, food_id: food.id, name: productName(food),
    basis: per.basis, per100: per.per100, updated_at: now.toISOString(),
  };
  const existing = productFor(key, rows);
  const table = supabase.schema('plates').from('ingredient_products');
  const { error } = existing
    ? await table.update(fields).eq('id', existing.id)
    : await table.insert({ id, ...fields });
  if (error) throw error;
  return existing ? { ...existing, ...fields } : { id, ...fields };
}

/** Back to the generic match: the household's pick for `key` is soft-deleted. Returns its id, or null. */
export async function forgetProduct(supabase, key, rows, now = new Date()) {
  const existing = productFor(key, rows);
  if (!existing) return null;
  const at = now.toISOString();
  const { error } = await supabase.schema('plates').from('ingredient_products')
    .update({ deleted_at: at, updated_at: at }).eq('id', existing.id);
  if (error) throw error;
  return existing.id;
}

/**
 * A food that never said how much a serving is, told once: kept on the food
 * where the household may change it. Returns the food with it either way.
 */
export async function saveServing(supabase, food, size, unit, now = new Date()) {
  const fields = { serving_size: Number(size), serving_size_unit: unit };
  // Someone else's food isn't ours to change (RLS leaves it as it is); this cook uses the weight anyway.
  const { error } = await supabase.schema('plates').from('foods')
    .update({ ...fields, updated_at: now.toISOString() }).eq('id', food.id);
  if (error) throw error;
  return { ...food, ...fields };
}
