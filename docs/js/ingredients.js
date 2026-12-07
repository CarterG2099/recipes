/**
 * ingredients.js — read one free-text ingredient line into the structured
 * entry Plates uses for shopping lists (stored in recipes.ingredient_items):
 *
 *   { qty, unit, size: { qty, unit } | null, name, staple }
 *
 * "2 cans (15 oz) great northern beans, drained and rinsed"
 *   → { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'great northern bean', staple: false }
 *
 * A line that isn't an ingredient ("For the sauce:") reads as null. A line with
 * nothing left for a name reads with name '' — the edit page shows it as
 * "couldn't read this", and it saves as null.
 */

import { QTY, parseQty } from './cooking.js';
import { headingOf } from './heading.js';

export { headingOf };

export const UNITS = ['g', 'kg', 'oz', 'lb', 'ml', 'l', 'tsp', 'tbsp', 'cup', 'fl oz', 'pinch', 'clove', 'slice',
  'bunch', 'each', 'can', 'jar', 'bottle', 'box', 'bag', 'package'];

const CONTAINERS = new Set(['can', 'jar', 'bottle', 'box', 'bag', 'package']);
const SIZE_UNITS = new Set(['g', 'kg', 'oz', 'lb', 'ml', 'l', 'fl oz']);
const CONTAINER_WORD = '(?:cans?|jars?|bottles?|box(?:es)?|bags?|packages?|pkgs?|packets?|containers?|tubs?)';

const UNIT_WORDS = {
  g: 'g', gram: 'g', grams: 'g', kg: 'kg', kilogram: 'kg', kilograms: 'kg',
  oz: 'oz', ounce: 'oz', ounces: 'oz', lb: 'lb', lbs: 'lb', pound: 'lb', pounds: 'lb',
  ml: 'ml', milliliter: 'ml', milliliters: 'ml', millilitre: 'ml', millilitres: 'ml',
  l: 'l', liter: 'l', liters: 'l', litre: 'l', litres: 'l',
  tsp: 'tsp', tsps: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp',
  tbsp: 'tbsp', tbsps: 'tbsp', tbs: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp',
  cup: 'cup', cups: 'cup', c: 'cup', pinch: 'pinch', pinches: 'pinch', dash: 'pinch', dashes: 'pinch',
  clove: 'clove', cloves: 'clove', slice: 'slice', slices: 'slice', bunch: 'bunch', bunches: 'bunch',
  each: 'each', head: 'each', heads: 'each', stalk: 'each', stalks: 'each', rib: 'each', ribs: 'each',
  piece: 'each', pieces: 'each', sprig: 'each', sprigs: 'each',
  can: 'can', cans: 'can', jar: 'jar', jars: 'jar', bottle: 'bottle', bottles: 'bottle',
  box: 'box', boxes: 'box', bag: 'bag', bags: 'bag', package: 'package', packages: 'package',
  pkg: 'package', pkgs: 'package', packet: 'package', packets: 'package', container: 'package',
  containers: 'package', tub: 'package', tubs: 'package',
};
// One of each unit in grams or ml, to add "1 lb 4 oz" or "1 cup plus 2 tbsp" up.
const IN_BASE = {
  g: ['g', 1], kg: ['g', 1000], oz: ['g', 28.3495], lb: ['g', 453.592],
  ml: ['ml', 1], l: ['ml', 1000], 'fl oz': ['ml', 29.5735], tsp: ['ml', 4.92892], tbsp: ['ml', 14.7868], cup: ['ml', 236.588],
};
// Bigger US volumes, kept as cups (not in the shared unit list).
const CUPS_IN = { gallon: 16, gallons: 16, quart: 4, quarts: 4, qt: 4, pint: 2, pints: 2, pt: 2 };
// Measures that aren't a unit to shop by: dropped, leaving a plain count.
const LOOSE_MEASURES = new Set(['scoop', 'scoops', 'handful', 'handfuls', 'splash', 'splashes']);

const NUMBER_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, half: 0.5,
};

// How something is prepared or picked, not what to buy. Kept for containers,
// where they name the product ("1 can diced tomatoes"). Not "cooked": a cup of
// cooked rice weighs and feeds three times less than a cup of dry rice.
const PREP_WORDS = ['diced', 'minced', 'chopped', 'shredded', 'grated', 'sliced', 'drained', 'rinsed', 'divided',
  'softened', 'melted', 'packed', 'peeled', 'seeded', 'cubed', 'trimmed', 'halved', 'quartered',
  'beaten', 'scrubbed', 'finely', 'roughly', 'coarsely', 'thinly', 'freshly', 'lightly', 'firmly', 'fresh',
  'boneless', 'skinless', 'small', 'medium', 'large', 'extra-large', 'heaping', 'level', 'about', 'approximately'];

// Words that can sit before "or" and still describe the noun after it:
// "red or russet potatoes" is red potatoes, not "red".
const DESCRIBING = new Set(['red', 'yellow', 'white', 'green', 'orange', 'russet', 'gold', 'sweet', 'brown', 'black',
  'dark', 'light', 'whole', 'frozen', 'canned', 'dried', 'cooked', 'low-fat', 'nonfat', 'fat-free', ...PREP_WORDS]);

const STAPLES = new Set(['salt', 'kosher salt', 'sea salt', 'table salt', 'coarse kosher salt', 'pepper', 'black pepper',
  'coarse black pepper', 'salt and pepper', 'water', 'cold water', 'warm water', 'hot water', 'ice', 'olive oil',
  'extra-virgin olive oil', 'extra virgin olive oil', 'vegetable oil', 'canola oil', 'avocado oil', 'coconut oil',
  'cooking spray', 'oil', 'cumin', 'oregano', 'chili powder', 'paprika', 'smoked paprika', 'garlic powder',
  'onion powder', 'cinnamon', 'nutmeg', 'cayenne', 'cayenne pepper', 'red pepper flake', 'crushed red pepper flake',
  'crushed red pepper', 'italian seasoning', 'bay leaf', 'curry powder', 'turmeric', 'coriander', 'allspice',
  'chipotle powder', 'celery salt', 'poultry seasoning', 'pumpkin pie spice', 'thyme', 'rosemary', 'sage']);
// "ground"/"dried" mark a staple only for these: ground cumin yes, ground beef no.
const SPICES = new Set(['cumin', 'ginger', 'nutmeg', 'clove', 'cinnamon', 'allspice', 'coriander', 'mustard', 'sage',
  'thyme', 'oregano', 'basil', 'rosemary', 'parsley', 'dill', 'cayenne', 'turmeric', 'pepper', 'black pepper', 'chipotle',
  'marjoram', 'tarragon', 'cardamom', 'paprika']);

const SIZE_UNIT = '(fl\\.?\\s*oz|fluid\\s+ounces?|oz|ounces?|g|grams?|kg|ml|l|liters?|litres?|lbs?|pounds?)';

function unitOf(word) {
  if (word === 'T') return 'tbsp';
  if (word === 't') return 'tsp';
  const w = String(word).toLowerCase().replace(/\.$/, '');
  if (/^fl\.?\s*oz$|^fluid\s+ounces?$/.test(w)) return 'fl oz';
  return UNIT_WORDS[w] ?? null;
}

const SINGULAR = {
  chilies: 'chili', chiles: 'chile', cookies: 'cookie', brownies: 'brownie', veggies: 'veggie',
  leaves: 'leaf', halves: 'half', loaves: 'loaf',
};
const KEEP_PLURAL = new Set(['molasses', 'couscous', 'hummus', 'asparagus', 'swiss', 'oats', 'grits', 'greens',
  'noodles', 'chips', 'aminos', 'sprinkles', 'oats', 'brussels']);

/** The last word in its singular form: beans → bean, tomatoes → tomato, berries → berry. */
function singular(name) {
  const words = name.split(' ');
  const w = words.pop();
  let s = w;
  if (SINGULAR[w]) s = SINGULAR[w];
  else if (KEEP_PLURAL.has(w) || /(ss|us|is)$/.test(w) || w.length < 4) s = w;
  else if (/ies$/.test(w)) s = w.replace(/ies$/, 'y');
  else if (/oes$/.test(w)) s = w.replace(/es$/, '');
  else if (/(ches|shes|xes|zes)$/.test(w)) s = w.replace(/es$/, '');
  else if (/s$/.test(w)) s = w.replace(/s$/, '');
  return [...words, s].join(' ');
}

/** Remove "(…)" asides, nested ones too, and any bracket left unmatched. */
function dropAsides(t) {
  let prev;
  do { prev = t; t = t.replace(/\([^()]*\)/g, ' '); } while (t !== prev);
  return t.replace(/[()]/g, ' ');
}

/** What to look for in the store: lower case, singular, no amount, prep or brand words. */
function cleanName(text, unit) {
  let t = dropAsides(String(text).toLowerCase())
    .split(',')[0]
    .split(/\s[-–—]\s/)[0]
    .split(/\s+(?:instead of|dissolved|for|plus|to taste|as needed)\b/)[0]
    .replace(/\boptional\b/g, ' ')
    .replace(/\d+(?:\.\d+)?\s*%/g, ' ')
    .replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰*•]/g, ' ')
    .replace(/^\s*(?:(?:splash|handful)\s+)?of\s+/, ' ')
    .split(/\s\d/)[0];   // stray amounts left by unmatched brackets: "maple syrup 1/2 cup allulose"
  // "4 cloves or 1/2 teaspoon ground clove": the name is an alternative amount — can't tell.
  if (/^\s*or\b/.test(t)) return '';
  const [first, ...rest] = t.split(/\s+or\s+/);
  if (rest.length) {
    const before = first.trim();
    const afterWords = rest.join(' or ').trim().split(/\s+/);
    t = !before.includes(' ') && DESCRIBING.has(before) && afterWords.length > 1 ? `${before} ${afterWords.at(-1)}` : first;
  }
  if (!CONTAINERS.has(unit)) {
    t = t.replace(new RegExp(`\\b(?:${PREP_WORDS.join('|')})\\b`, 'g'), ' ');
  }
  t = t.replace(/\s+/g, ' ').trim().replace(/^(?:and|of)\s+/, '').replace(/\s+(?:and|of|in|or)$/, '');
  return t ? singular(t) : '';
}

function isStaple(name) {
  if (STAPLES.has(name)) return true;
  const m = name.match(/^(?:ground|dried)\s+(.+)$/);
  return Boolean(m && SPICES.has(m[1]));
}

/** One ingredient line → { qty, unit, size, name, staple }, or null for a header/blank line. */
export function parseIngredient(line) {
  let s = String(line ?? '').trim().replace(/^[-*•]\s*/, '');
  if (!s) return null;
  if (headingOf(s) != null) return null;
  // A label before the ingredient: "Sauce: 1 cup yogurt", "Optional: feta".
  s = s.replace(/^[A-Za-z][A-Za-z ]{0,24}:\s*/, '');
  // "1/ 2 tsp" → "1/2 tsp".
  s = s.replace(/^(\d+)\s*\/\s*(\d+)/, '$1/$2');

  let qty = null;
  let unit = null;
  let size = null;

  // "Juice of 1 lime": the fruit is what to buy. "Zest of 2 lemons" is two
  // lemons' zest, a couple of grams, not two lemons' weight.
  const juice = s.match(new RegExp(`^(juice|zest)\\s+(?:of|from)\\s+(${QTY}|a|an|one|two|three)\\s+(.+)$`, 'i'));
  if (juice) {
    const n = NUMBER_WORDS[juice[2].toLowerCase()] ?? parseQty(juice[2]);
    const fruit = cleanName(juice[3], null);
    const name = juice[1].toLowerCase() === 'zest' && fruit ? `${fruit} zest` : fruit;
    return { qty: n, unit: null, size: null, name, staple: false };
  }

  const num = s.match(new RegExp(`^(${QTY})(?:\\s*(?:-|–|to)\\s*(${QTY}))?\\s*`));
  if (num) {
    const a = parseQty(num[1]);
    const b = num[2] != null ? parseQty(num[2]) : null;
    qty = b != null ? Math.max(a, b) : a;
    s = s.slice(num[0].length);
  } else {
    const word = s.match(/^(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half)\s+/i);
    if (word) { qty = NUMBER_WORDS[word[1].toLowerCase()]; s = s.slice(word[0].length); }
    else if (/^(?:pinch|dash)\s+of\b/i.test(s)) qty = 1;    // "Pinch of salt"
    else if (/^dozens?\s/i.test(s)) qty = 1;                 // "dozen eggs", made 12 below
  }

  const readSize = () => {
    const paren = s.match(new RegExp(`^\\(\\s*(${QTY})\\s*-?\\s*${SIZE_UNIT}\\.?\\s*(?:each|can|jar)?\\s*\\)\\s*`, 'i'));
    // "1 15 oz. can corn", "two 12 ounce cans", "1 12-14 pound brisket"
    const bare = s.match(new RegExp(`^(${QTY})(?:\\s*-\\s*(${QTY}))?\\s*-?\\s*${SIZE_UNIT}\\.?\\s+(?=${CONTAINER_WORD}\\b)`, 'i'))
      ?? (qty != null ? s.match(new RegExp(`^(${QTY})\\s*-\\s*(${QTY})\\s*${SIZE_UNIT}\\.?\\s+`, 'i')) : null);
    if (paren) {
      size = { qty: parseQty(paren[1]), unit: unitOf(paren[2]) };
      s = s.slice(paren[0].length);
    } else if (bare) {
      const hi = bare[2] != null ? parseQty(bare[2]) : null;
      size = { qty: hi ?? parseQty(bare[1]), unit: unitOf(bare[3]) };
      s = s.slice(bare[0].length);
    }
  };

  if (qty != null) {
    readSize();
    const fl = s.match(/^(fl\.?\s*oz\.?|fluid\s+ounces?)(?=\s|$|,)\s*/i);
    const word = fl ?? s.match(/^([A-Za-z]+)\.?(?=\s|$|,)\s*/);
    const big = word && CUPS_IN[word[1].toLowerCase()];
    if (big) {
      qty *= big; unit = 'cup'; s = s.slice(word[0].length);
    } else if (word && /^dozens?$/i.test(word[1])) {
      qty *= 12; s = s.slice(word[0].length);     // "1 dozen eggs" is 12 eggs
    } else if (word && LOOSE_MEASURES.has(word[1].toLowerCase())) {
      s = s.slice(word[0].length);
    } else if (word && unitOf(word[1])) {
      unit = unitOf(word[1]);
      s = s.slice(word[0].length);
      // A second amount of the same kind: "1 lb 4 oz", "1 cup plus 2 tbsp",
      // "200 g + 50 g". Added up, in the first one's unit.
      const more = IN_BASE[unit] && s.match(new RegExp(`^(?:plus\\s+|\\+\\s*|and\\s+)?(${QTY})\\s*(fl\\.?\\s*oz|[A-Za-z]+)\\.?(?=\\s|$|,)\\s*`, 'i'));
      const unit2 = more && unitOf(/^fl/i.test(more[2]) ? 'fl oz' : more[2]);
      if (unit2 && IN_BASE[unit2]?.[0] === IN_BASE[unit][0]) {
        qty += (parseQty(more[1]) * IN_BASE[unit2][1]) / IN_BASE[unit][1];
        s = s.slice(more[0].length);
      }
      // "1 oz packet ranch mix": the weight is the packet's size.
      const box = SIZE_UNITS.has(unit) && !size ? s.match(new RegExp(`^${CONTAINER_WORD}\\b\\s*`, 'i')) : null;
      if (box) {
        size = { qty, unit };
        unit = unitOf(box[0].trim());
        qty = 1;
        s = s.slice(box[0].length);
      }
      if (!size) readSize();
    }
  }

  // A container's size given later in the line: "2 can black beans, rinsed (15-ounce)".
  if (CONTAINERS.has(unit) && !size) {
    const later = s.match(new RegExp(`\\(\\s*(${QTY})\\s*-?\\s*${SIZE_UNIT}\\.?\\s*\\)`, 'i'));
    if (later) size = { qty: parseQty(later[1]), unit: unitOf(later[2]) };
  }

  const name = cleanName(s, unit);
  const round = (n) => (n == null ? null : Math.round(n * 1000) / 1000);   // ⅓ cup → 0.333
  return { qty: round(qty), unit, size: size && { ...size, qty: round(size.qty) }, name, staple: isStaple(name) };
}

/** The entry to store for a line: null when it isn't an ingredient or couldn't be read. */
export function storedItem(line) {
  const e = parseIngredient(line);
  return e && e.name ? e : null;
}

const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The hand fixes in a saved recipe: every stored entry that differs from what
 * the parser reads from its line now, keyed by the line's text. Keyed by text,
 * not position, so a fix follows its line when lines are reordered, and is
 * dropped as soon as the line's text changes.
 */
export function fixesFromStored(lines, stored) {
  const fixes = {};
  (lines || []).forEach((line, i) => {
    const text = String(line).trim();
    const entry = (stored || [])[i];
    if (text && entry && !same(entry, storedItem(text))) fixes[text] = entry;
  });
  return fixes;
}

/** ingredient_items to save: one per line, same order — the hand fix if there is one, else the parser's reading. */
export function itemsForSave(lines, fixes = {}) {
  return (lines || []).map((line) => {
    const text = String(line).trim();
    const fix = fixes[text];
    return fix ? (fix.name ? fix : null) : storedItem(text);
  });
}

/** "2 can (15 oz) · great northern bean", for the grey line under each ingredient box. */
export function describeItem(e) {
  if (!e) return '';
  const amount = [e.qty != null ? String(Math.round(e.qty * 100) / 100) : '', e.unit ?? ''].filter(Boolean).join(' ');
  const size = e.size ? `(${e.size.qty} ${e.size.unit})` : '';
  return [[amount, size].filter(Boolean).join(' '), e.name].filter(Boolean).join(' · ') + (e.staple ? ' · staple' : '');
}
