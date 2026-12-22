import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as m from './helpers/measures.js';
import { matchPrice, packageLabel, itemCost, costLines, lineText, costSummary, sameFoodKey, foodBase, similarPrice } from '../docs/js/costs.js';

const item = (qty, unit, name, extra = {}) => ({ qty, unit, size: null, name, staple: false, ...extra });
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.005, `${a} is not ${b}`);

const PRICES = [
  { id: 1, name: 'Chicken Breast', size: 'per lb', price: 3, seen_on: '2026-11-01', ingredient_key: null },
  { id: 2, name: 'Cottage Cheese 1%', size: '24 oz', price: 3.48, seen_on: '2026-11-01', ingredient_key: null },
  { id: 3, name: 'Frozen Sweet Corn', size: '12 oz', price: 1.24, seen_on: '2026-11-01', ingredient_key: null },
  { id: 4, name: 'Frozen Sweet Corn Steamers', size: '10 oz', price: 1.5, seen_on: '2026-11-20', ingredient_key: null },
  { id: 5, name: 'Peaches & Cream Corn', size: '15 oz can', price: 0.98, seen_on: '2026-11-01', ingredient_key: 'creamed corn' },
];

test('matchPrice: by every word starting a word in the name, shortest name first', () => {
  assert.equal(matchPrice('frozen corn', PRICES).id, 3);
  assert.equal(matchPrice('chicken breast', PRICES).id, 1);
  assert.equal(matchPrice('cottage cheese', PRICES).id, 2);
  // "orn" is inside "Corn" but doesn't start a word.
  assert.equal(matchPrice('orn', PRICES), null);
  assert.equal(matchPrice('beef', PRICES), null);
  // Too short to match on.
  assert.equal(matchPrice('ox', PRICES), null);
});

test('matchPrice: a price linked to the food wins, and isn\'t matched to other foods', () => {
  assert.equal(matchPrice('creamed corn', PRICES).id, 5);
  assert.equal(matchPrice('corn', PRICES).id, 3);
  // Peaches & Cream Corn fits "cream corn" by name, but it is creamed corn's.
  assert.equal(matchPrice('cream corn', PRICES), null);
  const linked = PRICES.map((p) => (p.id === 4 ? { ...p, ingredient_key: 'frozen corn' } : p));
  assert.equal(matchPrice('frozen corn', linked).id, 4);
  // Two linked: the latest seen.
  const two = linked.map((p) => (p.id === 3 ? { ...p, ingredient_key: 'frozen corn', seen_on: '2026-12-01' } : p));
  assert.equal(matchPrice('frozen corn', two).id, 3);
});

test('packageLabel: the size, "per" as one of it, a size in the name, else one each', () => {
  assert.equal(packageLabel({ size: 'per lb' }, m), '1 lb');
  assert.equal(packageLabel({ size: '12 oz' }, m), '12 oz');
  assert.equal(packageLabel({ size: 'each' }, m), 'each');
  assert.equal(packageLabel({ size: null, name: 'Whole Milk, 1 gal' }, m), 'Whole Milk, 1 gal');
  assert.equal(packageLabel({ size: 'bag', name: 'Limes' }, m), '1 each');
  assert.deepEqual(m.sizeOf(packageLabel({ size: 'per lb' }, m)), { kind: 'g', value: 453.592 });
});

test('itemCost: the same kind of measure is exact', () => {
  const chicken = itemCost(item(2, 'lb', 'chicken breast'), PRICES[0], m);
  near(chicken.cost, 6);
  assert.equal(chicken.estimate, false);
  // "2 lb (907g)": the grams restate the two pounds, not one of two lots.
  const restated = itemCost(item(2, 'lb', 'chicken breast', { size: { qty: 907, unit: 'g' } }), PRICES[0], m);
  near(restated.cost, 3 * 907 / 453.592);
  // "2 cans (15 oz)" of a 15 oz can at $0.98: two cans.
  const beans = item(2, 'can', 'great northern bean', { size: { qty: 15, unit: 'oz' } });
  const c = itemCost(beans, { price: 0.98, size: '15 oz can' }, m);
  near(c.cost, 1.96);
  assert.equal(c.estimate, false);
  // Three limes at a quarter each.
  assert.deepEqual(itemCost(item(3, null, 'lime'), { price: 0.25, size: 'each' }, m), { cost: 0.75, estimate: false });
  // A jar in the recipe is one of the product, whatever it holds.
  assert.deepEqual(itemCost(item(1, 'jar', 'salsa'), { price: 2.5, size: '16 oz' }, m), { cost: 2.5, estimate: false });
});

test('itemCost: across kinds, by the food\'s weight, as an estimate', () => {
  // A cup of cottage cheese is 226 g; the tub is 24 oz (680 g).
  const c = itemCost(item(1, 'cup', 'cottage cheese'), PRICES[1], m);
  near(c.cost, 3.48 * 226 / (24 * 28.3495));
  assert.equal(c.estimate, true);
  // One onion (150 g) from a 3 lb bag.
  const o = itemCost(item(1, null, 'onion'), { price: 2.97, size: '3 lb bag' }, m);
  near(o.cost, 2.97 * 150 / (3 * 453.592));
  // A plural name is weighed as its singular (Plates' weights).
  const two = itemCost(item(2, null, 'yellow onions'), { price: 2.97, size: '3 lb bag' }, m);
  near(two.cost, 2.97 * 300 / (3 * 453.592));
  // What was learned for the food is used.
  const learned = [{ ingredient_key: 'cottage cheese', unit: 'cup', grams: 340 }];
  near(itemCost(item(1, 'cup', 'cottage cheese'), PRICES[1], m, learned).cost, 3.48 * 340 / (24 * 28.3495));
});

test('itemCost: nothing when the amounts can\'t be compared', () => {
  assert.equal(itemCost(item(1, 'cup', 'zzz mystery'), { price: 2, size: '12 oz' }, m), null);
  assert.equal(itemCost(item(null, null, 'chicken breast'), PRICES[0], m), null);
});

const CHILI = {
  servings_count: 6,
  ingredient_items: [
    item(2, 'lb', 'chicken breast'),
    item(1, 'cup', 'cottage cheese'),
    item(1, 'tsp', 'salt', { staple: true }),
    item(1, 'cup', 'beef broth'),
    null,
  ],
};

test('costLines: one per line, staples and headings skipped', () => {
  const lines = costLines(CHILI, PRICES, m);
  assert.equal(lines.length, 5);
  assert.deepEqual(lines.map((l) => l.kind), ['priced', 'priced', 'skip', 'unknown', 'skip']);
  assert.equal(lines[0].price.id, 1);
  assert.equal(lines[1].key, 'cottage cheese');
  assert.equal(costLines({ ingredient_items: [item(1, 'lb', '  Chicken   Breast ')] }, PRICES, m)[0].key, 'chicken breast');
  assert.equal(lines[3].price, null);
  assert.deepEqual(costLines({}, PRICES, m), []);
});

test('lineText: a cost, an estimate, the batch size, and lines without one', () => {
  assert.equal(lineText({ kind: 'priced', cost: 1.2, estimate: false }), '$1.20');
  assert.equal(lineText({ kind: 'priced', cost: 0.24, estimate: true }), '~$0.24');
  assert.equal(lineText({ kind: 'priced', cost: 1.2, estimate: false }, 2), '$2.40');
  assert.equal(lineText({ kind: 'unknown' }), '—');
  assert.equal(lineText({ kind: 'skip' }), '');
});

test('costSummary: total, per serving, and how many lines are not priced, at the batch size', () => {
  const lines = [
    { kind: 'priced', cost: 12, estimate: false },
    { kind: 'priced', cost: 0.3, estimate: true },
    { kind: 'skip' },
    { kind: 'skip' },
    { kind: 'unknown' },
  ];
  assert.deepEqual(costSummary(lines, 6), { total: '~$12.30', perServing: '~$2.05', unpriced: 1 });
  assert.deepEqual(costSummary(lines, 6, 2), { total: '~$24.60', perServing: '~$2.05', unpriced: 1 });
  assert.deepEqual(costSummary([lines[0]], 6), { total: '$12.00', perServing: '$2.00', unpriced: 0 });
  assert.equal(costSummary([lines[0]], null).perServing, '');
  assert.equal(costSummary([{ kind: 'unknown' }], 6), null);
  assert.equal(costSummary([], 6), null);
});

test('matchPrice: whole words only, plurals too, and names ending in the food first', () => {
  const book = [
    { id: 1, name: 'Eggplant', size: 'each', price: 1.48 },
    { id: 2, name: 'Great Value Large White Eggs', size: '18 ct', price: 4.5 },
    { id: 3, name: 'Cornstarch', size: '16 oz', price: 1.2 },
    { id: 4, name: 'Cream Cheese', size: '8 oz', price: 1.9 },
    { id: 5, name: 'Heavy Whipping Cream', size: '16 fl oz', price: 3.2 },
    { id: 6, name: 'Buttermilk', size: '32 fl oz', price: 2.1 },
    { id: 7, name: 'Fresh Strawberries', size: '16 oz', price: 2.5 },
  ];
  assert.equal(matchPrice('egg', book).id, 2);
  assert.equal(matchPrice('corn', book), null);
  assert.equal(matchPrice('cream', book).id, 5);
  assert.equal(matchPrice('butter', book), null);
  assert.equal(matchPrice('strawberry', book).id, 7);
});

test('packageLabel: "/lb", "$/lb", "price per lb" and a bare "lb" are one pound', () => {
  for (const size of ['/lb', '$/lb', 'price per lb', 'lb']) {
    assert.equal(m.sizeOf(packageLabel({ name: 'Chicken Breast', size }, m))?.kind, 'g', size);
    near(itemCost(item(2, 'lb', 'chicken breast'), { name: 'Chicken Breast', size, price: 3 }, m).cost, 6);
  }
});

test('itemCost: a can priced with no size is one can', () => {
  const c = itemCost(item(2, 'can', 'diced tomatoes'), { name: 'Diced Tomatoes', size: null, price: 0.98 }, m);
  near(c.cost, 1.96);
  assert.equal(c.estimate, false);
});

test('itemCost: a size of nothing gives no cost, not Infinity', () => {
  assert.equal(itemCost(item(4, 'oz', 'cheddar'), { name: 'Cheddar', size: '0 oz', price: 2 }, m), null);
});

test('costSummary: the total is the lines as shown, added up', () => {
  const lines = [1, 2, 3].map(() => ({ kind: 'priced', cost: 0.334, estimate: false }));
  assert.equal(costSummary(lines, 1).total, '$0.99');
});

test('itemCost: fractions, multipacks, pounds and ounces, hyphens and doz in a size (Plates fc902f3)', () => {
  near(itemCost(item(2, 'cup', 'milk'), { name: 'Milk', size: '1/2 gal', price: 2 }, m).cost, 0.5);
  near(itemCost(item(1, 'lb', 'ground beef'), { name: 'Ground Beef', size: '1/2 lb', price: 3 }, m).cost, 6);
  near(itemCost(item(12, 'oz', 'tomato sauce'), { name: 'Tomato Sauce', size: '2 x 12 oz', price: 2 }, m).cost, 1);
  near(itemCost(item(1.5, 'lb', 'ground turkey'), { name: 'Ground Turkey', size: '1 lb 8 oz', price: 9 }, m).cost, 9);
  near(itemCost(item(3, 'lb', 'potato'), { name: 'Potatoes', size: '3-lb bag', price: 2.5 }, m).cost, 2.5);
  near(itemCost(item(3, null, 'egg'), { name: 'Eggs', size: '1 doz', price: 2.4 }, m).cost, 0.6);
});

import { priceAge, priceSource } from '../docs/js/costs.js';

test('priceAge: days, then weeks, then months', () => {
  const today = new Date(2026, 11, 18);
  assert.equal(priceAge('2026-12-18', today), 'today');
  assert.equal(priceAge('2026-12-17', today), 'yesterday');
  assert.equal(priceAge('2026-12-16', today), '2 days ago');
  assert.equal(priceAge('2026-12-04', today), '2 weeks ago');
  assert.equal(priceAge('2026-09-18', today), '3 months ago');
  assert.equal(priceAge(null, today), '');
  assert.equal(priceAge('2026-12-20', today), '');
});

test('priceSource: store lookups, estimates, and your own prices', () => {
  const today = new Date(2026, 11, 18);
  assert.deepEqual(priceSource({ store: 'Walmart', source: 'serpapi', seen_on: '2026-11-01', checked_on: '2026-12-16' }, today),
    { kind: 'store', text: 'Walmart · 2 days ago' });
  assert.deepEqual(priceSource({ store: 'Estimate', seen_on: '2026-12-01' }, today), { kind: 'estimate', text: 'Estimate' });
  assert.deepEqual(priceSource({ store: 'WinCo Foods', source: null, seen_on: '2026-12-04', checked_on: '2026-12-17' }, today),
    { kind: 'mine', text: 'WinCo Foods · 2 weeks ago' });
  // Before the store is known (an older recipe_prices()), just the age.
  assert.deepEqual(priceSource({ seen_on: '2026-12-17' }, today), { kind: 'mine', text: 'yesterday' });
  assert.equal(priceSource(null, today), null);
});

import { neededPrices } from '../docs/js/costs.js';
import { storedItem } from '../docs/js/ingredients.js';

test('neededPrices: foods with no price at all, in the most recipes first, staples left out', () => {
  const R = (title, lines) => ({ title, ingredient_items: lines.map(storedItem) });
  const recipes = [
    R('Lemon Bars', ['2 lemons', '1 cup flour', '1 tsp salt']),
    R('Garlic Chicken', ['2 lemons', '2 lb chicken breast', '4 cloves garlic']),
    R('Soup', ['1 lb chicken breast', '2 carrots', '2 carrots, sliced', '2 cups spinach']),
  ];
  const prices = [{ id: 1, name: 'Chicken Breast', size: '1 lb', price: 3.5, seen_on: '2026-12-01', ingredient_key: null },
    { id: 2, name: 'Garlic', size: 'weird size', price: 0.5, seen_on: '2026-12-01', ingredient_key: null },
    // Priced, though a bag can't be compared with cups: it isn't needed.
    { id: 3, name: 'Spinach', size: '1 bag', price: 2, seen_on: '2026-12-01', ingredient_key: null }];
  assert.deepEqual(neededPrices(recipes, prices, m), [
    { key: 'lemon', recipes: ['Lemon Bars', 'Garlic Chicken'] },
    { key: 'carrot', recipes: ['Soup'] },
    { key: 'flour', recipes: ['Lemon Bars'] },
  ]);
});

import { servingCost } from '../docs/js/costs.js';

test('servingCost: per serving, a "+" when some foods have no price, nothing without servings or prices', () => {
  const prices = [{ id: 1, name: 'Chicken Breast', size: '1 lb', price: 4, seen_on: '2026-12-01', ingredient_key: null }];
  const R = (lines, servings_count) => ({ servings_count, ingredient_items: lines.map(storedItem) });
  assert.equal(servingCost(R(['2 lb chicken breast'], 4), prices, m), '$2.00');
  assert.equal(servingCost(R(['2 lb chicken breast', '2 lemons'], 4), prices, m), '$2.00+');
  assert.equal(servingCost(R(['2 lb chicken breast'], null), prices, m), '');
  assert.equal(servingCost(R(['2 lemons'], 4), prices, m), '');
});

test("matchPrice: of a food's linked prices, Walmart's wins, else the latest seen", () => {
  const linked = (id, store, seen_on) => ({ id, name: `t-${id}`, size: '1 lb', price: id, store, seen_on, ingredient_key: 'beef' });
  const smiths = linked(1, "Smith's", '2026-12-20');
  const walmart = linked(2, 'Walmart', '2026-11-01');
  const costco = linked(3, 'Costco', '2026-12-21');
  assert.equal(matchPrice('beef', [smiths, walmart, costco]).id, 2, 'older, but Walmart');
  assert.equal(matchPrice('beef', [smiths, costco]).id, 3, 'no Walmart: the latest');
  assert.equal(matchPrice('beef', [smiths, linked(4, 'Walmart', '2026-10-01'), walmart]).id, 2, 'two Walmart: the latest of them');
  assert.equal(matchPrice('beef', [smiths, linked(5, 'Walmart Supercenter', '2026-01-01')]).id, 5);
});

// The same pairs are checked against the database's food_canon in supabase/tests/same_food.sql.
export const SAME_FOOD = [
  ['plain fat-free greek yogurt', 'plain nonfat greek yogurt'],
  ['fat free milk', 'nonfat milk'],
  ['non-fat cottage cheese', 'nonfat cottage cheese'],
  ['skim milk', 'nonfat milk'],
  ['2% milk', 'reduced fat milk'],
  ['1% milk', 'low fat milk'],
  ['low-fat cottage cheese', 'low fat cottage cheese'],
  ['reduced-fat feta', 'reduced fat feta'],
];
export const NOT_SAME_FOOD = [
  ['milk', 'nonfat milk'],
  ['whole milk', '2% milk'],
  ['2% milk', '1% milk'],
  ['reduced fat milk', 'low fat milk'],
  ['skim milk', 'skim mozzarella'],
  ['2% cottage cheese', 'reduced fat cottage cheese'],
];

test('sameFoodKey: wordings of one food come out alike, different foods do not', () => {
  for (const [a, b] of SAME_FOOD) assert.equal(sameFoodKey(a), sameFoodKey(b), `${a} = ${b}`);
  for (const [a, b] of NOT_SAME_FOOD) assert.notEqual(sameFoodKey(a), sameFoodKey(b), `${a} != ${b}`);
});

test('matchPrice: a price linked to the same food in other words is used', () => {
  const tub = { id: 83, name: 'Great Value Greek Plain Nonfat Yogurt, 32 oz Tub', size: '32 oz', price: 3.28, store: 'Walmart', ingredient_key: 'plain nonfat greek yogurt' };
  const gallon = { id: 32, name: 'Great Value 2% Reduced Fat Milk, Gallon', size: '1 gal', price: 3.38, store: 'Walmart', ingredient_key: '2% milk' };
  const whole = { id: 7, name: 'Great Value Whole Milk, Gallon', size: '1 gal', price: 3.2, store: 'Walmart', ingredient_key: 'milk' };
  assert.equal(matchPrice('plain fat-free greek yogurt', [tub]).id, 83);
  assert.equal(matchPrice('reduced fat milk', [whole, gallon]).id, 32);
  assert.equal(matchPrice('milk', [gallon, whole]).id, 7);
  assert.equal(matchPrice('whole milk', [gallon]), null);
});

const GV_1PCT = { id: 32, name: 'Great Value 1% Low-Fat Milk, Gallon', size: '1 gal', price: 3.38, store: 'Walmart', seen_on: '2026-12-17', ingredient_key: '1% milk' };
const SMITHS_WHOLE = { id: 401, name: 'Mountain Dairy Whole Milk Gallon, 1 gal', size: '1 gal', price: 3.29, store: "Smith's", seen_on: '2026-12-22', ingredient_key: 'milk' };
const COCONUT = { id: 50, name: 'Thai Kitchen Coconut Milk, 13.66 oz', size: '13.66 oz', price: 2.1, store: 'Walmart', seen_on: '2026-12-01', ingredient_key: 'coconut milk' };

test('foodBase: the food with its fat level left out', () => {
  assert.equal(foodBase('reduced fat milk'), 'milk');
  assert.equal(foodBase('2% milk'), 'milk');
  assert.equal(foodBase('1% milk'), 'milk');
  assert.equal(foodBase('whole milk'), 'milk');
  assert.equal(foodBase('plain nonfat greek yogurt'), 'plain greek yogurt');
  assert.equal(foodBase('part-skim mozzarella'), 'mozzarella');
  assert.equal(foodBase('coconut milk'), 'coconut milk');
  assert.equal(foodBase('wholesome granola'), 'wholesome granola');
});

test('similarPrice: the same food at another fat level, Walmart first; never another food or an estimate', () => {
  assert.equal(similarPrice('reduced fat milk', [SMITHS_WHOLE, GV_1PCT, COCONUT]).id, 32);
  assert.equal(similarPrice('reduced fat milk', [SMITHS_WHOLE, COCONUT]).id, 401);
  assert.equal(similarPrice('reduced fat milk', [COCONUT]), null);
  assert.equal(similarPrice('coconut milk', [GV_1PCT]), null);
  assert.equal(similarPrice('2% milk', [{ ...GV_1PCT, store: 'Estimate' }]), null);
  assert.equal(similarPrice('2% milk', [{ ...GV_1PCT, ingredient_key: null }]), null);
  // Its own wording isn't "similar": that is matchPrice's.
  assert.equal(similarPrice('1% milk', [GV_1PCT]), null);
});

test('costLines: with no price of its own, a line borrows the same food at another fat level, as an estimate', () => {
  const recipe = { ingredient_items: [item(1, 'cup', 'reduced fat milk'), item(1, 'cup', 'coconut milk')] };
  const [milk, coconut] = costLines(recipe, [GV_1PCT], m);
  assert.equal(milk.kind, 'priced');
  assert.equal(milk.price.id, 32);
  assert.equal(milk.similar, '1% milk');
  assert.equal(milk.estimate, true);
  assert.equal(lineText(milk), '~$0.21');
  assert.deepEqual([coconut.kind, coconut.price], ['unknown', null]);
  // Its own price wins, and isn't marked borrowed.
  const own = { ...GV_1PCT, id: 33, name: 'Great Value 2% Reduced Fat Milk, Gallon', ingredient_key: '2% milk' };
  const [mine] = costLines(recipe, [GV_1PCT, own], m);
  assert.deepEqual([mine.price.id, mine.similar, mine.estimate], [33, undefined, false]);
});

test('neededPrices: a food costed from a borrowed price still needs its own', () => {
  const recipes = [{ title: 'Smoothie', ingredient_items: [item(1, 'cup', 'reduced fat milk')] }];
  assert.deepEqual(neededPrices(recipes, [GV_1PCT], m), [{ key: 'reduced fat milk', recipes: ['Smoothie'] }]);
});
