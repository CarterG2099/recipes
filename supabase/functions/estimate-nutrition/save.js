// Saving an estimate onto the recipe, for the Calculate buttons. Plain JS so
// the node tests can run it with a stand-in client.

export const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"];

/** The recipes columns an estimate fills, or null without per-serving numbers. */
export function estimateColumns(draft, now = new Date()) {
  const per = draft?.per_serving;
  if (!per) return null;
  const out = { servings_count: draft.servings_count ?? null };
  for (const m of MACROS) out[m] = per[m] ?? null;
  // One serving's weight, when every line's weight was known; else unknown.
  out.serving_grams = draft.serving_grams ?? null;
  // The rest of the label (saturated fat, sugars, vitamins...), on the same terms.
  out.label_nutrients = draft.label_nutrients ?? null;
  // Worked out from the ingredients ('ingredients' or 'lookup'), else the AI's.
  out.nutrition_source = draft.source ?? "gemini";
  out.nutrition_updated_at = now.toISOString();
  return out;
}

/**
 * Write the estimate onto the recipe with the caller's client, so the recipes
 * update policy decides whether they may. Only a recipe that still has no
 * nutrition is written: numbers typed in while the estimate ran are kept.
 *
 * Returns { saved: true, update } or { saved: false, reason } where reason is
 * 'servings' (no per-serving numbers), 'has_nutrition' or 'not_allowed'.
 */
export async function saveEstimate(supabase, recipeId, draft, now = new Date()) {
  const update = estimateColumns(draft, now);
  if (!update) return { saved: false, reason: "servings" };

  let q = supabase.from("recipes").update(update).eq("id", recipeId);
  for (const m of MACROS) q = q.is(m, null);
  const { data, error } = await q.select("id");
  if (error) throw new Error(error.message);
  if (data?.length) return { saved: true, update };

  // Nothing matched: either it has numbers now, or the policy hid the row.
  const { data: row } = await supabase.from("recipes").select(MACROS.join(",")).eq("id", recipeId).maybeSingle();
  const has = !!row && MACROS.some((m) => row[m] != null);
  return { saved: false, reason: has ? "has_nutrition" : "not_allowed" };
}
