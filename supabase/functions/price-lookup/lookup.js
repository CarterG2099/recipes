// lookup.js — price-lookup's work, kept apart from the Deno wiring so the tests
// can run it: having Gemini pick the product that fits an ingredient from a
// store's search (Walmart or Smith's), and the steps of looking up one food.

/** The stores whose lookups use up SerpApi's monthly searches; Smith's (Kroger's API) doesn't. */
export const SERPAPI_STORES = ["Walmart"];
/** Leave this many of the month's searches for asking Claude. */
export const SEARCH_FLOOR = 50;
/** Refreshing old prices stops sooner, so new recipes still get theirs. */
export const REFRESH_FLOOR = 80;
export const LOW_PAUSE_MINUTES = 24 * 60;
/** Under an hour, so a retry's search is still in SerpApi's cache, which is free. */
export const BUSY_PAUSE_MINUTES = 45;
export const ERROR_PAUSE_MINUTES = 10;
/** For one model: one that hangs must leave time for the next. */
export const MODEL_TIMEOUT_MS = 15_000;
export const PICK_DEADLINE_MS = 60_000;

export const PICK_PROMPT =
  "You pick which grocery product a home cook would buy for a recipe " +
  "ingredient, so its price can be used to cost the recipe. You are given the " +
  "ingredient, how the recipes word it, and numbered products from one " +
  "grocery store.\n\n" +
  "Rules, in order:\n" +
  "1. It must be that food, in the form the recipe uses (fresh, frozen, " +
  "canned or dried; whole, not a snack, mix or flavored version of it).\n" +
  "2. If \"already buys\" is given, pick only that same product, else null.\n" +
  "3. If \"how this household shops\" is given, follow it over the rules below.\n" +
  "4. Prefer products in stock.\n" +
  "5. Prefer the store's own brand (store_brand: true) whenever it has one that fits. " +
  "For fresh produce and meat, where it has none, take the plain store one.\n" +
  "6. Prefer a regular product over an organic one, unless the recipe asks for organic.\n" +
  "7. Pick the size a household buys to keep on hand: a gallon of milk, a tub of " +
  "yogurt, a full bag, box or jar; not a single-serve cup or snack pack, and not a " +
  "bulk or multi-pack one.\n" +
  "Use null when nothing fits, or it isn't something you buy (\"reserved pasta water\").\n\n" +
  "Return ONLY a JSON object: {\"pick\": number or null, \"by_weight\": boolean, \"size\": string or null}. " +
  "by_weight is true when the product is sold by weight, so its weight varies " +
  "(a range like \"2.5 - 4 lb\", or loose produce priced per lb). Otherwise size is the " +
  "package size as its name gives it, like \"15 oz\", \"1 gal\" or \"12 ct\", or \"each\" for a single item.";

/** Why a pick failed: "busy" (quota or overload: wait) or "error". */
export class PickError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

/** "$2.67/lb" or "12.4 ¢/oz" → { price: 2.67, size: "per lb" }, or null. */
export function perUnit(text) {
  const m = /^\s*(\$)?\s*(\d+(?:\.\d+)?)\s*(¢)?\s*\/\s*(lb|oz)\s*$/i.exec(text ?? "");
  if (!m || !m[1] === !m[3]) return null;
  const each = Number(m[2]) / (m[3] ? 100 : 1);
  const perLb = m[4].toLowerCase() === "oz" ? each * 16 : each;
  return { price: Math.round(perLb * 100) / 100, size: "per lb" };
}

/**
 * Gemini's answer as a price to save, { name, size, price }, or null for no
 * fit. A size has to come from the product's name (or be a single one), so a
 * made-up one is never saved.
 */
export function pricedPick(answer, products) {
  const product = Number.isInteger(answer?.pick) ? products[answer.pick - 1] : null;
  if (!product) return null;
  if (answer.by_weight === true) {
    const unit = perUnit(product.unit_price);
    return unit && { name: product.name, ...unit };
  }
  // The measures can't read "20 servings", and would cost one scoop as the whole
  // tub; a count they can.
  const size = String(answer.size ?? "").trim().replace(/\bservings?\b/i, "ct");
  const inName = new Set(product.name.match(/\d+(?:\.\d+)?/g) ?? []);
  if (!size || !(size.match(/\d+(?:\.\d+)?/g) ?? []).every((n) => n === "1" || inName.has(n))) return null;
  return { name: product.name, size, price: product.price };
}

export function pickRequest(food, products) {
  const about = { ingredient: food.ingredient_key, in_recipes: (food.lines ?? []).slice(0, 5) };
  if (food.product_name) about["already buys"] = [food.product_name, food.product_size].filter(Boolean).join(", ");
  if (food.shop_notes) about["how this household shops"] = food.shop_notes;
  return [
    { text: PICK_PROMPT },
    { text: JSON.stringify({ ...about, products: products.map((p, i) => ({ number: i + 1, ...p })) }) },
  ];
}

/** Ask Gemini which product fits, trying each model in turn while they are busy or hang. */
export async function askPick(food, products, { apiKey, models, fetch = globalThis.fetch, deadline, modelTimeout = MODEL_TIMEOUT_MS }) {
  const body = JSON.stringify({
    contents: [{ parts: pickRequest(food, products) }],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  });
  let last = "";
  for (const model of models) {
    const limit = AbortSignal.timeout(modelTimeout);
    let r, data;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body,
        signal: deadline ? AbortSignal.any([deadline, limit]) : limit,
      });
      if (r.ok) data = await r.json();
    } catch (e) {
      last = `didn't answer (${e?.name ?? "error"})`;
      if (deadline?.aborted) break;
      continue;
    }
    if (r.ok) {
      try {
        return JSON.parse(data.candidates[0].content.parts[0].text);
      } catch (_) {
        throw new PickError("error", "Gemini's answer wasn't a pick");
      }
    }
    last = String(r.status);
    if (![404, 429, 503].includes(r.status)) throw new PickError("error", `Gemini ${r.status}`);
  }
  throw new PickError("busy", `Gemini ${last}`);
}

/**
 * Today's price of a saved product, { name, size }, from a search for it, or
 * null when that very product isn't there. One saved by the pound is priced by
 * the pound again.
 */
export function priceNow(saved, products) {
  const same = products.find((p) => p.name.toLowerCase() === saved.name.toLowerCase());
  if (!same) return null;
  return saved.size === "per lb" ? perUnit(same.unit_price)?.price ?? null : same.price;
}

/**
 * Look up the next food that has no looked-up price, if this month's searches
 * allow it; with none waiting, refresh the oldest price that is due. What it
 * needs (see index.ts):
 *   db.claim(stores)      → { book, store, store_id, ingredient_key, lines, product_name, product_size, shop_notes } or null
 *   db.save(food, price), db.none(food, note)
 *   db.giveBack(food)     — it didn't use up a try
 *   db.pause(minutes, stores) — those stores, in every book; the others go on
 *   db.claimRefresh(stores) → { store, store_id, name, size } or null; a miss isn't tried again for 10 days
 *   db.saveRefresh(product, price), db.pauseRefresh(minutes, stores)
 *   left()                → searches left this month
 *   search(query, store, store_id) → products; throws a WalmartError or KrogerError
 *   stores                → the stores set up here, e.g. ["Walmart", "Smith's"]
 *   pick(food, products)  → Gemini's answer; throws a PickError
 * Returns what happened, for the log.
 */
export async function lookNext(db, { left, search, pick, stores = ["Walmart"] }) {
  const remaining = await left();
  // Low on searches, only the stores that don't use them go on.
  const open = stores.filter((s) => !SERPAPI_STORES.includes(s) || remaining > SEARCH_FLOOR);
  if (!open.length) {
    await db.pause(LOW_PAUSE_MINUTES, stores);
    return { status: "low", left: remaining };
  }
  const food = await db.claim(open);
  if (!food) return refreshNext(db, { remaining, search, stores });
  const what = { food: food.ingredient_key, store: food.store };
  const query = food.product_name ? [food.product_name, food.product_size].filter(Boolean).join(" ") : food.ingredient_key;

  let products;
  try {
    products = await search(query, food.store, food.store_id);
  } catch (e) {
    // Another store's prices would use up a search per food for nothing.
    if (e?.kind === "store") await db.giveBack(food);
    await db.pause(e?.kind === "store" ? LOW_PAUSE_MINUTES : ERROR_PAUSE_MINUTES, [food.store]);
    return { status: "failed", ...what, error: String(e?.message ?? e) };
  }
  if (!products.length) {
    await db.none(food, "nothing found");
    return { status: "none", ...what };
  }

  let answer;
  try {
    answer = await pick(food, products);
  } catch (e) {
    if (e?.kind === "busy") {
      await db.giveBack(food);
      // Gemini picks for every store, so all of them wait.
      await db.pause(BUSY_PAUSE_MINUTES, stores);
    }
    return { status: e?.kind === "busy" ? "busy" : "failed", ...what, error: String(e?.message ?? e) };
  }
  const price = pricedPick(answer, products);
  if (!price) {
    await db.none(food, "nothing fits");
    return { status: "none", ...what };
  }
  await db.save(food, price);
  return { status: "found", ...what, ...price };
}

/** Lookups a run does at most; with pg_cron calling every minute, about 5 a minute. */
export const PER_RUN = 5;
/** No new lookup starts after this, so a run ends well inside the function's time. */
export const RUN_BUDGET_MS = 40_000;
const DONE = ["found", "none", "refreshed", "not refreshed"];

/**
 * Several lookups in a row, as lookNext, until one finds nothing to do or goes
 * wrong. SerpApi allows 50 searches an hour, so a store that uses it gets at
 * most the first lookup, and only on a run that is its turn (every other
 * minute); the others take the rest. Searches left is asked once a run.
 */
export async function lookMany(db, steps, { serpTurn = true, max = PER_RUN, budget = RUN_BUDGET_MS, now = Date.now } = {}) {
  let n;
  const left = async () => (n ??= await steps.left());
  const stores = steps.stores ?? ["Walmart"];
  const start = now();
  const results = [];
  for (let i = 0; i < max && now() - start < budget; i++) {
    const these = stores.filter((s) => !SERPAPI_STORES.includes(s) || (serpTurn && i === 0));
    if (!these.length) break;
    const result = await lookNext(db, { ...steps, left, stores: these });
    results.push(result);
    if (!DONE.includes(result.status)) break;
  }
  return results;
}

async function refreshNext(db, { remaining, search, stores }) {
  const open = stores.filter((s) => !SERPAPI_STORES.includes(s) || remaining > REFRESH_FLOOR);
  if (!open.length) {
    await db.pauseRefresh(LOW_PAUSE_MINUTES, stores);
    return { status: "low for refreshing", left: remaining };
  }
  const product = await db.claimRefresh(open);
  if (!product) return open.length < stores.length ? { status: "low for refreshing", left: remaining } : { status: "idle" };
  let products;
  try {
    products = await search(product.name, product.store, product.store_id);
  } catch (e) {
    await db.pause(e?.kind === "store" ? LOW_PAUSE_MINUTES : ERROR_PAUSE_MINUTES, [product.store]);
    return { status: "refresh failed", name: product.name, error: String(e?.message ?? e) };
  }
  const price = priceNow(product, products);
  if (price == null) return { status: "not refreshed", name: product.name };
  await db.saveRefresh(product, price);
  return { status: "refreshed", name: product.name, price };
}

/**
 * left() that also saves the count, for the Prices page's "searches left this
 * month". A save that fails is logged and doesn't stop the lookup.
 */
export function savingLeft(left, save) {
  return async () => {
    const n = await left();
    try {
      await save(n);
    } catch (e) {
      console.warn("price-lookup: couldn't save searches left", String(e?.message ?? e));
    }
    return n;
  };
}
