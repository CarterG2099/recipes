import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyReceipt } from '../supabase/functions/read-receipt/receipt.js';

const PRICES = [
  { id: 7, name: 'Great Value Black Beans', size: '15 oz can' },
  { id: 9, name: 'Marketside Fresh Spinach', size: '10 oz bag' },
];

test('tidyReceipt: numbers from text, cents rounding, qty defaults to 1', () => {
  const r = tidyReceipt({
    store: 'Walmart', purchased_on: '2026-03-30',
    items: [
      { name: ' Great Value Diced Sweet Potatoes ', size: '10 oz (Frozen)', qty: '2', price: '$1.82' },
      { name: 'Fresh Banana', size: '', qty: null, price: 0.195 },
    ],
  });
  assert.equal(r.purchased_on, '2026-03-30');
  assert.deepEqual(r.items, [
    { name: 'Great Value Diced Sweet Potatoes', size: '10 oz (Frozen)', qty: 2, price: 1.82, match_id: null },
    { name: 'Fresh Banana', size: null, qty: 1, price: 0.2, match_id: null },
  ]);
});

test('tidyReceipt: drops lines without a name or a usable price', () => {
  const r = tidyReceipt({ items: [{ name: '', price: 1 }, { name: 'Milk', price: 'free' }, { name: 'Eggs', price: -1 }, { name: 'Sugar', price: 2.97 }] });
  assert.deepEqual(r.items.map((i) => i.name), ['Sugar']);
});

test('tidyReceipt: keeps a real match, drops a made-up one, and matches exact name+size itself', () => {
  const r = tidyReceipt({
    items: [
      { name: 'Black beans (GV)', size: '15 oz', price: 0.82, match_id: 7 },
      { name: 'Mystery', price: 1, match_id: 999 },
      { name: 'marketside fresh spinach', size: '10 OZ BAG', price: 2.12, match_id: null },
    ],
  }, PRICES);
  assert.deepEqual(r.items.map((i) => i.match_id), [7, null, 9]);
});

test('tidyReceipt: the same product on two lines is kept once, the later price wins', () => {
  const r = tidyReceipt({ items: [{ name: 'Milk', size: 'half gallon', price: 1.56 }, { name: 'milk', size: 'Half Gallon', price: 1.62 }] });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].price, 1.62);
});

test('tidyReceipt: store defaults to Walmart, and a bad date is dropped', () => {
  const r = tidyReceipt({ store: '', purchased_on: 'Mar 30', items: [] });
  assert.equal(r.store, 'Walmart');
  assert.equal(r.purchased_on, null);
  assert.equal(tidyReceipt({ purchased_on: '2026-13-45' }).purchased_on, null);
  assert.deepEqual(tidyReceipt(null).items, []);
});
