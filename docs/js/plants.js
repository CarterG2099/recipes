/**
 * plants.js — counting the different whole plant foods in a recipe, by kind,
 * from its free-text ingredient lines. No AI: a word list, matched longest
 * phrase first, after removing the phrases where a plant word isn't the plant
 * ("lemon pepper", "garlic powder", "olive oil", "red pepper flakes").
 *
 * Whole plant foods only: vegetables, fruit, grains, legumes, nuts and seeds.
 * Herbs, spices, oils, vinegars, extracts, plant milks and sugars don't count.
 * Fresh garlic counts as a vegetable. Each different plant counts once, so two
 * cans of tomatoes and some tomato paste are one plant.
 */

import { headingOf } from './heading.js';

export const PLANT_KINDS = [
  { key: 'veg', emoji: '🥬', one: 'veg', many: 'veg' },
  { key: 'fruit', emoji: '🍎', one: 'fruit', many: 'fruit' },
  { key: 'grain', emoji: '🌾', one: 'grain', many: 'grains' },
  { key: 'legume', emoji: '🫘', one: 'legume', many: 'legumes' },
  { key: 'nut', emoji: '🥜', one: 'nut or seed', many: 'nuts & seeds' },
];

// Phrases where a plant word appears but the plant isn't there. Removed first.
const NOT_PLANTS = [
  'lemon[ -]?pepper', 'garlic (?:powder|salt|granules)', 'onion (?:powder|salt|flakes|soup(?: mix)?)',
  'chil[ei] (?:powder|flakes?|sauce|oil|seasoning|paste|crisp)', 'sweet chil[ei]', 'red pepper flakes?',
  'crushed red pepper', 'cayenne(?: pepper)?', '(?:black|white|ground|cracked) pepper', 'pepper ?jack', 'peppercorns?',
  '(?:vegetable|olive|coconut|canola|sesame|avocado|peanut|corn|sunflower|grapeseed|walnut|almond) oil',
  '(?:vegetable|veggie) (?:broth|stock|bouillon)', 'corn ?starch', 'corn syrup',
  '(?:rice|apple cider|cider|balsamic|red wine|white wine|sherry|wine) vinegar', 'rice wine', 'soy sauce',
  'cream of (?:tartar|mushroom|chicken|celery|potato)', 'celery (?:salt|seeds?)', 'fennel seeds?', 'mustard seeds?',
  'cumin seeds?', 'coriander seeds?', 'caraway seeds?', 'poppy seeds?',
  '(?:almond|oat|soy|rice|coconut|cashew|hemp) (?:milk|creamer)', 'coconut (?:cream|water|aminos|sugar)',
  '(?:vanilla|almond|lemon|orange|peppermint|coconut) extract', 'vanilla beans?', 'coffee beans?', 'jelly beans?',
  'maple syrup', '(?:apple|pumpkin) pie spice',
];

// [kind, plant, phrases]. Each phrase also matches its plural (s / es).
const PLANTS = [
  // Vegetables
  ['veg', 'artichoke', ['artichokes? hearts?', 'artichoke']],
  ['veg', 'arugula', ['arugula', 'rocket leaves']],
  ['veg', 'asparagus', ['asparagus']],
  ['veg', 'beet', ['beetroot', 'beet']],
  ['veg', 'bell pepper', ['bell peppers?', '(?:red|green|yellow|orange|sweet|mini) peppers?', 'roasted red peppers?', 'peppers']],
  ['veg', 'bok choy', ['bok choy', 'pak choi']],
  ['veg', 'broccoli', ['broccoli rice', 'broccoli', 'broccolini']],
  ['veg', 'brussels sprouts', ['brussels? sprouts?']],
  ['veg', 'cabbage', ['cabbage', 'coleslaw mix', 'slaw mix', 'sauerkraut', 'kimchi']],
  ['veg', 'carrot', ['carrot']],
  ['veg', 'cauliflower', ['riced cauliflower', 'cauliflower rice', 'cauliflower']],
  ['veg', 'celery', ['celery']],
  ['veg', 'chard', ['swiss chard', 'chard']],
  ['veg', 'collard greens', ['collard greens?', 'collards']],
  ['veg', 'corn', ['corn on the cob', 'corn kernels?', 'sweet corn', 'corn']],
  ['veg', 'cucumber', ['cucumber', 'pickles?', 'gherkins?']],
  ['veg', 'eggplant', ['eggplant', 'aubergine']],
  ['veg', 'fennel', ['fennel bulb', 'fennel']],
  ['veg', 'garlic', ['garlic cloves?', 'cloves? (?:of )?garlic', 'garlic']],
  ['veg', 'green beans', ['green beans?', 'string beans?', 'wax beans?', 'haricots? verts?']],
  ['veg', 'green onion', ['green onions?', 'scallions?', 'spring onions?']],
  ['veg', 'jalapeño', ['jalapeno(?: peppers?)?']],
  ['veg', 'poblano', ['poblano(?: peppers?)?']],
  ['veg', 'serrano', ['serrano(?: peppers?)?']],
  ['veg', 'habanero', ['habanero(?: peppers?)?']],
  ['veg', 'anaheim', ['anaheim(?: peppers?)?']],
  ['veg', 'banana pepper', ['banana peppers?', 'pepperoncini']],
  ['veg', 'green chile', ['green chil(?:e|i|ie)s?', 'hatch chil(?:e|i|ie)s?']],
  ['veg', 'chipotle', ['chipotles?(?: peppers?)?(?: in adobo)?']],
  ['veg', 'chile', ['chil(?:e|i) peppers?', 'chiles', 'chilies', 'chilis', 'chile']],
  ['veg', 'kale', ['kale']],
  ['veg', 'leek', ['leek']],
  ['veg', 'lettuce', ['lettuce', 'romaine', 'mixed greens', 'salad greens', 'spring mix', 'iceberg']],
  ['veg', 'mushroom', ['mushroom', 'cremini', 'crimini', 'portobello', 'portabella', 'shiitake', 'oyster mushrooms?']],
  ['veg', 'okra', ['okra']],
  ['veg', 'olive', ['olive', 'kalamatas?', 'castelvetrano']],
  ['veg', 'onion', ['onion', 'shallots?']],
  ['veg', 'parsnip', ['parsnip']],
  ['veg', 'peas', ['snap peas?', 'snow peas?', 'sugar snap peas?', 'green peas?', 'peas']],
  ['veg', 'potato', ['potato', 'russets?', 'yukon golds?', 'hash browns?', 'tater tots?', 'gnocchi']],
  ['veg', 'sweet potato', ['sweet potato', 'yams?']],
  ['veg', 'pumpkin', ['pumpkin']],
  ['veg', 'radish', ['radish']],
  ['veg', 'spinach', ['spinach']],
  ['veg', 'squash', ['butternut squash', 'acorn squash', 'spaghetti squash', 'delicata squash', 'yellow squash', 'squash']],
  ['veg', 'zucchini', ['zucchini noodles', 'zoodles', 'zucchini', 'courgette']],
  ['veg', 'tomatillo', ['salsa verde', 'tomatillo']],
  ['veg', 'tomato', ['cherry tomato', 'grape tomato', 'tomato', 'marinara', 'passata', 'pico de gallo', 'salsa']],
  ['veg', 'turnip', ['turnip', 'rutabaga']],
  ['veg', 'water chestnut', ['water chestnuts?']],
  ['veg', 'bean sprouts', ['bean sprouts?']],
  ['veg', 'jicama', ['jicama']],
  ['veg', 'seaweed', ['seaweed', 'nori']],
  ['veg', 'mixed vegetables', ['mixed vegetables?', 'frozen vegetables?', 'stir[ -]fry vegetables?', 'veggies', 'vegetables']],

  // Fruit
  ['fruit', 'apple', ['applesauce', 'apple']],
  ['fruit', 'apricot', ['apricot']],
  ['fruit', 'avocado', ['avocado', 'guacamole']],
  ['fruit', 'banana', ['banana']],
  ['fruit', 'blackberry', ['blackberry', 'blackberries']],
  ['fruit', 'blueberry', ['blueberry', 'blueberries']],
  ['fruit', 'cherry', ['cherry', 'cherries']],
  ['fruit', 'cranberry', ['cranberry', 'cranberries', 'craisins']],
  ['fruit', 'dates', ['dates', 'medjool']],
  ['fruit', 'fig', ['fig']],
  ['fruit', 'grape', ['grape']],
  ['fruit', 'grapefruit', ['grapefruit']],
  ['fruit', 'kiwi', ['kiwi', 'kiwifruit']],
  ['fruit', 'lemon', ['lemon']],
  ['fruit', 'lime', ['lime']],
  ['fruit', 'mango', ['mango']],
  ['fruit', 'melon', ['watermelon', 'cantaloupe', 'honeydew', 'melon']],
  ['fruit', 'orange', ['mandarin', 'clementine', 'tangerine', 'orange']],
  ['fruit', 'papaya', ['papaya']],
  ['fruit', 'peach', ['peach', 'nectarine']],
  ['fruit', 'pear', ['pear']],
  ['fruit', 'pineapple', ['pineapple']],
  ['fruit', 'plum', ['plum', 'prune']],
  ['fruit', 'pomegranate', ['pomegranate', 'pomegranate seeds?']],
  ['fruit', 'raisin', ['raisin']],
  ['fruit', 'raspberry', ['raspberry', 'raspberries']],
  ['fruit', 'strawberry', ['strawberry', 'strawberries']],
  ['fruit', 'mixed berries', ['mixed berries', 'berries']],
  ['fruit', 'coconut', ['coconut flour', 'shredded coconut', 'coconut flakes?', 'coconut']],

  // Grains
  ['grain', 'rice', ['rice flour', 'rice noodles?', 'brown rice', 'white rice', 'wild rice', 'jasmine', 'basmati', 'arborio', 'rice']],
  ['grain', 'oats', ['oat flour', 'rolled oats', 'oatmeal', 'oats']],
  ['grain', 'corn', ['corn tortillas?', 'corn flour', 'cornmeal', 'cornbread', 'polenta', 'grits', 'masa', 'popcorn', 'tortilla chips', 'corn chips']],
  ['grain', 'wheat', [
    'whole wheat', 'all[ -]purpose flour', 'bread flour', 'flour', 'breadcrumbs', 'bread crumbs', 'panko', 'bread', 'sourdough',
    'egg noodles', 'lasagna noodles', 'noodles', 'pasta', 'spaghetti', 'penne', 'macaroni', 'fettuccine', 'linguine', 'rigatoni',
    'orzo', 'couscous', 'flour tortillas?', 'tortillas?', 'pitas?', 'naan', 'bagels?', 'buns', 'crackers', 'croutons', 'pizza dough',
    'english muffins?', 'wheat',
  ]],
  ['grain', 'bulgur', ['bulgur', 'bulgar']],
  ['grain', 'farro', ['farro']],
  ['grain', 'quinoa', ['quinoa']],
  ['grain', 'barley', ['barley']],
  ['grain', 'millet', ['millet']],
  ['grain', 'buckwheat', ['buckwheat', 'soba']],
  ['grain', 'rye', ['rye']],

  // Legumes
  ['legume', 'black beans', ['black beans?']],
  ['legume', 'kidney beans', ['kidney beans?']],
  ['legume', 'pinto beans', ['pinto beans?', 'refried beans?']],
  ['legume', 'white beans', ['cannellini(?: beans?)?', 'great northern(?: beans?)?', 'navy beans?', 'white beans?', 'baked beans?', 'butter beans?', 'lima beans?']],
  ['legume', 'chickpeas', ['chickpea flour', 'chickpeas?', 'garbanzos?(?: beans?)?', 'hummus']],
  ['legume', 'lentils', ['lentils?']],
  ['legume', 'split peas', ['split peas?', 'black[ -]eyed peas?']],
  ['legume', 'soy', ['edamame', 'soybeans?', 'tofu', 'tempeh']],
  ['legume', 'beans', ['beans']],

  // Nuts & seeds
  ['nut', 'almond', ['almond flour', 'almond butter', 'almonds?']],
  ['nut', 'cashew', ['cashew']],
  ['nut', 'peanut', ['peanut butter', 'peanuts?']],
  ['nut', 'pecan', ['pecan']],
  ['nut', 'pine nuts', ['pine nuts', 'pignoli']],
  ['nut', 'pistachio', ['pistachio']],
  ['nut', 'walnut', ['walnut']],
  ['nut', 'hazelnut', ['hazelnut', 'filberts?']],
  ['nut', 'macadamia', ['macadamia(?: nuts?)?']],
  ['nut', 'chestnut', ['chestnut']],
  ['nut', 'chia', ['chia(?: seeds?)?']],
  ['nut', 'flax', ['flax ?seeds?', 'flax ?meal', 'ground flax', 'flax']],
  ['nut', 'hemp', ['hemp (?:seeds?|hearts)']],
  ['nut', 'pumpkin seeds', ['pumpkin seeds', 'pepitas']],
  ['nut', 'sesame', ['sesame seeds?', 'tahini']],
  ['nut', 'sunflower seeds', ['sunflower seeds?']],
  ['nut', 'mixed nuts', ['mixed nuts', 'nuts']],
];

// Names for a mix of plants.
const MIXES = [
  { re: /\bmirepoix\b/g, plants: [['veg', 'onion'], ['veg', 'celery'], ['veg', 'carrot']] },
];

// Every phrase, longest first, so "sweet potato" wins over "potato" and
// "green beans" over "beans".
const MATCHERS = PLANTS
  .flatMap(([kind, plant, phrases]) => phrases.map((p) => ({ kind, plant, re: new RegExp(`\\b${p}(?:e?s)?\\b`, 'g'), len: p.length })))
  .sort((a, b) => b.len - a.len);

const SKIP = new RegExp(`\\b(?:${NOT_PLANTS.join('|')})\\b`, 'g');

/** Lower-cased, accent-free, without "(…)" asides. */
function clean(line) {
  return String(line)
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/\s+/g, ' ');
}

function match(text) {
  text = ` ${text} `.replace(SKIP, ' ');
  const found = [];
  for (const mix of MIXES) {
    mix.re.lastIndex = 0;
    if (mix.re.test(text)) {
      for (const [kind, plant] of mix.plants) found.push({ plant, kind });
      text = text.replace(mix.re, ' ');
    }
  }
  for (const m of MATCHERS) {
    m.re.lastIndex = 0;
    if (m.re.test(text)) {
      if (!found.some((f) => f.plant === m.plant)) found.push({ plant: m.plant, kind: m.kind });
      text = text.replace(m.re, ' ');
    }
  }
  return found;
}

/**
 * The plants in one ingredient line: [{ plant, kind }]. With "A or B", only
 * the first choice counts ("broccoli or cauliflower" is broccoli) — unless the
 * first part names no plant, as in "red or russet potatoes".
 */
export function plantsInLine(line) {
  if (headingOf(line) != null) return [];
  const text = clean(line);
  const [first] = text.split(/\bor\b/);
  const inFirst = match(first);
  return inFirst.length || first === text ? inFirst : match(text);
}

/**
 * The different plants across a recipe's ingredients.
 * Returns { total, counts: { veg, fruit, grain, legume, nut }, plants: [{ plant, kind }] }.
 */
export function plantCount(ingredients) {
  const seen = new Map();
  for (const line of ingredients || []) {
    for (const p of plantsInLine(line)) if (!seen.has(p.plant)) seen.set(p.plant, p);
  }
  const plants = [...seen.values()];
  const counts = Object.fromEntries(PLANT_KINDS.map((k) => [k.key, 0]));
  for (const p of plants) counts[p.kind]++;
  return { total: plants.length, counts, plants };
}
