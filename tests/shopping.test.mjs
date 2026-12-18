/**
 * shopping.js — recipes on the list become one list: amounts scaled and added
 * up per food, staples set aside, store sections, and how many of a priced
 * product to buy. Plates' measures.js is the copy in tests/helpers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as m from './helpers/measures.js';
import { storedItem } from '../docs/js/ingredients.js';
import { aisleOf, amountText, fraction, pluralName, buildList, byAisle, listTotal, stepTimes, AISLES, OTHER } from '../docs/js/shopping.js';

const recipe = (id, title, lines) => ({ id, title, ingredient_items: lines.map(storedItem) });
const DIP = recipe(1, 'Bean Dip', [
  '1 (16 ounce) can refried beans', '1 cup chunky salsa', '1 cup shredded Monterey Jack cheese',
  '3/4 cup plain nonfat Greek yogurt', '1 tablespoon chili powder', '1/4 teaspoon salt',
]);
const CHILI = recipe(2, 'White Chicken Chili', [
  '3 lb boneless skinless chicken breast', '2 cans (15 oz) great northern beans', '1 onion, diced',
  '1 cup shredded Monterey Jack cheese', '1/2 cup chunky salsa', '1 tsp chili powder',
]);
const byKey = (list, key) => list.lines.filter((l) => l.key === key);

test('fraction: rounds up to the nearest quarter or third, as a cook writes it', () => {
  assert.equal(fraction(1), '1');
  assert.equal(fraction(1.4), '1½');
  assert.equal(fraction(0.3), '⅓');
  assert.equal(fraction(0.26), '⅓');
  assert.equal(fraction(0.25), '¼');
  assert.equal(fraction(2.9), '3');
  assert.equal(fraction(12.2), '13');
});

test('amountText: weights in oz then lb, volumes in cups then spoons, counts with their unit', () => {
  assert.equal(amountText('g', 113.4), '4 oz');
  assert.equal(amountText('g', 28.35 * 2.5), '2½ oz');
  assert.equal(amountText('g', 453.592 * 3), '3 lb');
  assert.equal(amountText('ml', 236.588 * 1.5), '1½ cups');
  assert.equal(amountText('ml', 236.588), '1 cup');
  assert.equal(amountText('ml', 14.7868 * 2), '2 tbsp');
  assert.equal(amountText('ml', 4.92892), '1 tsp');
  assert.equal(amountText('count', 2, 'can'), '2 cans');
  assert.equal(amountText('count', 1, 'can'), '1 can');
  assert.equal(amountText('count', 3, 'each'), '3');
  assert.equal(amountText('count', 2, 'clove'), '2 cloves');
  assert.equal(amountText('count', 2, 'box'), '2 boxes');
  assert.equal(amountText('none', null), '');
});

test('pluralName: more than one of a counted food reads as plural', () => {
  assert.equal(pluralName('poblano pepper'), 'poblano peppers');
  assert.equal(pluralName('great northern bean'), 'great northern beans');
  assert.equal(pluralName('tomato'), 'tomatoes');
  assert.equal(pluralName('cherry'), 'cherries');
  assert.equal(pluralName('peach'), 'peaches');
  assert.equal(pluralName('egg whites'), 'egg whites');
});

test('buildList: a counted food is plural when there is more than one, and "each" is not a size to buy', () => {
  const r = recipe(7, 'Salsa', ['2 poblano peppers', '1 onion', '2 cans (15 oz) black beans']);
  const prices = [{ id: 1, name: 'Poblano Pepper', size: 'each', price: 0.52, ingredient_key: null }];
  const list = buildList([{ recipe: r, times: 1 }], prices, m);
  assert.deepEqual(list.lines.map((l) => l.name), ['black beans', 'onion', 'poblano peppers']);
  assert.equal(list.lines.find((l) => l.key.includes('poblano')).buy, '2');
});

test('aisleOf: puts foods in the section you would find them in', () => {
  const cases = {
    'refried bean': 'Canned & jarred', 'chunky salsa': 'Canned & jarred', 'chicken broth': 'Canned & jarred',
    'boneless skinless chicken breast': 'Meat & seafood', 'ground beef': 'Meat & seafood',
    'monterey jack cheese': 'Dairy & eggs', 'pepper jack cheese': 'Dairy & eggs', 'egg': 'Dairy & eggs',
    'plain nonfat greek yogurt': 'Dairy & eggs', 'peanut butter': 'Canned & jarred',
    'onion': 'Produce', 'poblano pepper': 'Produce', 'lime': 'Produce',
    'frozen corn': 'Frozen', 'corn tortilla': 'Bread & bakery', 'egg noodle': 'Pasta, rice & grains',
    'tortilla chips': 'Snacks', 'chocolate chips': 'Baking', 'rolled oat': 'Baking',
    'soy sauce': 'Sauces & condiments', 'paper towel': OTHER,
  };
  for (const [food, aisle] of Object.entries(cases)) assert.equal(aisleOf(food), aisle, food);
  for (const a of Object.values(cases)) assert.ok(AISLES.includes(a), a);
});

test('buildList: one recipe becomes a line per food, with staples set aside', () => {
  const list = buildList([{ recipe: DIP, times: 1 }], [], m);
  assert.deepEqual(list.lines.map((l) => l.name), ['chunky salsa', 'monterey jack cheese', 'plain nonfat greek yogurt', 'refried bean']);
  assert.deepEqual(list.pantry.map((p) => p.name).sort(), ['chili powder', 'salt']);
  const beans = list.lines.find((l) => l.name === 'refried bean');
  assert.equal(beans.amount, '1 can (16 oz)');
  assert.deepEqual(beans.recipes, ['Bean Dip']);
});

test('buildList: the same food in two recipes is one line, added up, naming both', () => {
  const list = buildList([{ recipe: DIP, times: 1 }, { recipe: CHILI, times: 1 }], [], m);
  const jack = byKey(list, m.ingredientKey('Monterey Jack cheese'));
  assert.equal(jack.length, 1);
  assert.equal(jack[0].amount, '2 cups');
  assert.deepEqual(jack[0].recipes, ['Bean Dip', 'White Chicken Chili']);
  const salsa = byKey(list, m.ingredientKey('chunky salsa'));
  assert.equal(salsa[0].amount, '1½ cups');
  // A staple in both is one pantry entry naming both.
  const chili = list.pantry.find((p) => p.name === 'chili powder');
  assert.deepEqual(chili.recipes, ['Bean Dip', 'White Chicken Chili']);
});

test('buildList: batches scale the amounts', () => {
  const list = buildList([{ recipe: CHILI, times: 2 }], [], m);
  assert.equal(list.lines.find((l) => l.name.includes('chicken')).amount, '6 lb');
  assert.equal(list.lines.find((l) => l.name === 'onions').amount, '2');
  assert.equal(list.lines.find((l) => l.name.includes('northern')).amount, '4 cans (15 oz)');
  const half = buildList([{ recipe: CHILI, times: 0.5 }], [], m);
  assert.equal(half.lines.find((l) => l.name.includes('chicken')).amount, '1½ lb');
});

test('buildList: cans of different sizes are added up by weight instead', () => {
  const a = recipe(5, 'A', ['1 (15 oz) can black beans']);
  const b = recipe(6, 'B', ['1 (29 oz) can black beans']);
  const list = buildList([{ recipe: a, times: 1 }, { recipe: b, times: 1 }], [], m);
  assert.equal(list.lines.length, 1);
  assert.equal(list.lines[0].amount, '2¾ lb');
});

test('buildList: amounts in different kinds of measure stay apart', () => {
  const a = recipe(3, 'A', ['1 cup shredded chicken']);
  const b = recipe(4, 'B', ['1 lb shredded chicken']);
  const list = buildList([{ recipe: a, times: 1 }, { recipe: b, times: 1 }], [], m);
  assert.deepEqual(list.lines.map((l) => l.amount).sort(), ['1 cup', '1 lb']);
  assert.notEqual(list.lines[0].id, list.lines[1].id);
});

test('buildList: a priced food says how many to buy and what that costs', () => {
  const prices = [
    { id: 1, name: 'Great Value Shredded Monterey Jack Cheese', size: '8 oz', price: 2.24, seen_on: '2026-12-01', ingredient_key: null },
    { id: 2, name: 'Great Value Refried Beans', size: '16 oz', price: 0.98, seen_on: '2026-12-01', ingredient_key: null },
  ];
  const list = buildList([{ recipe: DIP, times: 2 }], prices, m);
  const beans = list.lines.find((l) => l.name === 'refried beans');
  assert.equal(beans.buy, '2 × 16 oz');
  assert.equal(beans.cost, 1.96);
  const salsa = list.lines.find((l) => l.name === 'chunky salsa');
  assert.equal(salsa.buy, '');
  assert.equal(salsa.cost, null);
});

test('buildList: ticked lines and staples someone is out of come back from what is stored', () => {
  const list = buildList([{ recipe: DIP, times: 1 }], [], m, {
    checked: new Set([buildList([{ recipe: DIP, times: 1 }], [], m).lines[0].id]),
    out: new Set(['salt']),
  });
  assert.equal(list.lines[0].checked, true);
  assert.equal(list.lines.filter((l) => l.checked).length, 1);
  assert.ok(list.lines.some((l) => l.key === 'salt'), 'salt moves onto the list');
  assert.ok(!list.pantry.some((p) => p.key === 'salt'));
});

test('buildList: works without measures.js, as a plain list with no counts', () => {
  const list = buildList([{ recipe: DIP, times: 1 }], [{ id: 1, name: 'Refried Beans', size: '16 oz', price: 1, ingredient_key: null }], null);
  assert.equal(list.lines.length, 4);
  assert.ok(list.lines.every((l) => l.buy === '' && l.cost === null));
});

test('byAisle: sections in walking order, what is left to get first', () => {
  const lines = [
    { id: 'a', name: 'yogurt', aisle: 'Dairy & eggs', checked: true },
    { id: 'b', name: 'cheese', aisle: 'Dairy & eggs', checked: false },
    { id: 'c', name: 'onion', aisle: 'Produce', checked: false },
    { id: 'd', name: 'paper towels', aisle: OTHER, checked: false },
  ];
  const groups = byAisle(lines);
  assert.deepEqual(groups.map((g) => g.name), ['Produce', 'Dairy & eggs', OTHER]);
  assert.deepEqual(groups[1].lines.map((l) => l.name), ['cheese', 'yogurt']);
});

test('listTotal: what is still to get, priced, and how many have no price', () => {
  const t = listTotal([
    { cost: 1.96, checked: false }, { cost: 2.24, checked: true }, { cost: null, checked: false },
    { cost: null, checked: false, extra: true }, { cost: 0.1, checked: false },
  ]);
  assert.deepEqual(t, { total: 2.06, unpriced: 1, left: 4, all: 5 });
});

test('stepTimes: half a batch at a time, between ½ and 20', () => {
  assert.equal(stepTimes(1, 0.5), 1.5);
  assert.equal(stepTimes(0.5, -0.5), 0.5);
  assert.equal(stepTimes(20, 0.5), 20);
  assert.equal(stepTimes(1.25, 0.5), 2);
});

import { byStore, foodOf } from '../docs/js/shopping.js';

test('buildList: a food the household usually has goes with the staples, until they say they\'re out', () => {
  const salsa = m.ingredientKey('chunky salsa');
  const have = buildList([{ recipe: DIP, times: 1 }], [], m, { have: new Set([salsa]) });
  assert.ok(!have.lines.some((l) => l.key === salsa));
  assert.ok(have.pantry.some((p) => p.key === salsa));
  const out = buildList([{ recipe: DIP, times: 1 }], [], m, { have: new Set([salsa]), out: new Set([salsa]) });
  assert.ok(out.lines.some((l) => l.key === salsa));
});

test('byStore: no-store lines first, then each store in order, empty ones too, each by aisle', () => {
  const list = buildList([{ recipe: CHILI, times: 1 }], [], m);
  const extra = { id: 'extra:paper towels', key: 'extra:paper towels', name: 'paper towels', aisle: OTHER, checked: false, extra: true };
  const lines = [...list.lines, extra];
  const chicken = list.lines.find((l) => /chicken/.test(l.key));
  const storeOf = new Map([[chicken.key, 'Costco'], ['extra:paper towels', 'Costco'], [m.ingredientKey('onion'), 'Gone']]);
  const out = byStore(lines, ['Walmart', 'Costco'], storeOf);
  assert.deepEqual(out.map((s) => s.store), [null, 'Walmart', 'Costco']);
  assert.deepEqual(out[2].lines.map((l) => l.name).sort(), [chicken.name, 'paper towels'].sort());
  assert.deepEqual(out[2].groups.map((g) => g.name), ['Meat & seafood', OTHER]);
  assert.equal(out[1].lines.length, 0);
  // A store that was removed puts its foods back with no store.
  assert.ok(out[0].lines.some((l) => l.key === m.ingredientKey('onion')));
  assert.equal(out[0].lines.length, lines.length - 2);
  // With everything at a store, there's no no-store section.
  const all = new Map(lines.map((l) => [foodOf(l), 'Walmart']));
  assert.deepEqual(byStore(lines, ['Walmart'], all).map((s) => s.store), ['Walmart']);
});

import { sameStore } from '../docs/js/shopping.js';

test('sameStore: first word, any case; nothing matches a blank', () => {
  assert.equal(sameStore('WinCo Foods', 'winco'), true);
  assert.equal(sameStore('Costco Wholesale', 'Costco'), true);
  assert.equal(sameStore('Walmart', 'Costco'), false);
  assert.equal(sameStore(null, 'Costco'), false);
  assert.equal(sameStore('', ''), false);
});

test('buildList: a line at a store takes that store\'s price, else any, naming where it is from', () => {
  const jack = buildList([{ recipe: DIP, times: 1 }], [], m).lines.find((l) => /jack/.test(l.key)).key;
  const prices = [
    { id: 1, name: 'Great Value Shredded Monterey Jack Cheese', size: '8 oz', price: 2.24, store: 'Walmart', seen_on: '2026-12-10', ingredient_key: null },
    { id: 2, name: 'Kirkland Shredded Monterey Jack Cheese', size: '8 oz', price: 1.50, store: 'Costco Wholesale', seen_on: '2026-11-01', ingredient_key: null },
  ];
  const at = (store) => byKey(buildList([{ recipe: DIP, times: 1 }], prices, m, { storeOf: new Map([[jack, store]]) }), jack)[0];
  assert.equal(at('Costco').cost, 1.5);
  assert.equal(at('Costco').otherStore, '');
  assert.equal(at('Walmart').cost, 2.24);
  // No Smith's price: the best match from any store, said so.
  assert.equal(at("Smith's").otherStore, 'Costco Wholesale');
  // No store: whichever matches best, as before, with nothing to say.
  const loose = byKey(buildList([{ recipe: DIP, times: 1 }], prices, m), jack)[0];
  assert.equal(loose.otherStore, '');
});

test('buildList: with prices at two or more stores, each store\'s cost for the line, cheapest first and marked', () => {
  const jack = buildList([{ recipe: DIP, times: 1 }], [], m).lines.find((l) => /jack/.test(l.key)).key;
  const cheese = (id, name, price, store, extra = {}) => ({ id, name, size: '8 oz', price, store, seen_on: '2026-12-10', ingredient_key: null, ...extra });
  const prices = [
    cheese(1, 'Great Value Shredded Monterey Jack Cheese', 2.24, 'Walmart'),
    cheese(2, "Kroger Shredded Monterey Jack Cheese", 1.99, "Smith's", { ingredient_key: jack }),
    cheese(3, 'Shredded Monterey Jack Cheese', 1.0, 'Estimate'),
    cheese(4, 'Salsa', 3, 'WinCo Foods'),
  ];
  const line = (ps, state) => byKey(buildList([{ recipe: DIP, times: 1 }], ps, m, state), jack)[0];
  // A cup of shredded cheese is one 8 oz bag at each; the guess and the store with no cheese are left out.
  assert.deepEqual(line(prices).stores, [
    { store: "Smith's", cost: 1.99, cheapest: true },
    { store: 'Walmart', cost: 2.24, cheapest: false },
  ]);
  // It is the line's cost, so a triple batch (12 oz, two bags) doubles each.
  assert.deepEqual(byKey(buildList([{ recipe: DIP, times: 3 }], prices, m), jack)[0].stores.map((s) => s.cost), [3.98, 4.48]);
  // The same price at both: neither is cheapest.
  assert.deepEqual(line([prices[0], { ...prices[1], price: 2.24 }]).stores.map((s) => s.cheapest), [false, false]);
  // One store with a price: nothing to compare.
  assert.deepEqual(line([prices[0], prices[2], prices[3]]).stores, []);
  // "WinCo Foods" and "WinCo" are one store.
  assert.deepEqual(line([cheese(5, 'Shredded Monterey Jack Cheese', 2, 'WinCo Foods'), cheese(6, 'Monterey Jack Cheese Shredded', 1.8, 'WinCo')]).stores, []);
});
