/**
 * prices.js — the parts of the Prices page that don't need the browser:
 * comparing a read receipt with the price list, turning what was approved into
 * writes, and formatting money.
 */

export function fmtMoney(n) {
  return n == null || n === '' || Number.isNaN(Number(n)) ? '' : `$${Number(n).toFixed(2)}`;
}

/** "+$0.15" / "−$0.10" for a price change. */
export function fmtChange(before, after) {
  const d = Math.round((Number(after) - Number(before)) * 100) / 100;
  return `${d >= 0 ? '+' : '−'}$${Math.abs(d).toFixed(2)}`;
}

/**
 * One row per receipt item, compared with the price list:
 *   kind 'new'    — not on the list yet
 *        'change' — on the list at a different price (old is the list price)
 *        'same'   — on the list at this price
 */
export function reviewRows(items, prices) {
  const byId = new Map((prices || []).map((p) => [p.id, p]));
  return (items || []).map((it, key) => {
    const match = it.match_id != null ? byId.get(it.match_id) : null;
    const kind = !match ? 'new' : Math.abs(Number(match.price) - Number(it.price)) < 0.005 ? 'same' : 'change';
    return { key, name: it.name, size: it.size ?? null, qty: it.qty ?? 1, price: Number(it.price), kind, match: match ?? null, old: match ? Number(match.price) : null };
  });
}

/**
 * The writes for approving a receipt. `chosen` holds the keys of the new and
 * changed rows the person kept. Unchanged rows are always refreshed to the
 * receipt's date, since seeing the same price again is still news. Every write
 * carries the receipt's store, so a WinCo receipt doesn't save its prices as
 * the table's default, Walmart.
 * Returns { updates: [{ id, price, store, seen_on }], inserts: [{ name, size, price, store, seen_on }] }.
 */
export function approvalWrites(rows, chosen, seenOn, store) {
  const updates = [];
  const inserts = [];
  for (const r of rows) {
    if (r.kind === 'same') updates.push({ id: r.match.id, price: r.price, store, seen_on: seenOn });
    else if (!chosen.includes(r.key)) continue;
    else if (r.kind === 'change') updates.push({ id: r.match.id, price: r.price, store, seen_on: seenOn });
    else inserts.push({ name: r.name, size: r.size, price: r.price, store, seen_on: seenOn });
  }
  return { updates, inserts };
}

/** Prices whose name or size contains every word of the search. */
export function filterPrices(list, search) {
  const words = String(search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return (list || []).filter((p) => {
    const hay = `${p.name} ${p.size ?? ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
