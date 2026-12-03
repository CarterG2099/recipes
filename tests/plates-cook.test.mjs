/**
 * Cooking for Plates: the record this page fills in (plates-cook.js), how it
 * reads and writes plates.cook_runs, and the recipe page's wiring — run against
 * a stand-in Supabase client that records every call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as plates from '../docs/js/plates-cook.js';

// The white chicken chili as stored: a heading line has a null item.
const LINES = [
  'For the chili:',
  '3 lb boneless skinless chicken breast',
  '2 cans (15 oz) great northern beans, drained and rinsed',
  '3 poblano peppers, diced',
  'Salt to taste',
];
const ITEMS = [
  null,
  { qty: 3, unit: 'lb', size: null, name: 'chicken breast', staple: false },
  { qty: 2, unit: 'can', size: { qty: 15, unit: 'oz' }, name: 'great northern bean', staple: false },
  { qty: 3, unit: null, size: null, name: 'poblano pepper', staple: false },
  { qty: null, unit: null, size: null, name: 'salt', staple: true },
];
const CHILI = { id: 38, title: 'High-Protein White Chicken Chili', ingredients: LINES, ingredient_items: ITEMS, instructions: [] };

// ---- the record --------------------------------------------------------------

test('a line is its place in the ingredient list, headings included; headings are not counted', () => {
  assert.equal(plates.trackable(ITEMS, 0), false, 'the heading');
  assert.equal(plates.trackable(ITEMS, 1), true);
  assert.equal(plates.trackable(ITEMS, 9), false, 'past the end');
  assert.equal(plates.trackable([{ name: '  ' }], 0), false, 'a line nobody could read');
  assert.equal(plates.trackable(null, 0), false, 'a recipe never read into items');
});

test('the amount asked for is scaled, and a sized container counts by its size, as Plates counts it', () => {
  assert.deepEqual(plates.plannedOf(ITEMS, 1, 1.5), { name: 'chicken breast', qty: 4.5, unit: 'lb' });
  assert.deepEqual(plates.plannedOf(ITEMS, 2, 1.5), { name: 'great northern bean', qty: 45, unit: 'oz' });
  assert.deepEqual(plates.plannedOf(ITEMS, 3, 1), { name: 'poblano pepper', qty: 3, unit: null });
  assert.deepEqual(plates.plannedOf(ITEMS, 4, 2), { name: 'salt', qty: null, unit: null });
  assert.equal(plates.plannedOf(ITEMS, 0, 1), null);
  assert.equal(plates.plannedOf(ITEMS, 1, 1 / 3).qty, 1, 'two decimals');
});

test('a line merges in, keeping what Plates added to it, and the lines stay in order', () => {
  let run = plates.newRun('38', '1.5', 'r1');
  assert.deepEqual(run, { id: 'r1', recipe_id: 38, times: 1.5, lines: [], extras: [] });
  assert.equal(plates.newRun(38, 'x', 'r2').times, 1, 'a bad times is once');
  run = plates.withLine(run, 3, { done: true });
  run = plates.withLine(run, 1, { done: true, match: 'kept' });
  run = plates.withLine(run, 1, { status: 'skipped' });
  assert.deepEqual(run.lines, [
    { i: 1, done: true, match: 'kept', status: 'skipped' },
    { i: 3, done: true },
  ]);
  assert.deepEqual(plates.lineOf(run, 3), { i: 3, done: true });
  assert.deepEqual(plates.lineOf(run, 2), { i: 2, done: false, status: 'as written' });
  assert.deepEqual(plates.lineOf(null, 2), { i: 2, done: false, status: 'as written' });
});

test('saving a line: an amount must be a number; any choice ticks it off', () => {
  assert.deepEqual(plates.lineChange('changed', '7', 'oz'), { status: 'changed', qty: 7, unit: 'oz', done: true });
  assert.deepEqual(plates.lineChange('changed', 0, 'oz'), { status: 'changed', qty: 0, unit: 'oz', done: true });
  assert.equal(plates.lineChange('changed', '', 'oz'), null, 'empty is not zero');
  assert.equal(plates.lineChange('changed', '  ', 'oz'), null);
  assert.equal(plates.lineChange('changed', 'lots', 'oz'), null);
  assert.equal(plates.lineChange('changed', '-2', 'oz'), null);
  assert.deepEqual(plates.lineChange('skipped', '7', 'oz'), { status: 'skipped', qty: null, unit: null, done: true });
  assert.deepEqual(plates.lineChange('as written'), { status: 'as written', qty: null, unit: null, done: true });
});

test('a line says what changed', () => {
  assert.equal(plates.lineTag({ status: 'skipped' }), 'skipped');
  assert.equal(plates.lineTag({ status: 'changed', qty: 7, unit: 'oz' }), 'used 7 oz');
  assert.equal(plates.lineTag({ status: 'changed', qty: 2, unit: null }), 'used 2');
  assert.equal(plates.lineTag({ status: 'as written' }), '');
  assert.equal(plates.lineTag(undefined), '');
});

test('units offered: the line\'s own first when it is not a common one', () => {
  assert.deepEqual(plates.unitsFor('can'), ['can', ...plates.UNITS]);
  assert.equal(plates.unitsFor('oz'), plates.UNITS);
  assert.equal(plates.unitsFor(null), plates.UNITS);
});

test('an added ingredient needs a name and an amount above zero, and can be taken out', () => {
  const run = plates.newRun(38, 1, 'r');
  assert.equal(plates.withExtra(run, { name: ' ', qty: 2, unit: 'g' }, 'x'), null);
  assert.equal(plates.withExtra(run, { name: 'cumin', qty: '', unit: 'g' }, 'x'), null);
  assert.equal(plates.withExtra(run, { name: 'cumin', qty: 0, unit: 'g' }, 'x'), null);
  const added = plates.withExtra(run, { name: ' cumin ', qty: '2', unit: 'tsp' }, 'x');
  assert.deepEqual(added.extras, [{ id: 'x', name: 'cumin', qty: 2, unit: 'tsp' }]);
  assert.deepEqual(plates.withoutExtra(added, 'x').extras, []);
});

test('ticked lines are read back for the page', () => {
  assert.deepEqual(plates.checkedOf({ lines: [{ i: 1, done: true }, { i: 3, done: false }, { i: 4, done: true }] }), { 1: true, 4: true });
  assert.deepEqual(plates.checkedOf(null), {});
});

// ---- the database --------------------------------------------------------------

/** A stand-in Supabase client: records each call, answers from `answers`. */
function fakeSupabase(answers = {}) {
  const calls = [];
  const query = (schema, table) => {
    const q = { schema, table, steps: [] };
    calls.push(q);
    const chain = new Proxy({}, {
      get(_, name) {
        if (name === 'then') {
          const res = answers[`${schema}.${table}`] ?? { data: [], error: null };
          return (ok, bad) => Promise.resolve(typeof res === 'function' ? res(q) : res).then(ok, bad);
        }
        return (...args) => { q.steps.push([name, ...args]); return name === 'maybeSingle' ? chain : chain; };
      },
    });
    return chain;
  };
  const client = {
    calls,
    from: (t) => query('public', t),
    schema: (s) => ({
      from: (t) => query(s, t),
      rpc: async (fn) => { calls.push({ schema: s, rpc: fn }); return answers[`${s}.rpc.${fn}`] ?? { data: null, error: null }; },
    }),
  };
  return client;
}

test('membership is asked of Plates, and anything but true is no', async () => {
  const yes = fakeSupabase({ 'plates.rpc.is_member': { data: true, error: null } });
  assert.equal(await plates.isMember(yes), true);
  assert.deepEqual(yes.calls, [{ schema: 'plates', rpc: 'is_member' }]);
  assert.equal(await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: false, error: null } })), false);
  assert.equal(await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: true, error: { message: 'x' } } })), false);
});

test('the open cook is the latest unfinished one of this recipe from the last two days', async () => {
  const row = { id: 'r1', recipe_id: 38, times: 1.5, lines: [], extras: [] };
  const sb = fakeSupabase({ 'plates.cook_runs': { data: [row], error: null } });
  const now = Date.parse('2026-12-03T12:00:00Z');
  assert.equal(await plates.openRun(sb, '38', now), row);
  const { steps } = sb.calls[0];
  assert.equal(sb.calls[0].schema, 'plates');
  assert.deepEqual(steps.slice(1), [
    ['eq', 'recipe_id', 38],
    ['is', 'food_id', null],
    ['is', 'deleted_at', null],
    ['gt', 'updated_at', '2026-12-01T12:00:00.000Z'],
    ['order', 'updated_at', { ascending: false }],
    ['limit', 1],
  ]);
  assert.equal(await plates.openRun(fakeSupabase(), 38, now), null, 'none');
  await assert.rejects(plates.openRun(fakeSupabase({ 'plates.cook_runs': { data: null, error: new Error('denied') } }), 38), /denied/);
});

test('saving sends the row with a fresh updated_at, and never the owner or the batch it became', async () => {
  const sb = fakeSupabase({ 'plates.cook_runs': { error: null } });
  const now = new Date('2026-12-03T12:00:00Z');
  const run = { id: 'r1', recipe_id: '38', times: '1.5', lines: [{ i: 1, done: true }], extras: [],
    owner_email: 'someone@example.com', food_id: 'f1', started_at: 'x' };
  const row = await plates.saveRun(sb, run, now);
  assert.deepEqual(row, { id: 'r1', recipe_id: 38, times: 1.5, lines: [{ i: 1, done: true }], extras: [], updated_at: '2026-12-03T12:00:00.000Z' });
  assert.deepEqual(sb.calls[0].steps, [['upsert', row, { onConflict: 'id' }]]);
  assert.equal(sb.calls[0].schema, 'plates');
  assert.deepEqual((await plates.saveRun(sb, { id: 'r2', recipe_id: 1 }, now)).lines, [], 'missing lists save empty');
  await assert.rejects(plates.saveRun(fakeSupabase({ 'plates.cook_runs': { error: new Error('nope') } }), run), /nope/);
});

// ---- the recipe page -----------------------------------------------------------

let current;
async function recipePage(answers) {
  const sb = fakeSupabase({ 'public.recipes': { data: CHILI, error: null }, ...answers });
  const toasts = [];
  // supabase.js makes its client once, on the first import, so it is handed a
  // stand-in that answers with whichever test's client is current.
  current = sb;
  globalThis.window = {
    supabase: { createClient: () => new Proxy({}, { get: (_, k) => current[k] }) },
    location: { search: '?id=38' },
    Alpine: { store: () => ({ showToast: (m) => toasts.push(m) }) },
  };
  globalThis.Alpine = globalThis.window.Alpine;
  globalThis.document ??= { addEventListener() {}, visibilityState: 'visible' };
  globalThis.localStorage ??= { getItem: () => null, setItem() {} };
  await import(`../docs/js/pages/recipe.js?${Math.random()}`);
  const page = window.recipePage();
  await page.init();
  return { page, sb, toasts, saves: () => sb.calls.filter((c) => c.table === 'cook_runs' && c.steps[0]?.[0] === 'upsert').map((c) => c.steps[0][1]) };
}

const MEMBER = { 'plates.rpc.is_member': { data: true, error: null } };

test('the page: not a member, nothing about Plates, and ticking saves nothing', async () => {
  const { page, sb, saves } = await recipePage({ 'plates.rpc.is_member': { data: false, error: null } });
  assert.equal(page.platesMember, false);
  assert.ok(!sb.calls.some((c) => c.table === 'cook_runs'), 'never looks for a cook');
  page.toggleIng(1);
  assert.equal(page.checkedIng[1], true);
  await page._platesSaving;
  assert.deepEqual(saves(), []);
});

test('the page: a member starts a cook, and ticks, the batch size, amounts and additions save as they happen', async () => {
  const { page, saves } = await recipePage(MEMBER);
  assert.equal(page.platesMember, true);
  assert.equal(page.platesRun, null, 'nothing is saved until the cook is started');

  page.toggleIng(1);
  page.toggleIng(0);
  await page.startPlates();
  let saved = saves().at(-1);
  assert.equal(saved.recipe_id, 38);
  assert.equal(saved.times, 1);
  assert.deepEqual(saved.lines, [{ i: 1, done: true, status: 'as written' }], 'a line ticked first counts; the heading never does');

  page.toggleIng(4);
  await page._platesSaving;
  assert.deepEqual(saves().at(-1).lines.find((l) => l.i === 4), { i: 4, done: true }, 'a tick after starting saves');
  page.toggleIng(4);
  await page._platesSaving;
  assert.deepEqual(saves().at(-1).lines.find((l) => l.i === 4), { i: 4, done: false }, 'and so does untick');

  page.incScale();
  await page._platesSaving;
  assert.equal(saves().at(-1).times, 1.5, 'Batch × is how many times it was made');

  page.toggleIng(0);
  await page._platesSaving;
  assert.ok(!saves().at(-1).lines.some((l) => l.i === 0), 'ticking a heading saves nothing for it');

  page.editPlatesLine(2);
  assert.deepEqual([page.platesEdit.qty, page.platesEdit.unit], [45, 'oz'], 'starts from the amount asked for');
  assert.deepEqual(page.platesEdit.units, plates.UNITS);
  page.platesEdit.qty = '';
  await page.savePlatesLine('changed');
  assert.ok(page.platesEdit, 'an empty amount is not saved');
  page.platesEdit.qty = '30';
  await page.savePlatesLine('changed');
  assert.equal(page.platesEdit, null);
  assert.equal(page.checkedIng[2], true, 'saving an amount ticks the line');
  assert.deepEqual(saves().at(-1).lines.find((l) => l.i === 2), { i: 2, status: 'changed', qty: 30, unit: 'oz', done: true });
  assert.equal(page.platesTag(2), 'used 30 oz');

  page.editPlatesLine(2);
  assert.deepEqual([page.platesEdit.qty, page.platesEdit.unit], [30, 'oz'], 'reopens on what was used');
  page.editPlatesLine(3);
  assert.deepEqual(page.platesEdit.units, plates.UNITS);
  await page.savePlatesLine('skipped');
  assert.equal(page.platesTag(3), 'skipped');

  page.newPlatesExtra();
  page.platesExtra.name = 'cumin';
  await page.savePlatesExtra();
  assert.ok(page.platesExtra, 'needs an amount');
  page.platesExtra.qty = '2';
  page.platesExtra.unit = 'tsp';
  await page.savePlatesExtra();
  assert.equal(page.platesExtra, null);
  const extra = saves().at(-1).extras[0];
  assert.deepEqual([extra.name, extra.qty, extra.unit], ['cumin', 2, 'tsp']);
  await page.removePlatesExtra(extra.id);
  assert.deepEqual(saves().at(-1).extras, []);

  const id = saves()[0].id;
  assert.ok(saves().every((s) => s.id === id), 'one cook, one row');

  page.stopPlates();
  const count = saves().length;
  page.toggleIng(4);
  await page._platesSaving;
  assert.equal(saves().length, count, 'after stopping, ticks stay on the page');
});

test('the page: an open cook is picked up, with its ticks and batch size', async () => {
  const run = { id: 'r9', recipe_id: 38, times: 1.5, lines: [{ i: 1, done: true }, { i: 3, done: true, status: 'skipped' }], extras: [] };
  const { page } = await recipePage({ ...MEMBER, 'plates.cook_runs': { data: [run], error: null } });
  assert.equal(page.platesRun, run);
  assert.equal(page.scale, 1.5);
  assert.deepEqual(page.checkedIng, { 1: true, 3: true });
  assert.equal(page.platesTag(3), 'skipped');
});

test('the page: quick ticks save one after another, so the last one lands last', async () => {
  const log = [];
  const slow = (q) => {
    if (q.steps[0][0] !== 'upsert') return { data: [], error: null };
    const n = q.steps[0][1].lines.length;
    log.push(`start ${n}`);
    return new Promise((done) => setTimeout(() => { log.push(`end ${n}`); done({ error: null }); }, n === 0 ? 20 : 1));
  };
  const { page } = await recipePage({ ...MEMBER, 'plates.cook_runs': slow });
  page.startPlates();
  page.toggleIng(1);
  await page._platesSaving;
  assert.deepEqual(log, ['start 0', 'end 0', 'start 1', 'end 1']);
});

test('the page: a save that fails says so', async () => {
  const { page, toasts } = await recipePage({ ...MEMBER, 'plates.cook_runs': (q) => (q.steps[0][0] === 'upsert' ? { error: new Error('offline') } : { data: [], error: null }) });
  await page.startPlates();
  assert.deepEqual(toasts, ['Could not save to Plates: offline']);
});

test('the page markup: shown only to members, an editor per line, and added ingredients', async () => {
  const html = await readFile(new URL('../docs/recipe.html', import.meta.url), 'utf8');
  assert.match(html, /x-show="platesMember && !platesRun" @click="startPlates\(\)"/);
  assert.match(html, /x-show="platesRun" @click="stopPlates\(\)"/);
  assert.match(html, /x-show="platesTrackable\(i\)" @click\.stop="editPlatesLine\(i\)"/);
  assert.match(html, /<template x-if="platesEdit\?\.i === i">\s*<div class="plates-edit" @click\.stop>/);
  assert.match(html, /@click="savePlatesLine\('changed'\)"[\s\S]*?@click="savePlatesLine\('skipped'\)"[\s\S]*?@click="savePlatesLine\('as written'\)"/);
  assert.match(html, /:selected="u === platesEdit\.unit"/, 'a select filled by x-for shows the chosen unit');
  assert.match(html, /@click="newPlatesExtra\(\)"[\s\S]*?/);
  assert.match(html, /@click="savePlatesExtra\(\)"/);
  assert.match(html, /@click="removePlatesExtra\(x\.id\)"/);
  const sw = await readFile(new URL('../docs/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /'\/js\/plates-cook\.js'/);
});
