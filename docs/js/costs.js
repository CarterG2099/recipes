/**
 * costs.js — what a recipe's ingredients cost, worked out each time the recipe
 * is shown, from the recipe owner's price list and Plates' food measures, so
 * it is never out of date and nothing about it is stored on the recipe.
 *
 * A price is for a food: prices.ingredient_key names the food it is linked to,
 * keyed as Plates keys foods (foodKey). A price linked to nothing is matched to
 * an ingredient by name. The cost of a line is the share of the package it
 * uses: half a 24 oz tub is half its price.
 *
 * The arithmetic of sizes and weights is Plates' measures.js, loaded from
 * plates.cartergividen.com and passed in as `m`, so both apps convert a cup of
 * beans to grams the same way.
 */

import { fmtMoney } from './prices.js';

export const MEASURES_URL = 'https://plates.cartergividen.com/js/measures.js';

/** Plates' key for a food: lower case, trimmed, spaces collapsed. */
export function foodKey(name) {
  return String(name ?? '').toLowerCase().trim().replace(/\s+/g, ' ');
}

const newest = (a, b) => String(b.seen_on ?? '').localeCompare(String(a.seen_on ?? '')) || (b.id ?? 0) - (a.id ?? 0);
const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The price for food `key`: the one linked to it (the latest seen, if several),
 * else one linked to nothing whose name has a word starting with each word of
 * the food's (3+ letters: "frozen corn" matches "Frozen Sweet Corn"), the
 * shortest name first. Null when nothing fits.
 */
export function matchPrice(key, prices) {
  const list = prices || [];
  const linked = list.filter((p) => p.ingredient_key === key).sort(newest);
  if (linked.length) return linked[0];
  const words = key.split(/[^a-zà-ÿ0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return null;
  const res = words.map((w) => new RegExp(`(^|[^a-zà-ÿ0-9])${escape(w)}`));
  const fits = list.filter((p) => !p.ingredient_key && res.every((re) => re.test(String(p.name).toLowerCase())));
  fits.sort((a, b) => String(a.name).length - String(b.name).length || newest(a, b));
  return fits[0] ?? null;
}

/**
 * What one price buys, as an amount: its size ("15 oz can", "per lb" as 1 lb),
 * else a size in its name, else one of it.
 */
export function packageOf(price, m) {
  const size = String(price?.size ?? '').replace(/^\s*per\s+/i, '1 ');
  return m.sizeOf(size) || m.sizeOf(price?.name) || { kind: 'count', value: 1, unit: 'each' };
}

/** Containers a recipe counts in that are one of the product, as Plates' packagesFor has them. */
const PACKAGES = new Set(['package', 'jar', 'bottle', 'box', 'bag']);

/**
 * What a line (an ingredient_items entry) costs from `price`: {cost, estimate},
 * or null when the two amounts can't be compared. Same kind of measure is
 * exact; otherwise both are weighed with the food's weights, an estimate.
 */
export function itemCost(item, price, m, learned = []) {
  const sized = item.qty != null && item.size?.qty > 0 && item.size?.unit;
  const amount = m.amountOf(sized ? item.qty * item.size.qty : item.qty, sized ? item.size.unit : item.unit);
  if (!amount) return null;
  const each = Number(price.price);
  if (amount.kind === 'count' && PACKAGES.has(amount.unit)) return { cost: each * amount.value, estimate: false };
  const pack = packageOf(price, m);
  if (amount.kind === pack.kind && (amount.kind !== 'count' || amount.unit === pack.unit)) {
    return { cost: (each * amount.value) / pack.value, estimate: false };
  }
  const key = foodKey(item.name);
  const grams = (a) => (a.kind === 'g' ? a.value : m.gramsOf(a.value, a.kind === 'ml' ? 'ml' : a.unit, key, learned).grams);
  const used = grams(amount);
  const held = grams(pack);
  if (!used || !held) return null;
  return { cost: (each * used) / held, estimate: true };
}

/**
 * One entry per ingredient line, at a batch of one:
 *   { kind: 'skip' }                         — staples and lines that aren't ingredients
 *   { kind: 'unknown', key, price }          — no price, or one whose amount can't be compared
 *   { kind: 'priced', key, price, cost, estimate }
 */
export function costLines(recipe, prices, m, learned = []) {
  return (recipe?.ingredient_items || []).map((item) => {
    const name = String(item?.name ?? '').trim();
    if (!name || item.staple) return { kind: 'skip' };
    const key = foodKey(name);
    const price = matchPrice(key, prices);
    const c = price && itemCost(item, price, m, learned);
    if (!c) return { kind: 'unknown', key, price: price ?? null };
    return { kind: 'priced', key, price, cost: c.cost, estimate: c.estimate };
  });
}

/** What to show at the right of a line: "$1.20", "~$0.24" when estimated, "—" with no cost. */
export function lineText(line, scale = 1) {
  if (!line || line.kind === 'skip') return '';
  if (line.kind !== 'priced') return '—';
  const text = fmtMoney(line.cost * scale);
  return line.estimate ? `~${text}` : text;
}

/**
 * The line under the ingredients: the batch total at this scale, per serving,
 * and how many lines aren't priced. Null when nothing is priced.
 */
export function costSummary(lines, servings, scale = 1) {
  const priced = (lines || []).filter((l) => l.kind === 'priced');
  if (!priced.length) return null;
  const total = priced.reduce((sum, l) => sum + l.cost, 0) * scale;
  const serves = Number(servings) * scale;
  const mark = priced.some((l) => l.estimate) ? '~' : '';
  return {
    total: `${mark}${fmtMoney(total)}`,
    perServing: serves > 0 ? `${mark}${fmtMoney(total / serves)}` : '',
    unpriced: lines.filter((l) => l.kind === 'unknown').length,
  };
}
