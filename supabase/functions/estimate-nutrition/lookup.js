// Working a recipe's nutrition out from its ingredient lines with Plates' own
// add-up, workOut in Plates' measures.js, on the household's shared food data
// (lookup-usda's reference mode: the nutrition and weights Plates has kept).
// A food with no nutrition kept yet is looked up through lookup-usda (USDA
// first, FatSecret when USDA has nothing). Only the lines still not worked out
// ("1 package taco seasoning", a food nobody has) go to the AI. A line with no
// amount ("salt to taste") counts as nothing, as in Plates.
//
// Plain JS with everything that reaches out passed in, so the node tests can
// run it with stand-ins.

const post = (fetchFn, url, authorization, apikey, body) => fetchFn(url, {
  method: "POST",
  headers: { Authorization: authorization, apikey, "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/**
 * Look one ingredient up through lookup-usda as the caller, so its editor check
 * applies. Resolves its best match ({ name, per100, source }) or null.
 */
export function ingredientLookup({ fetchFn = fetch, url, authorization, apikey }) {
  return async (key) => {
    try {
      const res = await post(fetchFn, url, authorization, apikey, { mode: "ingredient", query: key, fatsecret: true });
      if (!res.ok) return null;
      const body = await res.json();
      return body?.results?.[0] ?? null;
    } catch (_) {
      return null;
    }
  };
}

/**
 * The shared food data from lookup-usda's reference mode, as the caller:
 * { nutrition, measures }, both empty when it can't be had.
 */
export function referenceLoader({ fetchFn = fetch, url, authorization, apikey }) {
  return async () => {
    try {
      const res = await post(fetchFn, url, authorization, apikey, { mode: "reference" });
      if (!res.ok) return { nutrition: [], measures: [] };
      const body = await res.json();
      return { nutrition: body?.nutrition ?? [], measures: body?.measures ?? [] };
    } catch (_) {
      return { nutrition: [], measures: [] };
    }
  };
}

/**
 * Add the recipe up, per serving.
 *
 * deps: m, Plates' measures.js (workOut, FIGURES, PLACES); reference() as
 * referenceLoader makes; lookUp(key) as ingredientLookup makes;
 * estimateLines(texts) resolving the AI's whole-line figures in the same order
 * (it throws when the AI fails).
 *
 * Resolves null when the recipe has no ingredient lines read, for the caller
 * to estimate it all as before. Otherwise { perServing, source, lines }: source
 * 'ingredients' when no line needed the AI, 'gemini' when every counted line
 * did, 'lookup' in between; lines say how each was counted.
 */
export async function workOut(recipe, servings, deps) {
  const { m } = deps;
  const ref = await deps.reference();
  const nutrition = [...ref.nutrition];
  const learned = ref.measures;
  const whole = { ...recipe, servings_count: servings };

  let w = m.workOut(whole, nutrition, learned);
  if (!w.lines.length) return null;

  // Foods with no nutrition kept yet, each looked up once.
  const now = new Date().toISOString();
  const found = await Promise.all(w.needNutrition.map(async (k) => [k, await deps.lookUp(k)]));
  for (const [k, hit] of found) {
    if (hit) nutrition.push({ ingredient_key: k, per100: hit.per100, usda_name: hit.name ?? null, source: hit.source ?? "usda", updated_at: now });
  }
  if (found.some(([, hit]) => hit)) w = m.workOut(whole, nutrition, learned);

  const text = (l) => String(recipe.ingredients?.[l.i] ?? "").trim() || l.name;
  const rest = w.lines.filter((l) => l.waiting);
  const estimates = rest.length ? await deps.estimateLines(rest.map(text)) : [];

  // What Plates' add-up makes of the lines it could work out, as a total (one
  // serving), plus the AI's figures for the rest.
  const left = new Set(rest.map((l) => l.i));
  const counted = w.lines.filter((l) => l.counted);
  const items = (recipe.ingredient_items ?? []).map((it, i) => (left.has(i) ? null : it));
  const part = counted.some((l) => !left.has(l.i))
    ? m.workOut({ ...recipe, ingredient_items: items, servings_count: 1 }, nutrition, learned).perServing
    : null;
  // A figure is known only when every part of it is: one the add-up left
  // unknown (a match without it) or the AI didn't give stays unknown, rather
  // than quietly smaller.
  const perServing = {};
  for (const f of m.FIGURES) {
    const parts = [...(part ? [part[f]] : []), ...estimates.map((e) => e?.[f])];
    const known = parts.length && parts.every((v) => v != null && Number.isFinite(Number(v)));
    const dp = 10 ** m.PLACES[f];
    perServing[f] = known ? Math.round((parts.reduce((a, v) => a + Number(v), 0) / servings) * dp) / dp : null;
  }

  const lines = w.lines.map((l) => {
    if (left.has(l.i)) return { i: l.i, text: text(l), how: "ai", grams: l.grams, match: null };
    if (!l.counted) return { i: l.i, text: text(l), how: "none", grams: null, match: null };
    return { i: l.i, text: text(l), how: l.source, grams: l.grams, match: l.match ?? null };
  });
  const source = !rest.length ? "ingredients" : rest.length === counted.length ? "gemini" : "lookup";
  return { perServing, source, lines };
}
