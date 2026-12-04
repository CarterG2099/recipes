// Working a recipe's nutrition out from its ingredient lines, the way Plates'
// Work it out does and with Plates' own code: each line read and weighed by
// Plates' measures.js, then looked up per 100 g through Plates' lookup-usda
// (USDA first, FatSecret when USDA has nothing). Only the lines neither finds,
// or that can't be weighed ("1 package", "salt to taste"), go to the AI.
//
// Plain JS with everything that reaches out passed in, so the node tests can
// run it with stand-ins.

export const FIGURES = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"];
// As Plates rounds them.
const PLACES = { calories: 0, sodium_mg: 0, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 };
const round = (n, dp) => Math.round(n * 10 ** dp) / 10 ** dp;

/**
 * Look one ingredient up through lookup-usda as the caller, so its editor check
 * applies. Resolves its best match ({ name, per100, source }) or null.
 */
export function ingredientLookup({ fetchFn = fetch, url, authorization, apikey }) {
  return async (key) => {
    try {
      const res = await fetchFn(url, {
        method: "POST",
        headers: { Authorization: authorization, apikey, "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "ingredient", query: key, fatsecret: true }),
      });
      if (!res.ok) return null;
      const body = await res.json();
      return body?.results?.[0] ?? null;
    } catch (_) {
      return null;
    }
  };
}

/**
 * Add the recipe up, per serving.
 *
 * deps: nutritionLines and gramsOf (Plates' measures.js), lookUp(key) as
 * ingredientLookup makes, estimateLines(texts) resolving the AI's whole-line
 * figures in the same order (it throws when the AI fails).
 *
 * Resolves null when the recipe has no ingredient lines read into amounts, for
 * the caller to estimate it all as before. Otherwise { perServing, source,
 * lines }: source 'ingredients' when every line was found, 'gemini' when none
 * was, 'lookup' in between; lines say how each was counted.
 */
export async function workOut(recipe, servings, deps) {
  const lines = deps.nutritionLines(recipe);
  if (!lines.length) return null;
  const text = (l) => String(recipe.ingredients?.[l.i] ?? "").trim() || l.name;

  const weighed = lines.map((l) => {
    const g = l.qty == null ? { grams: null } : deps.gramsOf(l.qty, l.unit, l.key);
    return { ...l, grams: g.grams ?? null };
  });
  // The same ingredient on two lines is looked up once.
  const keys = [...new Set(weighed.filter((l) => l.grams != null).map((l) => l.nutritionKey))];
  const found = new Map(await Promise.all(keys.map(async (k) => [k, await deps.lookUp(k)])));
  const rest = weighed.filter((l) => l.grams == null || !found.get(l.nutritionKey));
  const estimates = rest.length ? await deps.estimateLines(rest.map(text)) : [];

  const totals = Object.fromEntries(FIGURES.map((f) => [f, null]));
  const add = (f, v) => {
    if (v != null && Number.isFinite(Number(v))) totals[f] = (totals[f] ?? 0) + Number(v);
  };
  const out = [];
  for (const l of weighed) {
    const match = l.grams != null ? found.get(l.nutritionKey) : null;
    const grams = l.grams == null ? null : round(l.grams, 0);
    if (match) {
      // A figure the source doesn't give adds nothing, as in Plates.
      for (const f of FIGURES) add(f, match.per100?.[f] == null ? null : (l.grams / 100) * Number(match.per100[f]));
      out.push({ i: l.i, text: text(l), how: match.source ?? "usda", grams, match: match.name ?? null });
    } else {
      const e = estimates[rest.indexOf(l)] ?? null;
      for (const f of FIGURES) add(f, e?.[f]);
      out.push({ i: l.i, text: text(l), how: "ai", grams, match: null });
    }
  }

  const perServing = Object.fromEntries(
    FIGURES.map((f) => [f, totals[f] == null ? null : round(totals[f] / servings, PLACES[f])]),
  );
  const source = !rest.length ? "ingredients" : rest.length === weighed.length ? "gemini" : "lookup";
  return { perServing, source, lines: out };
}
