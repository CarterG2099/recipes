// kroger.js — prices at one Smith's (or any Kroger store), from Kroger's public
// API. It is free, 10,000 product searches a day, and needs an app's client id
// and secret (KROGER_CLIENT_ID, KROGER_CLIENT_SECRET) for a token. Prices come
// back only for a store named by its locationId.

const API = "https://api.kroger.com/v1";
const TIMEOUT_MS = 30_000;

/** Why a Kroger call failed. Never holds the secret. */
export class KrogerError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

async function call(url, init, fetch) {
  let res, body;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    body = await res.json();
  } catch (e) {
    throw new KrogerError("error", `Kroger didn't answer (${e?.name ?? "error"})`);
  }
  if (!res.ok) throw new KrogerError("error", `Kroger ${res.status}: ${body?.error_description ?? body?.errors?.reason ?? body?.error ?? "no reason given"}`);
  return body;
}

/** A token for product searches, good for about half an hour. */
export async function krogerToken({ clientId, clientSecret, fetch = globalThis.fetch }) {
  const body = await call(`${API}/connect/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${clientId}:${clientSecret}`)}` },
    body: "grant_type=client_credentials&scope=product.compact",
  }, fetch);
  if (!body?.access_token) throw new KrogerError("error", "Kroger gave no token");
  return body.access_token;
}

// Kroger's everyday brands. Simple Truth (organic) and Private Selection
// (premium) are Kroger's too, but cost more, so they aren't preferred.
const STORE_BRANDS = /^(?:kroger|smart way|home chef|heritage farm)\b/i;

/**
 * Kroger's products in the shape the lookup uses, like walmart.js gives:
 * [{ name, price, unit_price, in_stock, store_brand }]. The name carries the
 * size ("Kroger Black Beans, 15.5 oz") so a picked size can be checked against
 * it. The sale price is used while there is one. Ones sold by weight are
 * priced by the pound, as "$2.99/lb".
 */
export function krogerProducts(body) {
  return (body?.data ?? []).flatMap((p) => {
    const item = (p.items ?? [])[0];
    const regular = Number(item?.price?.regular);
    const promo = Number(item?.price?.promo);
    const price = promo > 0 && promo < regular ? promo : regular;
    if (!p.description || !(price > 0)) return [];
    const byWeight = String(item?.soldBy ?? "").toUpperCase() === "WEIGHT";
    return [{
      name: [p.description, item?.size].filter(Boolean).join(", "),
      price,
      unit_price: byWeight ? `$${price}/lb` : null,
      in_stock: !/OUT_OF_STOCK/i.test(String(item?.inventory?.stockLevel ?? "")),
      store_brand: STORE_BRANDS.test(String(p.brand ?? "")),
    }];
  });
}

/** What the store sells for `query`, priced there. Kroger takes at most 8 words. */
export async function searchKroger(query, locationId, { token, fetch = globalThis.fetch }) {
  const term = String(query).trim().split(/\s+/).slice(0, 8).join(" ");
  const params = new URLSearchParams({ "filter.term": term, "filter.locationId": locationId, "filter.limit": "24" });
  const body = await call(`${API}/products?${params}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, fetch);
  return krogerProducts(body);
}

/** Stores near a zip code, to find the Smith's to use: [{ locationId, name, address }]. */
export async function krogerStores(zip, { token, fetch = globalThis.fetch }) {
  const params = new URLSearchParams({ "filter.zipCode.near": String(zip), "filter.limit": "10" });
  const body = await call(`${API}/locations?${params}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }, fetch);
  return (body?.data ?? []).map((l) => ({
    locationId: l.locationId,
    name: l.name,
    address: [l.address?.addressLine1, l.address?.city].filter(Boolean).join(", "),
  }));
}
