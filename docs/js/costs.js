/**
 * costs.js — what a recipe's ingredients cost, worked out each time the recipe
 * is shown, from the recipe owner's price list and Plates' food measures, so
 * it is never out of date and nothing about it is stored on the recipe.
 *
 * A price is for a food: prices.ingredient_key names the food it is linked to,
 * keyed as Plates keys foods (ingredientKey). A price linked to nothing is matched to
 * an ingredient by name. The cost of a line is the share of the package it
 * uses: half a 24 oz tub is half its price.
 *
 * The arithmetic of sizes and weights is Plates' measures.js, loaded from
 * plates.cartergividen.com and passed in as `m`, so both apps convert a cup of
 * beans to grams the same way.
 */

import { fmtMoney } from './prices.js';

export const MEASURES_URL = 'https://plates.cartergividen.com/js/measures.js';

const newest = (a, b) => String(b.seen_on ?? '').localeCompare(String(a.seen_on ?? '')) || (b.id ?? 0) - (a.id ?? 0);
const escape = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A whole word `w` in a product name, also as a plural: egg → Eggs, berry → Berries, not Eggplant. */
function wordRe(w) {
  const forms = [`${escape(w)}(?:e?s)?`];
  if (/[^aeiou]y$/.test(w)) forms.push(`${escape(w.slice(0, -1))}ies`);
  return new RegExp(`(?:^|[^a-zà-ÿ0-9])(?:${forms.join('|')})(?![a-zà-ÿ0-9])`);
}

/**
 * A food's key with words that mean the same food made alike, so a price for
 * "plain nonfat greek yogurt" serves "plain fat-free greek yogurt": fat-free,
 * fat free, non-fat and skim are nonfat; 2% milk is reduced-fat milk and 1%
 * milk low-fat milk. The database does the same (public.food_canon).
 */
export function sameFoodKey(key) {
  return String(key ?? '').toLowerCase()
    .replace(/\bskim milk\b/g, 'nonfat milk')
    .replace(/\b(?:fat[- ]?free|non[- ]?fat)\b/g, 'nonfat')
    .replace(/\blow[- ]fat\b/g, 'low-fat')
    .replace(/\breduced[- ]fat\b/g, 'reduced-fat')
    .replace(/(^|\s)2% milk\b/g, '$1reduced-fat milk')
    .replace(/(^|\s)1% milk\b/g, '$1low-fat milk')
    .replace(/\s+/g, ' ').trim();
}

/**
 * The price for food `key`: the one linked to it or to the same food in other
 * words (sameFoodKey; Walmart's when there is one,
 * as most shopping is there, else the latest seen),
 * else one linked to nothing whose name has each word of the food's (3+
 * letters: "frozen corn" matches "Frozen Sweet Corn", not "Cornstarch"). Names
 * that end in the food's last word come first ("cream" is "Heavy Cream" before
 * "Cream Cheese"), then the shortest. Null when nothing fits.
 */
export function matchPrice(key, prices) {
  const list = prices || [];
  const walmartFirst = (p) => (/^\s*walmart\b/i.test(String(p.store ?? '')) ? 0 : 1);
  const same = sameFoodKey(key);
  const linked = list.filter((p) => p.ingredient_key != null && sameFoodKey(p.ingredient_key) === same).sort((a, b) => walmartFirst(a) - walmartFirst(b) || newest(a, b));
  if (linked.length) return linked[0];
  const words = key.split(/[^a-zà-ÿ0-9]+/).filter((w) => w.length >= 3);
  if (!words.length) return null;
  const res = words.map(wordRe);
  const fits = list.filter((p) => !p.ingredient_key && res.every((re) => re.test(String(p.name).toLowerCase())));
  const head = new RegExp(`${wordRe(words.at(-1)).source}\\W*$`);
  const endsIn = (p) => (head.test(String(p.name).toLowerCase()) ? 0 : 1);
  fits.sort((a, b) => endsIn(a) - endsIn(b) || String(a.name).length - String(b.name).length || newest(a, b));
  return fits[0] ?? null;
}

const FAT_LEVEL = /(^|\s)(?:whole|nonfat|low-fat|reduced-fat|light|lite|part-skim)(?=\s|$)/g;

/** A food with its fat level left out (sameFoodKey first): "reduced fat milk" and "1% milk" are both "milk". */
export function foodBase(key) {
  return sameFoodKey(key).replace(FAT_LEVEL, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A price for the same food at another fat level, to borrow while a food has
 * none of its own (2% milk from a 1% gallon): linked to a food whose foodBase
 * is this one's, Walmart's first, then the newest. Estimates aren't borrowed.
 * Null when there is none.
 */
export function similarPrice(key, prices) {
  const base = foodBase(key);
  if (!base) return null;
  const same = sameFoodKey(key);
  const walmartFirst = (p) => (/^\s*walmart\b/i.test(String(p.store ?? '')) ? 0 : 1);
  const near = (prices || []).filter((p) => p.ingredient_key != null && String(p.store ?? '').toLowerCase() !== 'estimate'
    && sameFoodKey(p.ingredient_key) !== same && foodBase(p.ingredient_key) === base);
  return near.sort((a, b) => walmartFirst(a) - walmartFirst(b) || newest(a, b))[0] ?? null;
}

/**
 * What one price buys, as Plates' sizeOf reads it: its size ("15 oz can";
 * "per lb", "/lb", "$/lb" and a bare "lb" as "1 lb"), else its name when that
 * gives a size, else one of it.
 */
export function packageLabel(price, m) {
  const size = String(price?.size ?? '').replace(/^\s*(?:\$\s*)?(?:price\s+)?(?:per\s+|\/\s*)/i, '1 ');
  if (m.sizeOf(size)) return size;
  if (m.sizeOf(`1 ${size}`)) return `1 ${size}`;
  if (m.sizeOf(price?.name)) return price.name;
  return '1 each';
}

/**
 * What a line (an ingredient_items entry) costs from `price`: the price times
 * how many packages it uses before rounding up (Plates' packagesFor), as
 * {cost, estimate}, or null when the two amounts can't be compared. In the
 * same kind of measure it is exact; otherwise both were weighed with the
 * food's weights, an estimate.
 */
export function itemCost(item, price, m, learned = []) {
  const { qty, unit } = m.lineAmount(item);
  const label = packageLabel(price, m);
  const amount = m.amountOf(qty, unit);
  // A can priced with no size is one can, not one fresh tomato.
  if (amount?.kind === 'count' && amount.unit === 'can' && label === '1 each' && !m.sizeOf(price?.size)) {
    return { cost: Number(price.price) * amount.value, estimate: false };
  }
  const { ratio } = m.packagesFor({ key: m.ingredientKey(item.name), qty, unit }, label, learned);
  if (ratio == null || !Number.isFinite(ratio)) return null;
  const size = m.sizeOf(label);
  const exact = (amount.kind === 'count' && m.PACKAGES.has(amount.unit))
    || (amount.kind === size.kind && (amount.kind !== 'count' || amount.unit === size.unit));
  return { cost: Number(price.price) * ratio, estimate: !exact };
}

/**
 * One entry per ingredient line, at a batch of one:
 *   { kind: 'skip' }                         — staples and lines that aren't ingredients
 *   { kind: 'unknown', key, price }          — no price, or one whose amount can't be compared
 *   { kind: 'priced', key, price, cost, estimate }
 *   { kind: 'priced', ..., estimate: true, similar } — with no price of its own, one
 *                                            borrowed from `similar`, the same food at another fat level
 */
export function costLines(recipe, prices, m, learned = []) {
  return (recipe?.ingredient_items || []).map((item) => {
    const name = String(item?.name ?? '').trim();
    if (!name || item.staple) return { kind: 'skip' };
    const key = m.ingredientKey(name);
    const own = matchPrice(key, prices);
    const price = own ?? similarPrice(key, prices);
    const c = price && itemCost(item, price, m, learned);
    if (!c) return { kind: 'unknown', key, price: own ?? null };
    if (!own) return { kind: 'priced', key, price, cost: c.cost, estimate: true, similar: price.ingredient_key };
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
  // Each line as shown, in whole cents, so the lines add up to the total.
  const total = priced.reduce((sum, l) => sum + Math.round(l.cost * scale * 100), 0) / 100;
  const serves = Number(servings) * scale;
  const mark = priced.some((l) => l.estimate) ? '~' : '';
  return {
    total: `${mark}${fmtMoney(total)}`,
    perServing: serves > 0 ? `${mark}${fmtMoney(total / serves)}` : '',
    unpriced: lines.filter((l) => l.kind === 'unknown').length,
  };
}

/** "today", "yesterday", "3 days ago", "2 weeks ago", "4 months ago"; '' without a date. */
export function priceAge(date, today = new Date()) {
  if (!date) return '';
  const day = (d) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
  const days = Math.round((day(today) - Date.UTC(y, m - 1, d)) / 86_400_000);
  if (!(days >= 0)) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  if (days < 60) return `${Math.round(days / 7)} weeks ago`;
  return `${Math.round(days / 30)} months ago`;
}

/**
 * Where a line's price came from and how old it is, for the tag under its cost:
 *   { kind: 'store', text: 'Walmart · 2 days ago' }  looked up at the store
 *   { kind: 'estimate', text: 'Estimate' }           a typical price, not a real one
 *   { kind: 'mine', text: 'WinCo Foods · 3 weeks ago' }  typed in or from a receipt
 * A store lookup counts from the last time it was checked. Null with no price.
 */
export function priceSource(price, today = new Date()) {
  if (!price) return null;
  if (String(price.store ?? '').toLowerCase() === 'estimate') return { kind: 'estimate', text: 'Estimate' };
  const looked = price.source === 'serpapi';
  const age = priceAge(looked ? (price.checked_on ?? price.seen_on) : price.seen_on, today);
  const where = String(price.store ?? '').trim();
  return { kind: looked ? 'store' : 'mine', text: [where, age].filter(Boolean).join(' · ') };
}

/**
 * Foods your recipes use that have no price at all, for the top of the Prices
 * page: [{ key, recipes: [title] }], the ones in the most recipes first. A
 * food with a price whose amount just can't be compared isn't listed: it has
 * a price.
 */
export function neededPrices(recipes, prices, m) {
  const byKey = new Map();
  for (const r of recipes || []) {
    for (const line of costLines(r, prices, m)) {
      // A borrowed price is a stand-in: the food still needs its own.
      if (!line.similar && (line.kind !== 'unknown' || line.price)) continue;
      const titles = byKey.get(line.key) ?? [];
      if (!titles.includes(r.title)) titles.push(r.title);
      byKey.set(line.key, titles);
    }
  }
  return [...byKey].map(([key, titles]) => ({ key, recipes: titles }))
    .sort((a, b) => b.recipes.length - a.recipes.length || a.key.localeCompare(b.key));
}

/**
 * A recipe's cost per serving for the recipe list: "~$1.20", or "$1.20+" when
 * some foods have no price yet, so it's at least that. '' without servings or
 * with nothing priced.
 */
export function servingCost(recipe, prices, m, learned = []) {
  const c = costSummary(costLines(recipe, prices, m, learned), recipe.servings_count);
  if (!c?.perServing) return '';
  return c.unpriced ? `${c.perServing.replace(/^~/, '')}+` : c.perServing;
}
