// Tidy what the receipt reader returned before it is saved for review: numbers
// as numbers, one row per product, and every match pointing at a real price.
// Plain JS (no Deno APIs) so tests/receipt.test.mjs can run it under node.

function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const n = parseFloat(String(v ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

const key = (name, size) => `${String(name).trim().toLowerCase()}|${String(size ?? '').trim().toLowerCase()}`;

/**
 * raw: { store, purchased_on, items: [{ name, size, qty, price, match_id }] }
 *   where price is for ONE unit (the reader is asked to divide line totals).
 * prices: the household's list, [{ id, name, size }].
 * Returns { store, purchased_on, items } with:
 *   - items without a name or a price dropped, qty defaulting to 1,
 *   - prices rounded to cents,
 *   - match_id kept only if it is a real price id, else an exact name+size
 *     match, else null,
 *   - a product bought on two lines kept once (the later line wins).
 */
export function tidyReceipt(raw, prices = []) {
  const ids = new Set(prices.map((p) => p.id));
  const byKey = new Map(prices.map((p) => [key(p.name, p.size), p.id]));
  const out = new Map();
  for (const it of Array.isArray(raw?.items) ? raw.items : []) {
    const name = String(it?.name ?? '').trim();
    const price = toNumber(it?.price);
    if (!name || price == null || price < 0) continue;
    const size = String(it?.size ?? '').trim() || null;
    const qty = toNumber(it?.qty);
    const given = toNumber(it?.match_id);
    const match_id = given != null && ids.has(given) ? given : (byKey.get(key(name, size)) ?? null);
    out.set(key(name, size), { name, size, qty: qty && qty > 0 ? qty : 1, price: Math.round(price * 100) / 100, match_id });
  }
  const date = String(raw?.purchased_on ?? '');
  return {
    store: String(raw?.store ?? '').trim() || 'Walmart',
    purchased_on: /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date)) ? date : null,
    items: [...out.values()],
  };
}
