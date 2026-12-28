// estimate-nutrition — estimates a recipe's macros from its ingredient list with
// the Google Gemini API. By default it returns an unsaved draft for the edit
// form to review; the human corrects and saves, which is also the override
// mechanism — editing any number marks the row `manual`.
//
// With `save: true` and a `recipe_id` (the Calculate buttons on the browse list
// and recipe page) it saves the estimate onto the recipe itself, with the
// caller's JWT so RLS still decides. That work is handed to
// EdgeRuntime.waitUntil, so it finishes and saves even when the person leaves
// the page or the app before the reply arrives.
//
// Calculate adds the recipe up with Plates' own code (lookup.js): workOut from
// Plates' measures.js, on the food data Plates keeps (lookup-usda's reference
// mode), with foods nobody has kept looked up through lookup-usda, USDA first
// and FatSecret second. Only the lines still not worked out go to the AI, and
// a line with no amount counts as nothing, so a recipe adds up the same in both
// apps. A recipe whose lines haven't been read, or whose servings aren't known,
// is estimated by the AI as a whole, as before.
//
// Mirrors import-photo: editor-only via is_editor() with the caller's JWT, the
// Gemini key from the GEMINI_API_KEY function secret, the same model fallback.
//
// The model is asked for a PER-INGREDIENT breakdown and nothing else. Totals
// and per-serving figures are summed and divided here, in code, so a wrong
// number can always be traced to the ingredient that caused it and the three
// levels can never disagree with each other.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { saveEstimate } from "./save.js";
import { ingredientLookup, referenceLoader, workOut } from "./lookup.js";
// Plates' measures.js. The recipe page loads it from plates.cartergividen.com,
// but Supabase won't bundle an import from there, so this takes the same file
// from Plates' repo through jsDelivr, pinned to the commit plates.cartergividen.com
// serves (they were byte-for-byte the same on 2026-12-28). Move the pin, and
// redeploy, when Plates changes it.
import * as measures from "https://cdn.jsdelivr.net/gh/CarterG2099/plates@aa2adc9c5a2795409c920c7fbf56efeaf11e4814/docs/js/measures.js";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

const MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"] as const;
type Macro = typeof MACROS[number];
type Row = Record<Macro, number | null>;

const PROMPT =
  "You are a nutritionist estimating the nutrition of a home recipe from its " +
  "ingredient list. For EACH ingredient line, estimate the nutrition of the " +
  "WHOLE quantity stated on that line, as it goes into the recipe — not per " +
  "100 g and not per serving. Use standard reference values (USDA) and typical " +
  "densities for volume measures. If a line is not food (a heading, 'salt to " +
  "taste', water, a garnish with negligible nutrition) return zeros for it and " +
  "say so in the note. If a quantity is missing or vague, assume a typical " +
  "amount for a recipe of this kind and say what you assumed in the note. " +
  "Return exactly one entry per ingredient line, in the same order, and keep " +
  "the `ingredient` text identical to the input line.";

// Structured output. A schema means no fence-stripping and no missing keys,
// and it forces one row per ingredient rather than a prose summary.
const SCHEMA = {
  type: "OBJECT",
  properties: {
    ingredients: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          ingredient: { type: "STRING" },
          calories: { type: "NUMBER" },
          protein_g: { type: "NUMBER" },
          carbs_g: { type: "NUMBER" },
          fat_g: { type: "NUMBER" },
          fiber_g: { type: "NUMBER" },
          sodium_mg: { type: "NUMBER" },
          note: { type: "STRING" },
        },
        required: ["ingredient", "calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"],
      },
    },
    servings_guess: {
      type: "NUMBER",
      description: "How many servings this recipe most likely makes, if the request did not say.",
    },
  },
  required: ["ingredients"],
};

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

function sum(rows: Row[]): Row {
  const out = {} as Row;
  for (const m of MACROS) {
    // A total is only known when every part is. One unknown ingredient makes
    // the total unknown rather than quietly smaller.
    const parts = rows.map((r) => r[m]);
    out[m] = parts.some((v) => v == null) ? null : round(parts.reduce((a, b) => a! + b!, 0)!, 1);
  }
  return out;
}

// Per serving, kept to Plates' places (calories and sodium whole numbers).
function divide(totals: Row, by: number): Row {
  const out = {} as Row;
  for (const m of MACROS) out[m] = totals[m] == null ? null : round(totals[m]! / by, measures.PLACES[m]);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const authHeader = req.headers.get("Authorization") ?? "";
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );
  const { data: isEditor } = await supabase.rpc("is_editor");
  if (!isEditor) return json({ error: "Not authorized to estimate nutrition" }, 403);

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "Nutrition estimates aren't configured yet (missing GEMINI_API_KEY)." }, 503);

  let title = "";
  let ingredients: string[] = [];
  let servingsCount: number | null = null;
  let save = false;
  let recipeId: number | null = null;
  let items: unknown[] | null = null;
  try {
    const body = await req.json();
    title = String(body?.title ?? "").trim();
    ingredients = Array.isArray(body?.ingredients)
      ? body.ingredients.map((s: unknown) => String(s).trim()).filter(Boolean)
      : [];
    servingsCount = num(body?.servings_count);
    save = body?.save === true;
    recipeId = num(body?.recipe_id);
    items = Array.isArray(body?.ingredient_items) ? body.ingredient_items : null;
  } catch (_) { /* falls through to the empty check */ }
  if (!ingredients.length) return json({ error: "No ingredients to estimate from." }, 400);
  if (save && recipeId == null) return json({ error: "Which recipe? (recipe_id is missing)" }, 400);

  if (!save) {
    // The edit page's Re-estimate sends the form's lines read into amounts
    // (ingredient_items, one per line): they are added up the way Calculate
    // does, unsaved, for the person to check. Without them, or without the
    // servings, the AI estimates the whole recipe as before.
    if (items && items.length === ingredients.length && servingsCount) {
      const r = await addUp({ title, ingredients, ingredient_items: items }, servingsCount, authHeader, apiKey, title);
      if (r) return json(r.body, r.status);
    }
    const r = await estimate(apiKey, title, ingredients, servingsCount);
    return json(r.body, r.status);
  }

  const work = calculate(supabase, authHeader, apiKey, recipeId!, title, ingredients, servingsCount);
  EdgeRuntime.waitUntil(work);
  const r = await work;
  return json(r.body, r.status);
});

type Reply = { status: number; body: Record<string, unknown> };
const reply = (body: Record<string, unknown>, status = 200): Reply => ({ status, body });

/** Calculate: work the recipe out from its lines and save it. */
async function calculate(
  // deno-lint-ignore no-explicit-any
  supabase: any, authHeader: string, apiKey: string, recipeId: number,
  title: string, ingredients: string[], servingsCount: number | null,
): Promise<Reply> {
  const save = async (draft: Record<string, unknown>) => {
    try {
      return reply({ ...draft, ...(await saveEstimate(supabase, recipeId, draft)) });
    } catch (e) {
      console.error("save failed", recipeId, String(e));
      return reply({ error: `Couldn't save the numbers: ${(e as Error).message}` }, 500);
    }
  };

  const { data: recipe } = await supabase.from("recipes")
    .select("id, title, ingredients, ingredient_items").eq("id", recipeId).maybeSingle();
  if (recipe && servingsCount) {
    const r = await addUp(recipe, servingsCount, authHeader, apiKey, title);
    if (r) return r.status === 200 ? save(r.body) : r;
  }

  // No lines read into amounts, or the servings not known: the AI estimates the
  // whole recipe (and guesses the servings), as before.
  const r = await estimate(apiKey, title, ingredients, servingsCount);
  return r.status === 200 ? save(r.body) : r;
}

/**
 * Plates' add-up (lookup.js) on a recipe's lines: the per-serving draft, a
 * failure, or null when none of its lines were read into amounts.
 */
async function addUp(
  // deno-lint-ignore no-explicit-any
  recipe: any, servingsCount: number, authHeader: string, apiKey: string, title: string,
): Promise<Reply | null> {
  const asCaller = {
    url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/lookup-usda`,
    authorization: authHeader,
    apikey: Deno.env.get("SUPABASE_ANON_KEY")!,
  };
  const lookUp = ingredientLookup(asCaller);
  const reference = referenceLoader(asCaller);
  const estimateLines = async (texts: string[]) => {
    const r = await estimate(apiKey, recipe.title || title, texts, servingsCount);
    if (r.status !== 200) throw new Error(String(r.body.error ?? "The estimator failed."));
    return r.body.ingredients as Record<string, number | null>[];
  };
  let worked;
  try {
    worked = await workOut(recipe, servingsCount, { m: measures, reference, lookUp, estimateLines });
  } catch (e) {
    return reply({ error: (e as Error).message }, 502);
  }
  if (!worked) return null;
  return reply({
    servings_count: servingsCount,
    per_serving: worked.perServing,
    serving_grams: worked.servingGrams,
    label_nutrients: worked.label,
    source: worked.source,
    lines: worked.lines,
  });
}

async function estimate(
  apiKey: string, title: string, ingredients: string[], servingsCount: number | null,
): Promise<Reply> {
  const request =
    `Recipe: ${title || "(untitled)"}\n` +
    (servingsCount ? `Makes ${servingsCount} servings.\n` : "The number of servings is not known; include your best guess as servings_guess.\n") +
    "Ingredients, one per line:\n" +
    ingredients.map((s, i) => `${i + 1}. ${s}`).join("\n");

  const payload = {
    contents: [{ parts: [{ text: PROMPT }, { text: request }] }],
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: SCHEMA,
      temperature: 0,
    },
  };

  // Same fallback ladder as import-photo: retry a 503, step past 404/429, stop
  // on anything else.
  const MODELS = [...new Set([
    MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite",
    "gemini-3.5-flash", "gemini-3.5-flash-lite",
  ])];
  let resp: Response | null = null;
  let lastStatus = 0;
  let lastDetail = "";

  for (const model of MODELS) {
    let hardError = false;
    for (let attempt = 0; attempt < 2 && !resp; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500 * attempt));
      let r: Response;
      try {
        r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
        );
      } catch (_) {
        lastStatus = 0; lastDetail = "network error"; continue;
      }
      if (r.ok) { resp = r; break; }
      lastStatus = r.status;
      lastDetail = (await r.text()).slice(0, 300);
      if (r.status === 503) continue;
      if (r.status === 404 || r.status === 429) break;
      hardError = true; break;
    }
    if (resp || hardError) break;
  }

  if (!resp) {
    console.error("Gemini HTTP", lastStatus, lastDetail);
    const friendly = lastStatus === 503
      ? "The estimator is busy right now — please try again in a moment."
      : `Nutrition estimator error (${lastStatus}): ${lastDetail}`;
    return reply({ error: friendly }, 502);
  }

  let parsed: { ingredients?: unknown[]; servings_guess?: unknown };
  try {
    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (!text) {
      const reason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason || "empty response";
      return reply({ error: `The estimator returned nothing (${reason}).` }, 502);
    }
    parsed = JSON.parse(text);
  } catch (e) {
    console.error("Gemini parse error", String(e));
    return reply({ error: "Couldn't read an estimate back from the model." }, 502);
  }

  const rows = (Array.isArray(parsed.ingredients) ? parsed.ingredients : []).map((r) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {
      ingredient: String(row.ingredient ?? "").trim(),
      note: row.note ? String(row.note).trim() : null,
    };
    for (const m of MACROS) out[m] = num(row[m]);
    return out as Row & { ingredient: string; note: string | null };
  });

  if (!rows.length) return reply({ error: "The estimator returned no ingredients." }, 502);

  const totals = sum(rows);
  const servings = servingsCount ?? num(parsed.servings_guess) ?? null;
  const perServing = servings && servings > 0 ? divide(totals, servings) : null;

  const draft: Record<string, unknown> = {
    ingredients: rows,
    totals,
    servings_count: servings,
    servings_guessed: servingsCount == null && servings != null,
    per_serving: perServing,
  };

  if (rows.length !== ingredients.length) {
    draft.warning = `The estimate covers ${rows.length} of ${ingredients.length} ingredient lines — check the breakdown.`;
  } else if (!perServing) {
    draft.warning = "Enter how many servings this makes to get per-serving numbers.";
  }

  return reply(draft);
}
