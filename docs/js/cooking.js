/**
 * cooking.js — pure, framework-free helpers shared by the recipe & browse pages.
 * Kept side-effect-free (no window/DOM/Supabase) so it can be unit-tested directly.
 *   • quantity parsing + fraction formatting
 *   • serving scaling + US/Metric conversion of a free-text ingredient line
 *   • oven-temp conversion in instructions
 *   • splitting a step into text + tappable timer chips
 *   • recipe list filtering/sorting
 */

import { macroSplit } from './nutrition.js';
import { plantCount, plantsInLine } from './plants.js';

const UF = { '½': .5, '⅓': 1/3, '⅔': 2/3, '¼': .25, '¾': .75, '⅕': .2, '⅖': .4, '⅗': .6, '⅘': .8, '⅙': 1/6, '⅚': 5/6, '⅛': .125, '⅜': .375, '⅝': .625, '⅞': .875 };
const UFC = '½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞';
export const QTY = `(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+\\s?[${UFC}]|[${UFC}]|\\d*\\.?\\d+)`;

export function parseQty(tok) {
  if (tok == null) return null;
  tok = String(tok).trim();
  if (!tok) return null;
  let m;
  if ((m = tok.match(new RegExp(`^(\\d+)?\\s*([${UFC}])$`)))) return (m[1] ? +m[1] : 0) + UF[m[2]];
  if ((m = tok.match(/^(\d+)\s+(\d+)\/(\d+)$/))) return +m[3] ? +m[1] + +m[2] / +m[3] : null;
  if ((m = tok.match(/^(\d+)\/(\d+)$/))) return +m[2] ? +m[1] / +m[2] : null;
  if (/^\d*\.?\d+$/.test(tok)) return parseFloat(tok);
  return null;
}

const NICE = [[0,''],[.125,'⅛'],[1/6,'⅙'],[.25,'¼'],[1/3,'⅓'],[.375,'⅜'],[.5,'½'],[.625,'⅝'],[2/3,'⅔'],[.75,'¾'],[.875,'⅞'],[1,'']];
export function fmtFrac(n) {
  if (!isFinite(n) || n <= 0) return '0';
  const whole = Math.floor(n + 1e-9), frac = n - whole;
  let best = null, diff = 0.05;
  for (const [v, g] of NICE) { const d = Math.abs(frac - v); if (d < diff) { diff = d; best = { v, g }; } }
  if (best) { const w = whole + (best.v === 1 ? 1 : 0), g = best.v === 1 ? '' : best.g; if (w === 0 && g) return g; return g ? `${w} ${g}` : String(w); }
  return String(Math.round(n * 100) / 100);
}

const round5 = (x) => Math.round(x / 5) * 5, round2 = (x) => Math.round(x * 100) / 100;
const UNITS = {
  cup:{sys:'us',cat:'vol',base:236.588}, cups:{sys:'us',cat:'vol',base:236.588},
  tbsp:{sys:'us',cat:'vol',base:14.7868}, tbsps:{sys:'us',cat:'vol',base:14.7868}, tablespoon:{sys:'us',cat:'vol',base:14.7868}, tablespoons:{sys:'us',cat:'vol',base:14.7868},
  tsp:{sys:'us',cat:'vol',base:4.92892}, tsps:{sys:'us',cat:'vol',base:4.92892}, teaspoon:{sys:'us',cat:'vol',base:4.92892}, teaspoons:{sys:'us',cat:'vol',base:4.92892},
  oz:{sys:'us',cat:'wt',base:28.3495}, ounce:{sys:'us',cat:'wt',base:28.3495}, ounces:{sys:'us',cat:'wt',base:28.3495},
  lb:{sys:'us',cat:'wt',base:453.592}, lbs:{sys:'us',cat:'wt',base:453.592}, pound:{sys:'us',cat:'wt',base:453.592}, pounds:{sys:'us',cat:'wt',base:453.592},
  ml:{sys:'metric',cat:'vol',base:1}, milliliter:{sys:'metric',cat:'vol',base:1}, milliliters:{sys:'metric',cat:'vol',base:1},
  l:{sys:'metric',cat:'vol',base:1000}, liter:{sys:'metric',cat:'vol',base:1000}, liters:{sys:'metric',cat:'vol',base:1000}, litre:{sys:'metric',cat:'vol',base:1000}, litres:{sys:'metric',cat:'vol',base:1000},
  g:{sys:'metric',cat:'wt',base:1}, gram:{sys:'metric',cat:'wt',base:1}, grams:{sys:'metric',cat:'wt',base:1},
  kg:{sys:'metric',cat:'wt',base:1000}, kilogram:{sys:'metric',cat:'wt',base:1000}, kilograms:{sys:'metric',cat:'wt',base:1000},
};
const FL_OZ_ML = 29.5735;
const QUARTER_CUP_ML = 236.588 / 4;

// What a cup of a food weighs, in grams, for showing a cup of something dry by
// weight, as its bag is labeled; null for liquids, which are labeled in fl oz.
// Weights from USDA and the usual baking charts.
const CUP_OF = [
  [/\bwater\b/, null], [/\b(?:butter)?milk\b/, null], [/\b(?:heavy |whipping )?cream\b/, null], [/\bhalf[- ]and[- ]half\b/, null],
  [/\bbroth\b/, null], [/\bstock\b/, null], [/\boils?\b/, null], [/\bvinegar\b/, null], [/\bjuice\b/, null],
  [/\bwine\b/, null], [/\bbeer\b/, null], [/\bsyrup\b/, null], [/\bmolasses\b/, null], [/\bextract\b/, null],
  [/\bcoffee\b/, null], [/\btea\b/, null], [/\b(?:soy sauce|tamari)\b/, null], [/\bkefir\b/, null],
  [/\b(?:rolled |old[- ]fashioned |quick )?oats\b|\boatmeal\b/, 90], [/\boat flour\b/, 92], [/\balmond flour\b/, 96],
  [/\bwhole wheat flour\b/, 120], [/\bflour\b/, 125], [/\bsugar\b/, 200], [/\bbrown sugar\b/, 213],
  [/\b(?:powdered|confectioners'?) sugar\b/, 120], [/\bcoconut sugar\b/, 160], [/\bcocoa(?: powder)?\b/, 85],
  [/\bcornmeal\b/, 140], [/\bcornstarch\b/, 128], [/\brice\b/, 185], [/\bquinoa\b/, 170], [/\blentils\b/, 190],
  [/\bcouscous\b/, 175], [/\b(?:pasta|macaroni|penne|rotini|elbows)\b/, 100], [/\bbread ?crumbs\b/, 110], [/\bpanko\b/, 50],
  [/\b(?:chocolate |butterscotch |peanut butter )?chips\b/, 170], [/\bnuts\b|\bpecans\b/, 100], [/\bwalnuts\b/, 117],
  [/\balmonds\b/, 143], [/\bcashews\b/, 130], [/\bpeanuts\b/, 146], [/\bpistachios\b/, 123], [/\bhazelnuts\b/, 135],
  [/\bseeds\b|\bpepitas\b/, 130], [/\bsunflower seeds\b/, 140], [/\bchia(?: seeds)?\b/, 160], [/\bhemp hearts\b/, 160],
  [/\bcoconut(?: flakes)?\b/, 85], [/\braisins\b/, 150], [/\b(?:dried fruit|cranberries|dates|apricots)\b/, 140],
  [/\bcheese\b/, 113], [/\bparmesan\b/, 100], [/\bfeta\b/, 150], [/\bcottage cheese\b/, 225], [/\bricotta\b/, 246],
  [/\bcream cheese\b/, 232], [/\byogh?urt\b/, 245], [/\bsour cream\b/, 230], [/\b(?:peanut|almond|nut) butter\b/, 256],
  [/\bbutter\b/, 227], [/\bhoney\b/, 340], [/\b(?:blue|straw|rasp|black)?berries\b/, 145], [/\bpeas\b/, 145],
  [/\bcorn\b/, 150], [/\bspinach\b/, 30], [/\bkale\b/, 67], [/\b(?:beans|chickpeas)\b/, 172], [/\bgranola\b/, 120],
  [/\bmarshmallows\b/, 50],
];

/**
 * What the amount just before `rest` is of, as { grams } for a cup of it or
 * { liquid: true }, or null when unknown. The food is the last one named
 * before a comma, bracket, "or" or "and", as in "almond milk" or "rolled oats";
 * where two end together, the longer ("peanut butter" over "butter").
 */
function cupOf(rest) {
  const phrase = rest.toLowerCase().split(/[,(;]|\bor\b|\band\b/)[0];
  let best = null;
  for (const [re, grams] of CUP_OF) {
    const m = phrase.match(re);
    if (!m) continue;
    const start = m.index, end = m.index + m[0].length;
    if (!best || end > best.end || (end === best.end && start < best.start)) best = { start, end, grams };
  }
  if (best) return best.grams == null ? { liquid: true } : { grams: best.grams };
  return null;
}

/**
 * 'oz' (Ounces) is US amounts as the store labels them: liquids in fl oz like
 * a broth carton, dry foods and weights in oz like a bag or can. A cup of
 * something dry becomes its weight when the food's weight is known (oats,
 * flour, chopped onion); when it isn't, the cups stay, as "fl oz" would be
 * wrong for it. Spoonfuls (under ¼ cup) stay as written, since "½ fl oz"
 * reads worse than "1 tbsp". `line` is the ingredient line and `rest` what
 * follows the amount. Returns null when the line's own unit should be kept
 * (just scaled).
 */
/**
 * Metric's answer to the same: a cup or more of something dry, in grams (or kg)
 * when its weight is known, as metric recipes weigh flour and oats. Liquids and
 * foods it can't weigh return null and stay in ml.
 */
function convertToGrams(amount, info, line, rest) {
  const b = amount * info.base;
  if (info.cat !== 'vol' || info.sys !== 'us' || b < QUARTER_CUP_ML - 0.01) return null;
  const food = cupOf(rest) ?? produceCup(line);
  if (!food || food.liquid) return null;
  const g = (b / UNITS.cup.base) * food.grams;
  return g >= 1000 ? { amount: round2(g / 1000), unit: 'kg', frac: false } : { amount: round5(g), unit: 'g', frac: false };
}

function convertToOunces(amount, info, line, rest) {
  const b = amount * info.base;
  if (info.cat !== 'vol') return info.base === UNITS.oz.base ? null : { amount: b / 28.3495, unit: 'oz', frac: true };
  if (b < QUARTER_CUP_ML - 0.01) return null;
  const food = cupOf(rest) ?? produceCup(line);
  if (food?.liquid) return { amount: b / FL_OZ_ML, unit: 'fl oz', frac: true };
  if (!food) return null;
  const oz = (b / UNITS.cup.base) * food.grams / 28.3495;
  return { amount: oz >= 4 ? Math.round(oz) : Math.round(oz * 4) / 4, unit: 'oz', frac: true };
}

function convertUnit(amount, info, target) {
  const b = amount * info.base;
  if (target === 'metric') {
    if (info.cat === 'vol') return b >= 1000 ? { amount: round2(b/1000), unit:'L', frac:false } : { amount: round5(b), unit:'ml', frac:false };
    return b >= 1000 ? { amount: round2(b/1000), unit:'kg', frac:false } : { amount: round5(b), unit:'g', frac:false };
  }
  if (info.cat === 'vol') {
    const cups = b/236.588; if (cups >= 0.25) return { amount: cups, unit: cups===1?'cup':'cups', frac:true };
    const tbsp = b/14.7868; if (tbsp >= 1) return { amount: tbsp, unit:'tbsp', frac:true };
    return { amount: b/4.92892, unit:'tsp', frac:true };
  }
  const oz = b/28.3495; if (oz >= 16) return { amount: oz/16, unit: oz/16===1?'lb':'lbs', frac:true };
  return { amount: oz, unit:'oz', frac:true };
}
const fmtAmt = (a, frac) => (frac ? fmtFrac(a) : String(a));
const fracPair = (a, b) => fmtFrac(a) + (b != null ? '–' + fmtFrac(b) : '');
const plainPair = (a, b) => String(round2(a)) + (b != null ? '–' + String(round2(b)) : '');
const unitInfo = (w) => (w ? UNITS[w.replace(/\.$/, '').toLowerCase()] : undefined);

/**
 * Scale a free-text ingredient line by `f` and convert to `system`.
 * Scales EVERY "<qty> <unit>" in the line (incl. parentheticals) plus a leading
 * bare count. If the line already mixes US + metric units, it scales both and
 * does not convert (the recipe already gives both systems).
 */
export function transform(line, f, system) {
  if (line == null) return '';
  line = String(line);
  const leadWs = line.match(/^\s*/)[0].length;

  // Detect whether the line already carries both systems.
  let hasUs = false, hasMetric = false;
  for (const mm of line.matchAll(new RegExp(`${QTY}(?:\\s*[-–]\\s*${QTY})?\\s*([A-Za-z]+)`, 'g'))) {
    const u = unitInfo(mm[1]);
    if (u) (u.sys === 'us' ? (hasUs = true) : (hasMetric = true));
  }
  const dual = hasUs && hasMetric;

  const re = new RegExp(`(${QTY})(?:\\s*[-–]\\s*(${QTY}))?(\\s*)([A-Za-z]+\\.?)?`, 'g');
  const out = line.replace(re, (full, q1, q2, sp, word, offset) => {
    const a1 = parseQty(q1);
    if (a1 == null) return full;
    const a2 = q2 != null ? parseQty(q2) : null;
    const s1 = a1 * f, s2 = a2 != null ? a2 * f : null;
    const info = unitInfo(word);
    if (info && system === 'oz' && !dual) {
      const rest = line.slice(offset + full.length);
      const c1 = convertToOunces(s1, info, line, rest);
      if (c1) {
        let amt = fmtAmt(c1.amount, c1.frac);
        if (s2 != null) amt += '–' + fmtAmt(convertToOunces(s2, info, line, rest).amount, true);
        return `${amt} ${c1.unit}`;
      }
      if (info.sys === 'metric') {                   // small metric volumes: show as US spoons
        const c = convertUnit(s1, info, 'us');
        return `${fmtAmt(c.amount, c.frac)}${s2 != null ? '–' + fmtAmt(convertUnit(s2, info, 'us').amount, true) : ''} ${c.unit}`;
      }
      return `${fracPair(s1, s2)} ${word.replace(/\.$/, '')}`;
    }
    if (info) {
      if (!dual && system === 'metric') {
        const rest = line.slice(offset + full.length);
        const g1 = convertToGrams(s1, info, line, rest);
        if (g1) {
          const g2 = s2 != null ? convertToGrams(s2, info, line, rest) : null;
          return `${g1.amount}${g2 ? '–' + g2.amount : ''} ${g1.unit}`;
        }
      }
      if (!dual && system !== info.sys) {            // single-system: convert
        const c1 = convertUnit(s1, info, system);
        let amt = fmtAmt(c1.amount, c1.frac);
        if (s2 != null) { const c2 = convertUnit(s2, info, system); amt += '–' + fmtAmt(c2.amount, c2.frac); }
        return `${amt} ${c1.unit}`;
      }
      const amt = info.sys === 'metric' ? plainPair(s1, s2) : fracPair(s1, s2);
      return `${amt} ${word.replace(/\.$/, '')}`;       // keep unit, just scale
    }
    // No known unit: scale only if it's the leading count; leave other numbers alone.
    if (offset === leadWs) return `${fracPair(s1, s2)}${sp}${word || ''}`;
    return full;
  });

  // Counted produce ("4 poblano peppers") has no unit to convert; in Ounces and
  // Metric, add its typical weight so it can be matched to what the store sells.
  // Same for "1 can black beans" with no size given: add the standard can size.
  if ((system === 'oz' || system === 'metric') && !hasUs && !hasMetric) {
    const g = produceGrams(line, f);
    if (g) return `${out} (~${fmtProduceWeight(g, system)})`;
    const can = canSize(line);
    if (can) return `${out} (${fmtCan(can, system)} ${canCount(line) * f === 1 ? 'can' : 'each'})`;
  }
  // Measured produce ("½ cup chopped onion") the other way: about how many to buy.
  if (system === 'oz' || system === 'metric') {
    const whole = produceWhole(line, f);
    if (whole) return `${out} (~${whole})`;
  }
  return out;
}

// Standard US can sizes, most specific first. vol: true for liquids sold in fl oz.
const CAN_SIZES = [
  [/tomato paste/i, 6], [/crushed tomato/i, 28], [/tomato sauce/i, 15], [/ro-?tel/i, 10],
  [/tomato/i, 14.5], [/(?:green |diced )?chil(?:e|i|ie)s?\b/i, 4], [/chipotle/i, 7],
  [/coconut (?:milk|cream)/i, 13.5, true], [/evaporated milk/i, 12, true], [/condensed milk/i, 14],
  [/broth|stock/i, 14.5, true], [/enchilada sauce/i, 10], [/cream of|condensed soup/i, 10.5],
  [/pumpkin/i, 15], [/corn/i, 15.25], [/pineapple/i, 20], [/mandarin|peach|pear|fruit cocktail/i, 15],
  [/artichoke/i, 14], [/tuna/i, 5], [/chicken/i, 12.5],
  [/beans?|chickpeas?|garbanzos?|lentils?/i, 15],
];

/** Leading count when the line is "<n> can(s) …", else null. */
function canCount(line) {
  const m = String(line).match(new RegExp(`^\\s*(${QTY})\\s+cans?\\b`, 'i'));
  return m ? parseQty(m[1]) : null;
}

/** { oz, vol } for a "<n> can(s) <item>" line with a known standard size, else null. */
function canSize(line) {
  if (canCount(line) == null) return null;
  const hit = CAN_SIZES.find(([re]) => re.test(line));
  return hit ? { oz: hit[1], vol: Boolean(hit[2]) } : null;
}

function fmtCan({ oz, vol }, system) {
  if (system === 'metric') return vol ? `${round5(oz * FL_OZ_ML)} ml` : `${round5(oz * 28.3495)} g`;
  return `${String(oz)} ${vol ? 'fl oz' : 'oz'}`;
}

// Typical weight of one medium item, in grams: the "each" weights in Plates'
// measures.js REFERENCE, so both apps weigh an onion the same; serrano, banana
// pepper, tomatillo, peach and pear, which it doesn't list, from USDA reference
// sizes. Keyed by plants.js names. (Copied rather than loaded from Plates
// because the unit switch must work offline.)
const PRODUCE_GRAMS = {
  onion: 150, 'bell pepper': 160, poblano: 120, jalapeño: 14, serrano: 6, 'banana pepper': 30,
  carrot: 61, celery: 40, zucchini: 200, squash: 200, potato: 210, 'sweet potato': 130, tomato: 125,
  tomatillo: 34, cucumber: 300, eggplant: 450, 'green onion': 15, avocado: 170, lemon: 84, lime: 67,
  apple: 182, banana: 118, orange: 140, peach: 150, pear: 178, mango: 200,
};
const SIZE = { small: 0.7, medium: 1, large: 1.3 };
// Counts of these are not single produce items ("2 cans", "4 cloves", "1 bunch").
const NOT_ITEMS = /^\s*(?:cans?|jars?|packages?|pkgs?|bags?|box(?:es)?|bunch(?:es)?|heads?|cloves?|handfuls?|pinch(?:es)?|dash(?:es)?|sprigs?|slices?|pieces?|cups?|containers?)\b/i;

/** Grams for a counted produce line at scale `f`, or null when it isn't one. */
function produceGrams(line, f) {
  const m = String(line).match(new RegExp(`^\\s*(${QTY})(?:\\s*[-–]\\s*(${QTY}))?\\s+(?:(small|medium|large)\\s+)?`, 'i'));
  if (!m) return null;
  const rest = line.slice(m[0].length);
  if (NOT_ITEMS.test(rest)) return null;
  const plants = plantsInLine(line);
  if (plants.length !== 1 || !PRODUCE_GRAMS[plants[0].plant]) return null;
  const a1 = parseQty(m[1]);
  const a2 = m[2] != null ? parseQty(m[2]) : null;
  if (a1 == null) return null;
  const count = (a2 != null ? (a1 + a2) / 2 : a1) * f;
  return count * PRODUCE_GRAMS[plants[0].plant] * SIZE[(m[3] || 'medium').toLowerCase()];
}

// A cup of each, chopped, in grams: the "cup" weights in Plates' measures.js
// REFERENCE; serrano, banana pepper, tomatillo, peach and pear from USDA. Lemon
// and lime are left out, as a cup of them is juice.
const CUP_GRAMS = {
  onion: 160, 'bell pepper': 150, poblano: 150, jalapeño: 90, serrano: 105, 'banana pepper': 124,
  carrot: 128, celery: 100, zucchini: 124, squash: 124, potato: 150, 'sweet potato': 133, tomato: 180,
  tomatillo: 132, cucumber: 120, eggplant: 82, 'green onion': 100, avocado: 150,
  apple: 125, banana: 150, orange: 180, peach: 154, pear: 140, mango: 165,
};
// How one of each is counted, where "medium <name>" doesn't read right.
const WHOLE_NAMES = { celery: ['celery rib', 'celery ribs'], 'green onion': ['green onion', 'green onions'] };
// Lines that name the produce but aren't it.
const NOT_WHOLE = /\b(?:juice|zest|powder|flakes?|dried|paste|sauce|salsa|soup|broth|stock|chips?|canned|cans?|jarred|frozen)\b/i;

/** { grams } for a cup of the one produce a line names, chopped, or null. */
function produceCup(line) {
  if (NOT_WHOLE.test(line)) return null;
  const plants = plantsInLine(line);
  const grams = plants.length === 1 ? CUP_GRAMS[plants[0].plant] : null;
  return grams ? { grams } : null;
}

const plural = (w) => (/(?:sh|ch|tomato|potato|mango)$/.test(w) ? `${w}es` : `${w}s`);

/**
 * About how many whole ones a measured amount of produce is, at scale `f`:
 * "½ cup chopped onion" is "½ medium onion", "1 lb onions" "3 medium onions",
 * with "or N large" when that comes out about whole. null for anything else,
 * or under a quarter of one.
 */
export function produceWhole(line, f = 1) {
  const m = String(line).match(new RegExp(`^\\s*(${QTY})(?:\\s*[-–]\\s*(${QTY}))?\\s*([A-Za-z]+\\.?)`, 'i'));
  const info = m && unitInfo(m[3]);
  if (!info || NOT_WHOLE.test(line)) return null;
  const plants = plantsInLine(line);
  if (plants.length !== 1) return null;
  const plant = plants[0].plant;
  const each = PRODUCE_GRAMS[plant];
  const cup = CUP_GRAMS[plant];
  if (!each || !cup) return null;
  const a1 = parseQty(m[1]);
  const a2 = m[2] != null ? parseQty(m[2]) : null;
  if (a1 == null) return null;
  const amount = (a2 != null ? (a1 + a2) / 2 : a1) * f;
  const grams = info.cat === 'vol' ? (amount * info.base / UNITS.cup.base) * cup : amount * info.base;
  const medium = Math.round((grams / each) * 4) / 4;
  if (medium <= 0) return null;
  const large = grams / (each * SIZE.large);
  const nearLarge = Math.round(large * 2) / 2;
  const orLarge = medium >= 1 && nearLarge >= 1 && nearLarge !== medium && Math.abs(large - nearLarge) <= 0.1;
  const most = Math.max(medium, orLarge ? nearLarge : 0);
  if (WHOLE_NAMES[plant]) {
    const [one, many] = WHOLE_NAMES[plant];
    return `${fmtFrac(medium)} ${medium > 1 ? many : one}`;
  }
  const noun = most > 1 ? plural(plant) : plant;
  return orLarge ? `${fmtFrac(medium)} medium or ${fmtFrac(nearLarge)} large ${noun}` : `${fmtFrac(medium)} medium ${noun}`;
}

function fmtProduceWeight(g, system) {
  if (system === 'metric') return g >= 1000 ? `${round2(g / 1000)} kg` : `${g >= 100 ? Math.round(g / 10) * 10 : round5(g)} g`;
  const oz = g / 28.3495;
  return oz >= 4 ? `${Math.round(oz)} oz` : `${fmtFrac(Math.round(oz * 2) / 2)} oz`;
}

export const UNIT_SYSTEMS = ['us', 'oz', 'metric'];

/**
 * For the ⇄ on one ingredient: the next of US → Ounces → Metric that actually
 * changes how the line reads, or `current` when none does ("1 onion").
 */
export function nextUnitSystem(line, f, current) {
  const shown = transform(line, f, current);
  const at = UNIT_SYSTEMS.indexOf(current);
  for (let k = 1; k < UNIT_SYSTEMS.length; k++) {
    const s = UNIT_SYSTEMS[(at + k) % UNIT_SYSTEMS.length];
    if (transform(line, f, s) !== shown) return s;
  }
  return current;
}

/** Convert oven temps (°F → °C) in instruction text when viewing metric. */
export function convertTemps(text, system) {
  if (text == null) return '';
  if (system !== 'metric') return String(text);
  return String(text).replace(/(\d{2,3})\s*°?\s*(?:F\b|degrees(?:\s*F)?)/gi, (_, f) => `${round5((+f - 32) * 5 / 9)}°C`);
}

const TIME_RE = /(\d+(?:\.\d+)?)(?:\s*[-–]\s*\d+(?:\.\d+)?)?\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi;
/** Split a step into segments: {text} runs and {timer: seconds, label} chips. */
export function parseTimers(step) {
  step = step == null ? '' : String(step);
  const segs = []; let last = 0, m; TIME_RE.lastIndex = 0;
  while ((m = TIME_RE.exec(step)) !== null) {
    if (m[0].length === 0) { TIME_RE.lastIndex++; continue; }
    if (m.index > last) segs.push({ text: step.slice(last, m.index) });
    const u = m[2].toLowerCase(), mult = u[0] === 'h' ? 3600 : u[0] === 's' ? 1 : 60;
    segs.push({ timer: Math.round(parseFloat(m[1]) * mult), label: m[0].trim() });
    last = m.index + m[0].length;
  }
  if (last < step.length) segs.push({ text: step.slice(last) });
  return segs.length ? segs : [{ text: step }];
}

const TEMP_RE = /\d{2,3}\s*°\s*[FC]?|\d{2,3}\s*degrees?(?:\s*(?:fahrenheit|celsius|F|C))?/gi;
function splitTemps(text) {
  const out = []; let last = 0, m; TEMP_RE.lastIndex = 0;
  while ((m = TEMP_RE.exec(text)) !== null) {
    if (m[0].length === 0) { TEMP_RE.lastIndex++; continue; }
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ temp: m[0].trim() });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}

/** Split a step into {text}, {timer,label} (tappable), and {temp} (highlight) segments. */
export function segmentStep(step) {
  const out = [];
  for (const seg of parseTimers(step)) {
    if (seg.timer != null) out.push(seg);
    else out.push(...splitTemps(seg.text));
  }
  return out.length ? out : [{ text: step == null ? '' : String(step) }];
}

/**
 * Which way a finger moved across a Cook mode step: 'next' for a swipe to the
 * left, 'prev' for one to the right, null for a tap, a short drag, or a drag
 * that is mostly up or down (scrolling a long step).
 */
export function swipeDirection(dx, dy) {
  if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return null;
  return dx < 0 ? 'next' : 'prev';
}

/** mm:ss for a non-negative second count. */
export function fmtClock(s) {
  s = Math.max(0, Math.floor(s || 0));
  const m = Math.floor(s / 60), sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}

/** Filter + sort the recipe list for the browse page. */
/**
 * owner: 'mine' | 'others' | 'all'. `mine` is the emails whose recipes count as
 * the viewer's (themselves plus their household). created_by is matched
 * case-insensitively, like the RLS policies; recipes with no created_by count as
 * someone else's.
 */
export function filterByOwner(all, owner = 'all', mine = []) {
  if (owner === 'all') return all || [];
  const emails = new Set(mine.filter(Boolean).map((e) => String(e).toLowerCase()));
  return (all || []).filter((r) => {
    const isMine = emails.has(String(r.created_by || '').toLowerCase());
    return owner === 'mine' ? isMine : !isMine;
  });
}

/** Distinct non-empty tags across `list`, sorted. */
export function collectTags(list) {
  const seen = new Set();
  for (const r of list || []) for (const t of (r.tags || [])) if (t) seen.add(t);
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** A recipe's tags with `tag` added (at the end) or removed, without repeats. */
export function withTag(tags, tag, on) {
  const rest = (tags || []).filter((t) => t !== tag);
  return on ? [...rest, tag] : rest;
}

/**
 * What the "+" tag dropdown offers for `query`: tags in use that the recipe
 * doesn't have yet and that contain the text (ignoring case), the ones starting
 * with it first; and whether typing it would make a brand-new tag.
 */
export function tagSuggestions(allTags, current, query) {
  const q = String(query ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  const have = new Set((current || []).map((t) => t.toLowerCase()));
  const options = (allTags || [])
    .filter((t) => !have.has(t.toLowerCase()) && t.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)) || a.localeCompare(b));
  const exists = (allTags || []).some((t) => t.toLowerCase() === q) || have.has(q);
  return { options, create: q && !exists ? String(query).trim().replace(/\s+/g, ' ') : '' };
}

/**
 * The tag to use for what was typed into "Add a tag": trimmed and with spaces
 * squeezed, and spelled like an existing tag when it matches one ignoring case,
 * so "Chili" doesn't become a second "chili". Empty input gives ''.
 */
export function tagFromInput(text, existing = []) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return '';
  return existing.find((e) => e.toLowerCase() === t.toLowerCase()) ?? t;
}

// Browse filter choices. `test` gets minutes (or null when the recipe has no time).
export const TOTAL_TIME_CHOICES = [
  { value: '', label: 'Any' },
  { value: 'u30', label: 'Under 30 min', test: (m) => m <= 30 },
  { value: 'u60', label: 'Under 1 hr', test: (m) => m <= 60 },
  { value: 'u120', label: 'Under 2 hr', test: (m) => m <= 120 },
  { value: 'slow', label: 'Slow cook (2 hr+)', test: (m) => m > 120 },
];
export const PREP_TIME_CHOICES = [
  { value: '', label: 'Any' },
  { value: 'u15', label: 'Under 15 min', test: (m) => m <= 15 },
  { value: 'u30', label: 'Under 30 min', test: (m) => m <= 30 },
  { value: 'u60', label: 'Under 1 hr', test: (m) => m <= 60 },
];
export const PROTEIN_CHOICES = [0, 25, 40, 50];
// `test` gets calories per serving.
export const CALORIE_CHOICES = [
  { value: '', label: 'Any' },
  { value: 'u400', label: 'Under 400', test: (c) => c < 400 },
  { value: '400-500', label: '400–500', test: (c) => c >= 400 && c <= 500 },
  { value: 'o500', label: 'Over 500', test: (c) => c > 500 },
];
export const PLANT_CHOICES = [0, 5, 8, 10];

/**
 * Split a search into words to find and words to leave out. A leading "-"
 * leaves a word out; quotes keep a phrase together: `chicken -"cottage cheese"`.
 */
export function parseSearch(search) {
  const include = [];
  const exclude = [];
  for (const m of String(search ?? '').toLowerCase().matchAll(/(-?)(?:"([^"]*)"|(\S+))/g)) {
    const term = (m[2] ?? m[3] ?? '').trim();
    if (!term || term === '-') continue;
    (m[1] ? exclude : include).push(term);
  }
  return { include, exclude };
}

/** Minutes as people say them: "45 min", "1 hr", "6½ hr", "1 hr 15 min". */
export function fmtMinutes(min) {
  const n = Math.round(Number(min) || 0);
  if (n < 60) return `${n} min`;
  const h = Math.floor(n / 60), m = n % 60;
  if (m === 0) return `${h} hr`;
  if (m === 30) return `${h}½ hr`;
  return `${h} hr ${m} min`;
}

/**
 * Splits a shown ingredient line into its leading amount and the rest, so the
 * amount can be tapped to switch its units: "24 fl oz chicken broth" →
 * ["24 fl oz", " chicken broth"]. The amount is the number (or range) plus its
 * unit, or the next word when there is no unit ("2 cans", "4 poblano").
 * Null when the line doesn't start with a number.
 */
export function splitAmount(text) {
  const q = `(?:\\d+\\s+[${UFC}]|${QTY})`;   // fmtFrac shows 1.5 as "1 ½"
  const m = String(text ?? '').match(new RegExp(`^\\s*${q}(?:\\s*[-–]\\s*${q})?(?:\\s*fl\\.?\\s*oz\\b\\.?|\\s*[A-Za-z]+\\.?)?`));
  if (!m) return null;
  return [m[0], String(text).slice(m[0].length)];
}

/** Prep + cook minutes, or null when neither is known. */
export function totalMinutes(r) {
  const p = Number(r?.prep_time_minutes) || 0;
  const c = Number(r?.cook_time_minutes) || 0;
  return p || c ? p + c : null;
}

/** Protein's share of a serving's calories, or null without nutrition. */
export function proteinPct(r) {
  return macroSplit(r)?.protein.pct ?? null;
}

/** A bucket filter passes when it is off, or the recipe has the value and it fits. */
function fitsChoice(choices, value, n) {
  const choice = choices.find((c) => c.value === value);
  if (!choice?.test) return true;
  return n != null && choice.test(n);
}

/** Tagged "potential": a recipe being tried out, hidden from the list until its tag is picked or it's searched for. */
export const isPotential = (r) => (r.tags || []).some((t) => t.toLowerCase() === 'potential');

export function filterRecipes(all, {
  search = '', activeTags = [], favoritesOnly = false, reviewOnly = false, sort = 'oldest', owner = 'all', mine = [],
  totalTime = '', prepTime = '', minProtein = 0, calories = '', minPlants = 0, hidePotential = false,
} = {}) {
  // Multi-term AND search: every term must appear somewhere (title, description,
  // ingredients, tags or steps), in any order. "flour sugar" finds recipes
  // containing both, best matches first (see searchScore). "-mushroom" leaves
  // out recipes with mushroom in their ingredients.
  const { include, exclude } = parseSearch(search);
  // A search looks through everything, potential recipes included.
  const showPotential = !hidePotential || include.length > 0 || activeTags.some((t) => t.toLowerCase() === 'potential');
  let list = filterByOwner(all, owner, mine).filter((r) => {
    if (!showPotential && isPotential(r)) return false;
    if (favoritesOnly && !r.is_favorite) return false;
    if (reviewOnly && !r.needs_review) return false;
    if (!fitsChoice(TOTAL_TIME_CHOICES, totalTime, totalMinutes(r))) return false;
    if (!fitsChoice(PREP_TIME_CHOICES, prepTime, Number(r.prep_time_minutes) || null)) return false;
    if (minProtein && !((proteinPct(r) ?? -1) >= minProtein)) return false;
    if (!fitsChoice(CALORIE_CHOICES, calories, macroSplit(r)?.calories ?? null)) return false;
    if (minPlants && plantCount(r.ingredients).total < minPlants) return false;
    if (activeTags.length && !activeTags.every((t) => (r.tags || []).includes(t))) return false;
    if (exclude.length) {
      const ingredients = (r.ingredients || []).join(' ').toLowerCase();
      if (exclude.some((t) => ingredients.includes(t))) return false;
    }
    if (!include.length) return true;
    return searchScore(r, include) > 0;
  });
  if (sort === 'az') list = [...list].sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  else if (sort === 'newest') list = [...list].reverse();
  else if (sort === 'protein') {
    // Highest share first; recipes without nutrition keep their order at the end.
    list = [...list].sort((a, b) => (proteinPct(b) ?? -1) - (proteinPct(a) ?? -1));
  }
  // Searching, the best matches come first; the chosen order settles ties.
  if (include.length) {
    const score = new Map(list.map((r) => [r, searchScore(r, include)]));
    list = [...list].sort((a, b) => score.get(b) - score.get(a));
  }
  return list;
}

/**
 * How well a recipe matches every search term, 0 when one is missing. A term
 * counts where it is found best: the title, then the ingredients (or tags or
 * description), then the steps; so a recipe named for the search comes before
 * one that only uses it. A title that starts with the search, or has it as a
 * whole word, comes first of all.
 */
export function searchScore(r, terms) {
  const lower = (v) => (Array.isArray(v) ? v.join(' \n ') : String(v ?? '')).toLowerCase();
  const title = lower(r.title);
  const middle = [lower(r.ingredients), lower(r.tags), lower(r.description)].join(' \n ');
  const steps = lower(r.instructions);
  let score = 0;
  for (const t of terms) {
    if (title.includes(t)) score += 1000;
    else if (middle.includes(t)) score += 100;
    else if (steps.includes(t)) score += 10;
    else return 0;
  }
  const phrase = terms.join(' ');
  if (title.startsWith(phrase)) score += 2;
  else if (new RegExp(`\\b${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(title)) score += 1;
  return score;
}

/** Sort orders, as the Filters panel offers them. */
export const SORT_CHOICES = [
  { value: 'oldest', label: 'Oldest first' },
  { value: 'newest', label: 'Newest first' },
  { value: 'az', label: 'A–Z' },
  { value: 'protein', label: 'Most protein %' },
];

/**
 * Where a search found a recipe, for the line under its title:
 *   { label: 'Title match' }
 *   { label: 'In ingredients:', text: the first ingredient line with the word }
 *   { label: 'Tagged:', text }, { label: 'In the description:', text }
 *   { label: 'In the steps:', text: a few words either side, "…cook on high for 2 hours…" }
 * For the first word not in the title; null with nothing searched.
 */
export function searchHint(r, search) {
  const { include } = parseSearch(search);
  if (!include.length) return null;
  const title = String(r.title ?? '').toLowerCase();
  const t = include.find((w) => !title.includes(w));
  if (!t) return { label: 'Title match', text: '' };
  const has = (s) => String(s ?? '').toLowerCase().includes(t);
  const line = (r.ingredients || []).find(has);
  if (line) return { label: 'In ingredients:', text: String(line).trim() };
  const tag = (r.tags || []).find(has);
  if (tag) return { label: 'Tagged:', text: tag };
  if (has(r.description)) return { label: 'In the description:', text: snippet(r.description, t) };
  const step = (r.instructions || []).find(has);
  if (step) return { label: 'In the steps:', text: snippet(step, t) };
  return null;
}

/** A few words either side of `word` in `text`, with "…" where it was cut. */
function snippet(text, word) {
  const s = String(text).replace(/\s+/g, ' ').trim();
  const at = s.toLowerCase().indexOf(word);
  const from = Math.max(0, s.lastIndexOf(' ', Math.max(0, at - 24)) + 1);
  let to = s.indexOf(' ', Math.min(s.length, at + word.length + 24));
  if (to < 0) to = s.length;
  return `${from > 0 ? '…' : ''}${s.slice(from, to)}${to < s.length ? '…' : ''}`;
}

/** The foods a recipe needs that aren't staples, from ingredient_items, each once. */
export function mainFoods(r) {
  const seen = new Set();
  for (const item of r?.ingredient_items || []) {
    const name = String(item?.name ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (name && !item.staple) seen.add(name);
  }
  return [...seen];
}

/** Does something you have cover this food? "chicken" covers "boneless chicken breast". */
const covers = (have, food) => have.some((h) => food.includes(h) || h.includes(food));

/**
 * "What can I make?": recipes ranked by how few of their main foods you're
 * missing, then by how many of yours they use. Only recipes that use at least
 * one thing you have. [{ recipe, missing: [food], have: n }]
 */
export function canMake(recipes, have) {
  const mine = (have || []).map((h) => String(h).toLowerCase().trim()).filter(Boolean);
  if (!mine.length) return [];
  return (recipes || [])
    .map((recipe) => {
      const foods = mainFoods(recipe);
      const missing = foods.filter((f) => !covers(mine, f));
      return { recipe, missing, have: foods.length - missing.length };
    })
    .filter((x) => x.have > 0)
    .sort((a, b) => a.missing.length - b.missing.length || b.have - a.have);
}

/**
 * Foods to offer as chips in "What can I make?": the main foods your recipes
 * use most, shortened to the word people would tap ("boneless skinless chicken
 * breast" counts as "chicken breast"), most used first.
 */
export function commonFoods(recipes, n = 16) {
  const counts = new Map();
  for (const r of recipes || []) {
    for (const f of new Set(mainFoods(r).map((x) => x.split(' ').slice(-2).join(' ')))) counts.set(f, (counts.get(f) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([f]) => f);
}
