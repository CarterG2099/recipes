/**
 * shopping.js — the household's shopping list, worked out from the recipes on
 * it each time it is shown, so it is never out of step with a recipe's
 * ingredients or the price list.
 *
 * Each recipe's ingredient_items are scaled by how many batches are on the
 * list and added up per food. Amounts only add within one kind of measure —
 * cups to tablespoons, ounces to pounds, cans to cans — so a cup of chicken and
 * a pound of it stay two lines: nothing here knows what a cup of chicken
 * weighs. Staples (salt, oil, spices) go to "you probably have these" instead,
 * unless someone said they're out.
 *
 * What to buy comes from the household's price list: the same price a recipe
 * is costed with (costs.js matchPrice), and how many of it from Plates'
 * measures.js (packagesFor), passed in as `m` like costs.js does.
 *
 * What is stored (shopping_list_items) is only keyed by a line's id: the
 * food's key and its kind of measure, "black bean|count:can", or
 * "extra:<name>" for things added by hand and "pantry:<food>" for a staple
 * someone is out of.
 */

import { matchPrice, packageLabel } from './costs.js';

/**
 * Store sections, each with the words that put a food there. Checked in this
 * order, first match wins: "egg noodles" is pasta before it's eggs, "pepper
 * jack" is cheese before it's peppers, "corn tortillas" bread before produce.
 */
const SECTIONS = [
  ['Frozen', /\bfrozen\b/],
  ['Bread & bakery', /\b(?:bread|buns?|rolls?|tortillas?|pita|bagels?|naan|english muffins?|croissants?)\b/],
  ['Pasta, rice & grains', /\b(?:pasta|spaghetti|penne|macaroni|noodles?|lasagna|rice|quinoa|couscous|orzo|gnocchi|barley|farro)\b/],
  ['Canned & jarred', /\b(?:canned|refried|salsa|marinara|tomato (?:sauce|paste)|diced tomato(?:es)?|crushed tomato(?:es)?|green chiles?|enchilada sauce|broth|stock|bouillon|coconut milk|pickles?|olives?|peanut butter|jam|jelly|beans?|chickpeas?|garbanzo|lentils?)\b/],
  ['Meat & seafood', /\b(?:chicken|beef|pork|turkey|sausages?|bacon|ham|steaks?|ground|lamb|salmon|tuna|shrimp|fish|cod|tilapia|brisket|roast|chops?|ribs?|meatballs?|pepperoni|prosciutto)\b/],
  ['Dairy & eggs', /\b(?:milk|cream|cheeses?|cheddar|mozzarella|parmesan|feta|ricotta|jack|yogurt|butter|eggs?|half and half|cottage|buttermilk|whipped topping)\b/],
  ['Produce', /\b(?:onions?|garlic|shallots?|scallions?|tomato(?:es)?|potato(?:es)?|carrots?|celery|peppers?|poblanos?|jalape(?:n|ñ)os?|zucchini|squash|cucumbers?|lettuce|spinach|kale|cabbage|broccoli|cauliflower|mushrooms?|avocados?|lemons?|limes?|oranges?|apples?|bananas?|berries|strawberr(?:y|ies)|blueberr(?:y|ies)|raspberr(?:y|ies)|grapes?|pears?|peach(?:es)?|mango(?:es)?|pineapple|cilantro|parsley|basil|mint|dill|rosemary|thyme|ginger|corn|asparagus|beets?|radish(?:es)?|herbs?)\b/],
  ['Baking', /\b(?:flour|sugar|baking (?:soda|powder)|yeast|cornstarch|cocoa|chocolate|chips?|vanilla|extract|honey|maple syrup|molasses|oats?|oatmeal|coconut|sprinkles|pudding|gelatin|nuts?|pecans?|walnuts?|almonds?|cashews?|pistachios?|peanuts?|raisins?|cranberr(?:y|ies)|dates?|seeds?|pepitas?|flax|chia)\b/],
  ['Breakfast & cereal', /\b(?:cereal|granola|pancake|syrup)\b/],
  ['Snacks', /\b(?:crackers?|pretzels?|popcorn)\b/],
  ['Sauces & condiments', /\b(?:sauce|ketchup|mustard|mayo|mayonnaise|dressing|vinegar|soy|sriracha|pesto|hummus|ranch)\b/],
];
export const OTHER = 'Other';

/** The sections in the order you walk the store; the list is shown in this order. */
export const AISLES = ['Produce', 'Bread & bakery', 'Meat & seafood', 'Dairy & eggs', 'Canned & jarred',
  'Pasta, rice & grains', 'Baking', 'Breakfast & cereal', 'Snacks', 'Sauces & condiments', 'Frozen', OTHER];

/** The store section a food is in, from its name. */
export function aisleOf(key) {
  const k = String(key ?? '').toLowerCase();
  // Chips for snacking aren't chocolate chips.
  if (/\b(?:tortilla|potato|corn) chips?\b/.test(k)) return 'Snacks';
  for (const [aisle, re] of SECTIONS) if (re.test(k)) return aisle;
  return OTHER;
}

const FRACTIONS = [[0, ''], [0.25, '¼'], [1 / 3, '⅓'], [0.5, '½'], [2 / 3, '⅔'], [0.75, '¾'], [1, '']];

/** A number as a cook writes it, rounded up to the nearest quarter or third: 1.4 → "1½", 0.3 → "⅓". */
export function fraction(n) {
  if (n >= 10) return String(Math.ceil(n - 1e-9));
  const whole = Math.floor(n);
  const rest = n - whole;
  const [v, mark] = FRACTIONS.find(([f]) => f >= rest - 1e-9);
  if (v === 1) return String(whole + 1);
  return `${whole || (mark ? '' : '0')}${mark}`;
}

const OZ = 28.3495;
const LB = 453.592;
const CUP = 236.588;
const TBSP = 14.7868;
const TSP = 4.92892;

const plural = (unit, n) => {
  if (!unit || unit === 'each' || n <= 1) return unit === 'each' ? '' : unit;
  if (/(?:oz|lb|tsp|tbsp|ml|g)$/.test(unit)) return unit;
  return /(?:s|sh|ch|x)$/.test(unit) ? `${unit}es` : `${unit}s`;
};

/** A line's total amount for a person in a shop: weights in oz or lb, volumes in cups or spoons. */
export function amountText(kind, value, unit) {
  if (value == null || !(value > 0)) return '';
  if (kind === 'g') {
    if (value >= LB - 1) return `${fraction(value / LB - 0.001)} lb`;
    const oz = value / OZ;
    return `${oz >= 4 ? Math.ceil(oz - 0.01) : fraction(oz - 0.01)} oz`;
  }
  if (kind === 'ml') {
    if (value >= CUP / 4 - 0.5) return `${fraction(value / CUP)} ${value > CUP + 0.5 ? 'cups' : 'cup'}`;
    if (value >= TBSP - 0.05) return `${fraction(value / TBSP)} tbsp`;
    return `${fraction(value / TSP)} tsp`;
  }
  const u = plural(unit, value);
  return u ? `${fraction(value)} ${u}` : fraction(value);
}

/** "2 cans (15 oz)" from "can|15 oz" and 2. */
function packText(pack, n) {
  const [unit, size] = pack.split('|');
  return `${fraction(n)} ${plural(unit, n)} (${size})`;
}

/** A food's name for more than one: the last word made plural, unless it already is. */
export function pluralName(name) {
  return String(name).replace(/([a-zà-ÿ]+)$/i, (w) => {
    if (/(?:s|ss)$/i.test(w)) return w;
    if (/[^aeiou]y$/i.test(w)) return `${w.slice(0, -1)}ies`;
    if (/(?:sh|ch|x|o)$/i.test(w) && !/(?:oo)$/i.test(w)) return `${w}es`;
    return `${w}s`;
  });
}

/** The id a line is stored under: its food and kind of measure. */
export const lineId = (key, kind, unit) => `${key}|${kind === 'count' ? `count:${unit}` : kind}`;

/**
 * The list from the recipes on it.
 *
 *   entries  [{ recipe, times }]      recipe has id, title, ingredient_items
 *   prices   the household's price rows (as costs.js reads them)
 *   m        Plates' measures.js, or null when it didn't load (no counts then)
 *   state    { checked: Set of line ids, out: Set of staple keys,
 *              have: Set of food keys the household usually has, kept with the staples,
 *              storeOf: Map of food key to the store it's bought at }
 *          A line at a store is priced from that store's prices when there is
 *          one, else from any; otherStore then names where its price is from.
 *
 * Returns { lines, pantry }:
 *   lines  [{ id, key, name, aisle, amount, recipes, checked, buy, cost }]
 *          buy: "2 × 8 oz" from the matched price, or '' with no price;
 *          cost: the price times that count, or null
 *          stores: with prices at two or more stores (estimates aside), what the
 *          line costs at each, cheapest first: [{ store, cost, cheapest }]; else []
 *   pantry [{ id, key, name, recipes }] staples nobody said they're out of
 */
export function buildList(entries, prices, m, state = {}, learned = []) {
  const checked = state.checked ?? new Set();
  const out = state.out ?? new Set();
  const have = state.have ?? new Set();
  const lines = new Map();
  const pantry = new Map();

  for (const { recipe, times } of entries) {
    const scale = Number(times) > 0 ? Number(times) : 1;
    for (const item of recipe?.ingredient_items || []) {
      const name = String(item?.name ?? '').trim();
      if (!name) continue;
      const key = m ? m.ingredientKey(name) : name.toLowerCase().replace(/\s+/g, ' ');
      const title = recipe.title ?? '';
      if ((item.staple || have.has(key)) && !out.has(key)) {
        const p = pantry.get(key) ?? { id: `pantry:${key}`, key, name, recipes: [] };
        if (title && !p.recipes.includes(title)) p.recipes.push(title);
        pantry.set(key, p);
        continue;
      }
      const { qty, unit } = m ? m.lineAmount(item) : { qty: item.qty, unit: item.unit };
      const amount = m ? m.amountOf(qty == null ? null : qty * scale, unit) : null;
      const kind = amount?.kind ?? 'none';
      const id = lineId(key, kind, amount?.unit);
      const line = lines.get(id) ?? { id, key, name, kind, unit: amount?.unit ?? null, value: null, recipes: [], pack: null, packs: 0 };
      if (amount) line.value = (line.value ?? 0) + amount.value;
      // Cans and jars of one size are counted as cans: "2 cans (15 oz)", not "30 oz".
      const sized = item.qty != null && item.unit && item.size?.qty > 0 && item.size?.unit && !/^(?:g|kg|oz|lb|ml|l|cup|tbsp|tsp|fl oz)$/.test(item.unit);
      const pack = sized ? `${item.unit}|${item.size.qty} ${item.size.unit}` : false;
      line.pack = line.pack === null ? pack : line.pack === pack ? pack : false;
      if (pack) line.packs += item.qty * scale;
      if (title && !line.recipes.includes(title)) line.recipes.push(title);
      lines.set(id, line);
    }
  }

  const storeOf = state.storeOf ?? new Map();
  // One price row per store, by first word: "WinCo Foods" and "WinCo" are one.
  const shops = [];
  for (const p of prices || []) {
    if (p.store && !sameStore(p.store, 'Estimate') && !shops.some((s) => sameStore(s, p.store))) shops.push(String(p.store));
  }
  const priced = [...lines.values()].map((line) => {
    const want = storeOf.get(line.key);
    const price = (want && matchPrice(line.key, (prices || []).filter((p) => sameStore(p.store, want)))) || matchPrice(line.key, prices);
    const otherStore = want && price && !sameStore(price.store, want) ? String(price.store ?? '') : '';
    const amountUnit = line.kind === 'count' ? line.unit : line.kind;
    const countOf = (p) => m.packagesFor({ key: line.key, qty: line.value, unit: amountUnit }, packageLabel(p, m), learned).count;
    let buy = '';
    let cost = null;
    if (price && m) {
      const count = countOf(price);
      const size = String(price.size ?? '').trim();
      buy = size && !/^(?:1\s*)?(?:each|ea|ct)$/i.test(size) ? `${count} × ${size}` : `${count}`;
      cost = Math.round(Number(price.price) * count * 100) / 100;
    }
    let stores = [];
    if (m && shops.length > 1) {
      for (const shop of shops) {
        const p = matchPrice(line.key, prices.filter((x) => sameStore(x.store, shop)));
        if (p) stores.push({ store: shop, cost: Math.round(Number(p.price) * countOf(p) * 100) / 100 });
      }
      stores.sort((a, b) => a.cost - b.cost);
      stores = stores.length > 1 ? stores.map((x, i) => ({ ...x, cheapest: i === 0 && x.cost < stores[1].cost })) : [];
    }
    // More than one of a thing counted is plural: "2 poblano peppers", "2 cans (15 oz) great northern beans".
    const many = line.pack ? line.packs > 1 : line.kind === 'count' && line.value > 1;
    return {
      id: line.id, key: line.key, name: many ? pluralName(line.name) : line.name, aisle: aisleOf(line.key),
      amount: line.pack ? packText(line.pack, line.packs) : amountText(line.kind, line.value, line.unit), recipes: line.recipes,
      checked: checked.has(line.id), buy, cost, price: price ?? null, otherStore, stores,
    };
  });

  return {
    lines: priced.sort((a, b) => a.name.localeCompare(b.name)),
    pantry: [...pantry.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * Lines grouped into store sections in walking order, the ones still to get
 * first in each, then what's been ticked off. Things added by hand are lines
 * too: { id: 'extra:…', name, aisle: 'Other' }.
 */
export function byAisle(lines) {
  return AISLES
    .map((name) => ({
      name,
      lines: lines.filter((l) => l.aisle === name)
        .sort((a, b) => Number(a.checked) - Number(b.checked) || a.name.localeCompare(b.name)),
    }))
    .filter((g) => g.lines.length);
}

/**
 * Whether a price's store is the list's store: by first word, ignoring case,
 * so a "WinCo Foods" receipt counts for a store named "WinCo".
 */
export function sameStore(a, b) {
  const first = (x) => String(x ?? '').trim().toLowerCase().split(/[^a-z0-9]+/)[0] || '';
  return Boolean(first(a)) && first(a) === first(b);
}

/** The food a line's store is remembered by: its key, or 'extra:<name>' for one added by hand. */
export const foodOf = (line) => (line.extra ? line.id : line.key);

/**
 * Lines split by the store they're bought at, each store's in aisle order.
 * The ones with no store (or a store since removed) come first, when there are
 * any; every store is shown, empty or not, so things can be added to it.
 *   stores   the household's store names, in order
 *   storeOf  Map of food (foodOf) to store name
 * → [{ store: name or null, groups: byAisle(...), lines }]
 */
export function byStore(lines, stores, storeOf) {
  const known = new Set(stores);
  const at = (l) => {
    const s = storeOf.get(foodOf(l));
    return known.has(s) ? s : null;
  };
  const loose = lines.filter((l) => at(l) == null);
  return [
    ...(loose.length ? [{ store: null, groups: byAisle(loose), lines: loose }] : []),
    ...stores.map((store) => {
      const mine = lines.filter((l) => at(l) === store);
      return { store, groups: byAisle(mine), lines: mine };
    }),
  ];
}

/** The estimate at the top: what the priced lines still to get cost, and how many have no price. */
export function listTotal(lines) {
  const left = lines.filter((l) => !l.checked);
  const cents = left.reduce((sum, l) => sum + (l.cost == null ? 0 : Math.round(l.cost * 100)), 0);
  return {
    total: cents / 100,
    unpriced: left.filter((l) => l.cost == null && !l.extra).length,
    left: left.length,
    all: lines.length,
  };
}

/** Batch steps for a recipe on the list: ½ at a time, from ½ to 20. */
export function stepTimes(times, by) {
  const next = Math.round((Number(times) + by) * 2) / 2;
  return Math.min(20, Math.max(0.5, next));
}
