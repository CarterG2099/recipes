// walmart.js — prices at one Walmart store, from SerpApi's Walmart search. Used
// by the connector (tools.ts) and by price-lookup, which imports it from here.
//
// The free plan is 250 searches a month, shared by both. Its account page says
// how many are left, and asking that costs nothing, so each caller asks first
// and stops at its own floor.

const API = "https://serpapi.com";
const TIMEOUT_MS = 40_000;

/** Why a search failed: "store" (answered for another store) or "error". Never holds the key. */
export class WalmartError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

async function get(path, params, { apiKey, fetch = globalThis.fetch }) {
  let res, body;
  try {
    res = await fetch(`${API}/${path}?${new URLSearchParams({ ...params, api_key: apiKey })}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await res.json();
  } catch (e) {
    // The name only: a fetch error's message can carry the address, key and all.
    throw new WalmartError("error", `SerpApi didn't answer (${e?.name ?? "error"})`);
  }
  return { ok: res.ok, status: res.status, body };
}

const said = (body, apiKey) => String(body?.error ?? "no reason given").replaceAll(apiKey, "[key]");

/** Searches left this month. Throws rather than guess. */
export async function searchesLeft(options) {
  const { ok, status, body } = await get("account.json", {}, options);
  const left = body?.total_searches_left;
  if (!ok || !Number.isFinite(left)) throw new WalmartError("error", `SerpApi ${status}: ${said(body, options.apiKey)}`);
  return left;
}

/**
 * What Walmart itself sells for `query` at `storeId`, best match first:
 * [{ name, price, unit_price, in_stock, store_brand }] (store_brand: Great Value). Other sellers' items
 * and ones without a price are left out.
 */
export async function searchWalmart(query, storeId, options) {
  const { ok, status, body } = await get("search.json", { engine: "walmart", query, store_id: storeId }, options);
  if (body?.error && /any results/i.test(body.error)) return [];
  if (!ok || body?.error) throw new WalmartError("error", `SerpApi ${status}: ${said(body, options.apiKey)}`);
  // Its store setting has broken before and quietly given another store's prices.
  const at = body?.search_information?.location?.store_id;
  if (String(at) !== String(storeId)) throw new WalmartError("store", `SerpApi answered for store ${at ?? "unknown"}, not ${storeId}`);
  return (body.organic_results ?? [])
    .filter((r) => /^walmart(\.com)?$/i.test(r.seller_name ?? "") && r.title && r.primary_offer?.offer_price > 0)
    .map((r) => ({
      name: r.title,
      price: r.primary_offer.offer_price,
      unit_price: r.price_per_unit?.amount ?? null,
      in_stock: r.out_of_stock !== true,
      store_brand: /^great value\b/i.test(r.title),
    }));
}
