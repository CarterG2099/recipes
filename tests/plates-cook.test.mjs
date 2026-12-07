/**
 * Cooking for Plates: the record this page fills in (plates-cook.js), how it
 * reads and writes plates.cook_runs, and the recipe page's wiring — run against
 * a stand-in Supabase client that records every call.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as plates from '../docs/js/plates-cook.js';
import { fakeSupabase } from './helpers/fake-supabase.mjs';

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

/** A stand-in for the phone's storage. */
function memory() {
  const m = new Map();
  return { get: (k) => (m.has(k) ? JSON.parse(m.get(k)) : null), set: (k, v) => m.set(k, JSON.stringify(v)), m };
}

test('membership is asked of Plates, and anything but true is no', async () => {
  const yes = fakeSupabase({ 'plates.rpc.is_member': { data: true, error: null } });
  assert.equal(await plates.isMember(yes, memory()), true);
  assert.deepEqual(yes.calls, [{ schema: 'plates', rpc: 'is_member' }]);
  assert.equal(await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: false, error: null } }), memory()), false);
  assert.equal(await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: 'yes', error: null } }), memory()), false);
  assert.equal(await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: true, error: { message: 'x' } } }), memory()), false,
    'an error with no earlier answer is no');
  const signedOut = fakeSupabase({ signedOut: true, 'plates.rpc.is_member': { data: true, error: null } });
  assert.equal(await plates.isMember(signedOut, memory()), false, 'signed out is no, without asking');
  assert.deepEqual(signedOut.calls, []);
});

test('with no signal, the last answer for this email stands', async () => {
  const store = memory();
  await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: true, error: null } }), store);
  assert.deepEqual([...store.m.keys()], ['plates:member:me@example.com']);
  const offline = fakeSupabase({ 'plates.rpc.is_member': { data: null, error: { message: 'Failed to fetch' } } });
  assert.equal(await plates.isMember(offline, store), true);
  await plates.isMember(fakeSupabase({ 'plates.rpc.is_member': { data: false, error: null } }), store);
  assert.equal(await plates.isMember(offline, store), false, 'a later no is remembered too');
});

test('cooks kept on the phone: pending until sent, the latest per recipe from the last two days', () => {
  const store = memory();
  const now = Date.parse('2026-12-03T12:00:00Z');
  const a = { id: 'a', recipe_id: 38, lines: [] };
  const b = { id: 'b', recipe_id: 38, lines: [{ i: 1, done: true }] };
  const c = { id: 'c', recipe_id: 40, lines: [] };
  plates.keep(store, a, false, now - 3 * 86_400_000);
  plates.keep(store, b, true, now - 1000);
  plates.keep(store, c, false, now);
  assert.deepEqual(plates.pendingRuns(store), [b]);
  assert.deepEqual(plates.keptRun(store, '38', now), b);
  assert.equal(plates.keptRun(store, 39, now), null);
  plates.keep(store, b, false, now);
  assert.deepEqual(plates.pendingRuns(store), [], 'sent');
  plates.keep(store, a, false, now - 3 * 86_400_000);
  assert.deepEqual(plates.keptRun(store, 38, now + 2 * 86_400_000 - 1), b);
  assert.equal(plates.keptRun(store, 38, now + 2 * 86_400_000), null, 'two days on, none');
  const later = { id: 'e', recipe_id: 41, lines: [] };
  const earlier = { id: 'f', recipe_id: 41, lines: [] };
  plates.keep(store, earlier, false, now - 20);
  plates.keep(store, later, false, now - 10);
  assert.deepEqual(plates.keptRun(store, 41, now), later, 'the latest, whatever order they were kept in');
  plates.keep(store, { id: 'd', recipe_id: 38, lines: [] }, true, now);
  plates.forgetSent(store, 38);
  assert.deepEqual(Object.keys(store.get('plates:cooks')).sort(), ['c', 'd', 'e', 'f'], 'sent ones of that recipe go; waiting ones stay');
  assert.equal(plates.keptRun(memory(), 38, now), null);
  assert.deepEqual(plates.pendingRuns(memory()), []);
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
async function recipePage(answers, stored = {}) {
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
  const kept = new Map();
  globalThis.localStorage = {
    getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k),
  };
  for (const [k, v] of Object.entries(stored)) kept.set(k, JSON.stringify(v));
  const online = [];
  window.addEventListener = (name, fn) => { if (name === 'online') online.push(fn); };
  await import(`../docs/js/pages/recipe.js?${Math.random()}`);
  const page = window.recipePage();
  await page.init();
  return { page, sb, toasts, kept, online, saves: () => sb.calls.filter((c) => c.table === 'cook_runs' && c.steps[0]?.[0] === 'upsert').map((c) => c.steps[0][1]) };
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
  page.toggleIng(1);
  await page._platesSaving;
  assert.deepEqual(toasts, ["Could not save to Plates: offline. It's kept on this phone and will try again."], 'said once, not per tick');
});

const FAILED = new TypeError('Failed to fetch');
const upsertFails = (q) => (q.steps[0][0] === 'upsert' ? { error: FAILED } : { data: [], error: null });

test('the page: ticks with no signal wait on the phone and go to Plates when the signal is back', async () => {
  const { page, toasts, kept, online, sb } = await recipePage({ ...MEMBER, 'plates.cook_runs': upsertFails });
  await page.startPlates();
  page.toggleIng(1);
  page.toggleIng(3);
  await page._platesSaving;
  assert.deepEqual(toasts, ["No signal — your cook is saved on this phone and goes to Plates when you're back online."]);
  const waiting = Object.values(JSON.parse(kept.get('plates:cooks')));
  assert.equal(waiting.length, 1);
  assert.equal(waiting[0].pending, true);
  assert.deepEqual(waiting[0].run.lines.map((l) => l.i), [1, 3], 'the latest copy is what waits');

  current = fakeSupabase({ ...MEMBER, 'plates.cook_runs': { error: null } });
  assert.equal(online.length, 1);
  online[0]();
  await page._platesSaving;
  const sent = current.calls.filter((c) => c.steps[0]?.[0] === 'upsert').map((c) => c.steps[0][1]);
  assert.deepEqual(sent.map((r) => r.lines.map((l) => l.i)), [[1, 3]]);
  assert.equal(Object.values(JSON.parse(kept.get('plates:cooks')))[0].pending, false);
  void sb;
});

test('the page: after the signal comes back, losing it again says so again', async () => {
  let up = false;
  const { page, toasts } = await recipePage({ ...MEMBER, 'plates.cook_runs': (q) => (q.steps[0][0] === 'upsert' ? { error: up ? null : FAILED } : { data: [], error: null }) });
  await page.startPlates();
  up = true;
  page.toggleIng(1);
  await page._platesSaving;
  up = false;
  page.toggleIng(3);
  await page._platesSaving;
  assert.equal(toasts.length, 2);
});

test('the page: what is still waiting from last time is sent on opening, and is the cook shown', async () => {
  const waiting = { id: 'w', recipe_id: 38, times: 2, lines: [{ i: 1, done: true }], extras: [] };
  const older = { id: 'w', recipe_id: 38, times: 1, lines: [], extras: [] };
  const { page, saves } = await recipePage({ ...MEMBER, 'plates.cook_runs': (q) => (q.steps[0][0] === 'upsert' ? { error: null } : { data: [older], error: null }) },
    { 'plates:cooks': { w: { run: waiting, pending: true, at: Date.now() } } });
  assert.deepEqual(saves().map((r) => r.times), [2], 'sent on opening');
  void page;
});

test('the page: a cook that still can\'t be sent is newer than Plates\' copy, and is the one shown', async () => {
  const waiting = { id: 'w', recipe_id: 38, times: 2, lines: [{ i: 1, done: true }], extras: [] };
  const older = { id: 'w', recipe_id: 38, times: 1, lines: [], extras: [] };
  const { page } = await recipePage({ ...MEMBER, 'plates.cook_runs': (q) => (q.steps[0][0] === 'upsert' ? { error: FAILED } : { data: [older], error: null }) },
    { 'plates:cooks': { w: { run: waiting, pending: true, at: Date.now() } } });
  assert.equal(page.platesRun.times, 2);
  assert.equal(page.scale, 2);
  assert.deepEqual(page.checkedIng, { 1: true });
});

test('the page: with no signal at all, the cook kept on the phone is picked up', async () => {
  const run = { id: 'k', recipe_id: 38, times: 1.5, lines: [{ i: 3, done: true, status: 'skipped' }], extras: [] };
  const { page } = await recipePage({
    'plates.rpc.is_member': { data: null, error: FAILED },
    'public.recipes': { data: null, error: FAILED },
    'plates.cook_runs': { data: null, error: FAILED },
  }, {
    'recipes:all': [CHILI],
    'plates:member:me@example.com': true,
    'plates:cooks': { k: { run, pending: false, at: Date.now() } },
  });
  assert.equal(page.recipe.title, CHILI.title, 'the recipe from the phone');
  assert.equal(page.platesMember, true, 'membership from last time');
  assert.equal(page.platesRun.id, 'k');
  assert.equal(page.platesTag(3), 'skipped');
});

test('the page: once Plates has weighed the batch, the copies kept here are let go', async () => {
  const run = { id: 'k', recipe_id: 38, times: 1, lines: [], extras: [] };
  const { page, kept } = await recipePage(MEMBER, { 'plates:cooks': { k: { run, pending: false, at: Date.now() } } });
  assert.equal(page.platesRun, null);
  assert.deepEqual(JSON.parse(kept.get('plates:cooks')), {});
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

// ---- the product you used (as Plates' tests/cook.test.mjs has it) ----

// The Great Value tub's label: 100 kcal and 17 g protein in a 170 g serving.
const TUB = { id: 'f-tub', name: 'Greek Plain Nonfat Yogurt', brand: 'Great Value', serving_qty: 1, serving_unit: 'serving',
  serving_size: 170, serving_size_unit: 'g', calories: 100, protein_g: 17, carbs_g: 7, fat_g: 0, fiber_g: 0 };
const TUB_PRODUCT = { food_id: 'f-tub', name: 'Great Value Greek Plain Nonfat Yogurt', basis: 'g', per100: plates.per100OfFood(TUB).per100 };

test('one of your foods is its figures per 100 g, or per 100 ml, from whatever says how much a serving is', () => {
  const tub = plates.per100OfFood(TUB);
  assert.equal(tub.basis, 'g');
  assert.deepEqual([tub.per100.calories, tub.per100.protein_g, tub.per100.fat_g, tub.per100.sugars_g], [58.82, 10, 0, null]);
  assert.equal(Object.keys(tub.per100).length, 20, 'every figure Plates keeps');
  assert.equal(plates.per100OfFood({ serving_qty: 30, serving_unit: 'g', calories: 120 }).per100.calories, 400);
  assert.equal(plates.per100OfFood({ serving_qty: 2, serving_unit: 'serving', serving_size: 1, serving_size_unit: 'oz', calories: 56.7 }).per100.calories, 100);
  const milk = plates.per100OfFood({ serving_qty: 1, serving_unit: 'serving', serving_size: 240, serving_size_unit: 'ml', calories: 120 });
  assert.deepEqual([milk.basis, milk.per100.calories], ['ml', 50]);
  assert.equal(plates.per100OfFood({ serving_qty: 250, serving_unit: 'ml', calories: 100 }).basis, 'ml');
  assert.equal(plates.per100OfFood({ serving_qty: 1, serving_unit: 'slice', serving_size: 28, serving_size_unit: 'g', calories: 70 }).per100.calories, 250);
  assert.equal(plates.per100OfFood({ serving_qty: 1, serving_unit: 'serving', calories: 90 }), null, 'nothing says how much it is');
  assert.equal(plates.per100OfFood({ ...TUB, calories: null }), null);
  assert.equal(plates.productName(TUB), 'Great Value Greek Plain Nonfat Yogurt');
  assert.equal(plates.productName({ name: 'Great Value Butter', brand: 'Great Value' }), 'Great Value Butter', 'the brand once');
});

test('the household\'s last pick is taken for a line, unless this cook set its own', () => {
  const remembered = [
    { id: 'p1', ingredient_key: 'greek yogurt', food_id: 'f-old', name: 'Old tub', per100: { calories: 70 }, updated_at: '2026-12-01' },
    { id: 'p2', ingredient_key: 'greek yogurt', ...TUB_PRODUCT, updated_at: '2026-12-07' },
    { id: 'p3', ingredient_key: 'greek yogurt', food_id: 'f-gone', name: 'Gone', per100: {}, updated_at: '2026-12-09', deleted_at: '2026-12-09' },
  ];
  assert.deepEqual(plates.productOf({ lines: [] }, 0, 'greek yogurt', remembered), TUB_PRODUCT, 'the latest live one');
  assert.equal(plates.productOf({ lines: [] }, 0, 'greek yogurt', remembered.slice(0, 1)).basis, 'g', 'an older pick is by weight');
  assert.equal(plates.productOf({ lines: [{ i: 0, product: null }] }, 0, 'greek yogurt', remembered), null, 'generic this time');
  assert.deepEqual(plates.productOf({ lines: [{ i: 0, done: true }] }, 0, 'greek yogurt', remembered), TUB_PRODUCT, 'a tick isn\'t a choice');
  assert.equal(plates.productOf({ lines: [] }, 0, 'sour cream', remembered), null, 'none picked');
  assert.equal(plates.productOf({ lines: [] }, 0, null, remembered), null);

  assert.equal(plates.lineTag({ status: 'as written' }, TUB_PRODUCT), 'Great Value Greek Plain Nonfat Yogurt');
  assert.equal(plates.lineTag({ status: 'changed', qty: 7, unit: 'oz' }, TUB_PRODUCT), 'used 7 oz · Great Value Greek Plain Nonfat Yogurt');
  assert.equal(plates.lineTag({ status: 'skipped' }, TUB_PRODUCT), 'skipped');
  assert.equal(plates.lineTag({ status: 'as written' }), '');
});

test('the database: the household\'s products, and its foods by name or brand', async () => {
  const sb = fakeSupabase({ 'plates.ingredient_products': { data: [{ id: 'p2' }], error: null } });
  assert.deepEqual(await plates.loadProducts(sb), [{ id: 'p2' }]);
  assert.deepEqual(sb.calls[0].steps.map((s) => s[0]), ['select', 'is']);
  assert.deepEqual(sb.calls[0].steps[1], ['is', 'deleted_at', null]);

  const foods = fakeSupabase({ 'plates.foods': { data: [TUB], error: null } });
  assert.deepEqual(await plates.searchFoods(foods, ' greek, (plain) '), [TUB]);
  const steps = Object.fromEntries(foods.calls[0].steps.map(([name, ...args]) => [name, args]));
  assert.deepEqual(steps.or, ['name.ilike."%greek plain%",brand.ilike."%greek plain%"']);
  assert.deepEqual(steps.is, ['deleted_at', null]);
  assert.match(steps.select[0], /serving_size_unit/);
  assert.deepEqual(await plates.searchFoods(foods, '  '), [], 'nothing asked for, nothing searched');
  assert.equal(foods.calls.length, 1);
  await assert.rejects(plates.searchFoods(fakeSupabase({ 'plates.foods': { data: null, error: new Error('down') } }), 'x'), /down/);
});

test('the database: a pick updates the household\'s row for that ingredient, or makes one; generic soft-deletes it', async () => {
  const now = new Date('2026-12-07T12:00:00Z');
  const fresh = fakeSupabase();
  const made = await plates.rememberProduct(fresh, 'greek yogurt', TUB, [], 'new-id', now);
  const [insert] = fresh.calls[0].steps;
  assert.equal(insert[0], 'insert');
  assert.deepEqual({ ...insert[1], per100: undefined }, {
    id: 'new-id', ingredient_key: 'greek yogurt', food_id: 'f-tub', name: 'Great Value Greek Plain Nonfat Yogurt',
    basis: 'g', per100: undefined, updated_at: '2026-12-07T12:00:00.000Z',
  });
  assert.equal(insert[1].per100.calories, 58.82);
  assert.equal(made.id, 'new-id');
  assert.ok(!('owner_email' in insert[1]), 'a new row takes the signed-in email from the column default');

  const theirs = [{ id: 'p1', owner_email: 'aana@example.com', ingredient_key: 'greek yogurt', name: 'Old tub', updated_at: '2026-12-01' }];
  const again = fakeSupabase();
  const kept = await plates.rememberProduct(again, 'greek yogurt', TUB, theirs, 'unused', now);
  assert.deepEqual(again.calls[0].steps.map((s) => s[0]), ['update', 'eq']);
  assert.deepEqual(again.calls[0].steps[1], ['eq', 'id', 'p1'], 'the existing row, its id and owner kept');
  assert.deepEqual([kept.id, kept.owner_email, kept.name], ['p1', 'aana@example.com', 'Great Value Greek Plain Nonfat Yogurt']);
  await assert.rejects(plates.rememberProduct(fakeSupabase(), 'x', { name: 'No size', calories: 9 }, [], 'id'), /serving/);

  const forget = fakeSupabase();
  assert.equal(await plates.forgetProduct(forget, 'greek yogurt', theirs, now), 'p1');
  assert.deepEqual(forget.calls[0].steps, [['update', { deleted_at: '2026-12-07T12:00:00.000Z', updated_at: '2026-12-07T12:00:00.000Z' }], ['eq', 'id', 'p1']]);
  assert.equal(await plates.forgetProduct(fakeSupabase(), 'sour cream', theirs, now), null, 'nothing to forget');

  const serving = fakeSupabase();
  const food = await plates.saveServing(serving, { id: 'f-1', name: 'Kefir', calories: 110 }, '240', 'ml', now);
  assert.deepEqual(serving.calls[0].steps, [['update', { serving_size: 240, serving_size_unit: 'ml', updated_at: '2026-12-07T12:00:00.000Z' }], ['eq', 'id', 'f-1']]);
  assert.equal(plates.per100OfFood({ ...food, serving_qty: 1, serving_unit: 'serving' }).per100.calories, 45.83);
});
