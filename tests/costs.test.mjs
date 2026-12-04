import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineCost, costSummary, hasCostLines, withPick } from '../docs/js/costs.js';

test('lineCost: a price, an estimate, the batch size, and lines with none', () => {
  assert.deepEqual(lineCost({ price_id: 1, cost: 1.2, estimate: false }), { kind: 'priced', text: '$1.20', estimate: false });
  assert.deepEqual(lineCost({ price_id: 1, cost: 0.24, estimate: true }), { kind: 'priced', text: '~$0.24', estimate: true });
  assert.equal(lineCost({ price_id: 1, cost: 1.2 }, 2).text, '$2.40');
  assert.equal(lineCost({ price_id: 1, cost: 1.2 }, 0.5).text, '$0.60');
  assert.deepEqual(lineCost({ price_id: null, cost: null }), { kind: 'unknown', text: '—' });
  assert.deepEqual(lineCost({ price_id: 3, cost: null }), { kind: 'unknown', text: '—' });
  assert.deepEqual(lineCost({ none: true }), { kind: 'none', text: '—' });
  assert.deepEqual(lineCost({ staple: true }), { kind: 'skip', text: '' });
  assert.deepEqual(lineCost(null), { kind: 'skip', text: '' });
});

const RECIPE = {
  servings_count: 6, cost_total: 12.3,
  ingredient_costs: [{ price_id: 1, cost: 12, estimate: false }, { price_id: 2, cost: 0.3, estimate: true }, { staple: true }, { price_id: null, cost: null }, null],
};

test('costSummary: total, per serving, and how many lines are not priced, at the batch size', () => {
  assert.deepEqual(costSummary(RECIPE), { total: '~$12.30', perServing: '~$2.05', unpriced: 1 });
  assert.deepEqual(costSummary(RECIPE, 2), { total: '~$24.60', perServing: '~$2.05', unpriced: 1 });
  const exact = { ...RECIPE, ingredient_costs: [{ price_id: 1, cost: 12.3, estimate: false }] };
  assert.deepEqual(costSummary(exact), { total: '$12.30', perServing: '$2.05', unpriced: 0 });
  assert.equal(costSummary({ ...exact, servings_count: null }).perServing, '');
});

test('costSummary: nothing when nothing is priced', () => {
  assert.equal(costSummary({ cost_total: null, ingredient_costs: [{ price_id: null, cost: null }] }), null);
  assert.equal(costSummary({}), null);
});

test('hasCostLines: only when some line is not a staple', () => {
  assert.equal(hasCostLines(RECIPE), true);
  assert.equal(hasCostLines({ ingredient_costs: [{ staple: true }, null] }), false);
  assert.equal(hasCostLines({}), false);
});

test('withPick: a price, no price, or back to automatic, keyed by the lowercased name', () => {
  assert.deepEqual(withPick({}, 'Chicken Breast ', 7), { 'chicken breast': 7 });
  assert.deepEqual(withPick({ lime: 3 }, 'lime', null), { lime: null });
  assert.deepEqual(withPick({ lime: 3, onion: 2 }, 'Lime', 'auto'), { onion: 2 });
});
