import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtMoney, fmtChange, reviewRows, approvalWrites, filterPrices } from '../docs/js/prices.js';

const PRICES = [
  { id: 1, name: 'Great Value Black Beans', size: '15 oz can', price: 0.78 },
  { id: 2, name: 'Marketside Fresh Spinach', size: '10 oz bag', price: 1.97 },
];
const ITEMS = [
  { name: 'Great Value Black Beans', size: '15 oz can', qty: 3, price: 0.78, match_id: 1 },
  { name: 'Marketside Fresh Spinach', size: '10 oz bag', qty: 1, price: 2.12, match_id: 2 },
  { name: 'Great Value Diced Sweet Potatoes', size: '10 oz (frozen)', qty: 2, price: 1.82, match_id: null },
];

test('fmtMoney and fmtChange', () => {
  assert.equal(fmtMoney(2.5), '$2.50');
  assert.equal(fmtMoney('0.78'), '$0.78');
  assert.equal(fmtMoney(null), '');
  assert.equal(fmtChange(1.97, 2.12), '+$0.15');
  assert.equal(fmtChange(2.12, 1.97), '−$0.15');
  assert.equal(fmtChange(1, 1), '+$0.00');
});

test('reviewRows: each item is new, a price change, or the same as the list', () => {
  const rows = reviewRows(ITEMS, PRICES);
  assert.deepEqual(rows.map((r) => [r.key, r.kind, r.old]), [[0, 'same', 0.78], [1, 'change', 1.97], [2, 'new', null]]);
  assert.equal(rows[1].match.id, 2);
});

test('reviewRows: a match to a price that no longer exists counts as new', () => {
  const rows = reviewRows([{ name: 'Gone', price: 1, match_id: 99 }], PRICES);
  assert.equal(rows[0].kind, 'new');
});

test('approvalWrites: approved changes and new items, plus every unchanged item refreshed to the receipt date', () => {
  const rows = reviewRows(ITEMS, PRICES);
  assert.deepEqual(approvalWrites(rows, [1, 2], '2026-03-30', 'Walmart'), {
    updates: [
      { id: 1, price: 0.78, store: 'Walmart', seen_on: '2026-03-30' },
      { id: 2, price: 2.12, store: 'Walmart', seen_on: '2026-03-30' },
    ],
    inserts: [{ name: 'Great Value Diced Sweet Potatoes', size: '10 oz (frozen)', price: 1.82, store: 'Walmart', seen_on: '2026-03-30' }],
  });
});

test('approvalWrites: every write says the receipt\'s store, not Walmart', () => {
  const rows = reviewRows(ITEMS, PRICES);
  const { updates, inserts } = approvalWrites(rows, [1, 2], '2026-12-17', 'WinCo Foods');
  assert.deepEqual([...updates, ...inserts].map((w) => w.store), ['WinCo Foods', 'WinCo Foods', 'WinCo Foods']);
});

test('approvalWrites: unticked rows are left alone', () => {
  const rows = reviewRows(ITEMS, PRICES);
  assert.deepEqual(approvalWrites(rows, [], '2026-03-30', 'Walmart'), {
    updates: [{ id: 1, price: 0.78, store: 'Walmart', seen_on: '2026-03-30' }],
    inserts: [],
  });
});

test('filterPrices: every word must be in the name or size', () => {
  assert.deepEqual(filterPrices(PRICES, 'black 15 oz').map((p) => p.id), [1]);
  assert.deepEqual(filterPrices(PRICES, 'BAG').map((p) => p.id), [2]);
  assert.equal(filterPrices(PRICES, '').length, 2);
  assert.deepEqual(filterPrices(PRICES, 'chicken'), []);
});
