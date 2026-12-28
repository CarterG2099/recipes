import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tipParts, tipsFromText, textFromTips, moves } from '../docs/js/notes.js';

test('tipParts: a short lead-in before the first colon is split off, the rest kept whole', () => {
  assert.deepEqual(tipParts('Whey: dries and toughens when baked. Best unbaked: in oatmeal.'),
    { lead: 'Whey', rest: 'dries and toughens when baked. Best unbaked: in oatmeal.' });
  assert.deepEqual(tipParts('  Casein / whey-casein blend:  bakes moist  '), { lead: 'Casein / whey-casein blend', rest: 'bakes moist' });
});

test('tipParts: no colon, a colon first or last, or a long lead-in is all rest', () => {
  assert.deepEqual(tipParts('Rest the dough 10 min.'), { lead: '', rest: 'Rest the dough 10 min.' });
  assert.deepEqual(tipParts(': odd'), { lead: '', rest: ': odd' });
  assert.deepEqual(tipParts('Ends in a colon:'), { lead: '', rest: 'Ends in a colon:' });
  const long = `${'x'.repeat(61)}: rest`;
  assert.deepEqual(tipParts(long), { lead: '', rest: long });
  assert.deepEqual(tipParts(null), { lead: '', rest: '' });
});

test('tipsFromText: one tip a line, list marks and blank lines dropped', () => {
  assert.deepEqual(tipsFromText('- Whey: dries\n\n  • Casein: moist  \n* Flavored: sweet\nPlain line\n-5 C is cold'),
    ['Whey: dries', 'Casein: moist', 'Flavored: sweet', 'Plain line', '-5 C is cold']);
  assert.deepEqual(tipsFromText(''), []);
  assert.deepEqual(tipsFromText(null), []);
});

test('textFromTips and tipsFromText give the same tips back', () => {
  const tips = ['Whey: dries', 'Casein: moist'];
  assert.deepEqual(tipsFromText(textFromTips(tips)), tips);
  assert.equal(textFromTips(null), '');
});

test('moves: swapping two notes renumbers only the ones whose place changes', () => {
  const notes = [{ id: 7, position: 0 }, { id: 3, position: 1 }, { id: 9, position: 2 }];
  assert.deepEqual(moves(notes, 1, -1), [{ id: 3, position: 0 }, { id: 7, position: 1 }]);
  assert.deepEqual(moves(notes, 1, 1), [{ id: 9, position: 1 }, { id: 3, position: 2 }]);
});

test('moves: nothing past either end', () => {
  const notes = [{ id: 1, position: 0 }, { id: 2, position: 1 }];
  assert.deepEqual(moves(notes, 0, -1), []);
  assert.deepEqual(moves(notes, 1, 1), []);
  assert.deepEqual(moves([], 0, 1), []);
});

test('moves: ties and gaps left by older rows are sorted out as the shown order', () => {
  const notes = [{ id: 1, position: 0 }, { id: 2, position: 0 }, { id: 3, position: 5 }];
  // Shown 1, 2, 3; moving 3 up shows 1, 3, 2, numbered 0, 1, 2.
  assert.deepEqual(moves(notes, 2, -1), [{ id: 3, position: 1 }, { id: 2, position: 2 }]);
});
