/**
 * Working with no signal or a weak one: recipes kept on the phone (offline.js)
 * and how the browse, recipe and edit pages use them, and the service worker
 * opening a page from its cache when the network is slow.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { fakeSupabase } from './helpers/fake-supabase.mjs';

// ---- the browser the pages run in --------------------------------------------

const kept = new Map();
globalThis.localStorage = {
  getItem: (k) => (kept.has(k) ? kept.get(k) : null),
  setItem: (k, v) => kept.set(k, String(v)),
  removeItem: (k) => kept.delete(k),
};
let current = fakeSupabase();
const toasts = [];
const listeners = [];
globalThis.window = {
  supabase: { createClient: () => new Proxy({}, { get: (_, k) => current[k] }) },
  location: { search: '?id=38', href: '' },
  Alpine: { store: () => ({ showToast: (m) => toasts.push(m) }) },
  addEventListener: (name, fn, opts) => listeners.push({ name, fn, opts }),
};
globalThis.Alpine = window.Alpine;
globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });

const offline = await import('../docs/js/offline.js');
await import('../docs/js/pages/browse.js');
await import('../docs/js/pages/recipe.js');
await import('../docs/js/pages/edit.js');

const FAILED = new TypeError('Failed to fetch');
const CHILI = { id: 38, title: 'White Chicken Chili', ingredients: ['3 lb chicken breast'], instructions: [], tags: [], created_at: '2026-01-01' };
const OATS = { id: 40, title: 'Overnight Oats', ingredients: ['1 cup oats'], instructions: [], tags: [], created_at: '2026-01-02' };

function reset(stored = {}) {
  kept.clear();
  toasts.length = 0;
  listeners.length = 0;
  window.location.href = '';
  navigator.onLine = true;
  for (const [k, v] of Object.entries(stored)) kept.set(k, JSON.stringify(v));
}

// ---- offline.js ------------------------------------------------------------------

test('recipes are kept by id: all of them, one replaced or added, one forgotten', () => {
  reset();
  assert.equal(offline.savedRecipes(), null, 'none saved yet');
  assert.equal(offline.savedRecipe(38), null);
  offline.saveRecipes([CHILI]);
  assert.deepEqual(offline.savedRecipe('38'), CHILI, 'the id from the address is text');
  offline.saveRecipe({ ...CHILI, title: 'Chili 2' });
  offline.saveRecipe(OATS);
  assert.deepEqual(offline.savedRecipes().map((r) => r.title), ['Chili 2', 'Overnight Oats']);
  offline.forgetRecipe('38');
  assert.deepEqual(offline.savedRecipes().map((r) => r.id), [40]);
  offline.saveRecipes(null);
  assert.deepEqual(offline.savedRecipes(), []);
});

test('storage that is broken or unavailable is treated as empty', () => {
  reset();
  kept.set('recipes:all', '{not json');
  assert.equal(offline.savedRecipes(), null);
  kept.set('recipes:all', '{"a":1}');
  assert.equal(offline.savedRecipes(), null, 'not a list');
  const real = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  try {
    assert.equal(offline.savedRecipes(), null);
    offline.saveRecipes([CHILI]);
    offline.forgetDraft(38);
  } finally {
    globalThis.localStorage = real;
  }
});

test('drafts are kept per recipe, and for a new one', () => {
  reset();
  offline.saveDraft('38', { form: { title: 'a' } });
  offline.saveDraft(null, { form: { title: 'new' } });
  assert.deepEqual(offline.savedDraft('38'), { form: { title: 'a' } });
  assert.deepEqual(offline.savedDraft(null), { form: { title: 'new' } });
  offline.forgetDraft('38');
  assert.equal(offline.savedDraft('38'), null);
  assert.deepEqual(offline.savedDraft(null), { form: { title: 'new' } });
});

test('an offline error is told apart from the server saying no', () => {
  reset();
  assert.equal(offline.isOffline(new TypeError('Failed to fetch')), true, 'Chrome');
  assert.equal(offline.isOffline(new TypeError('Load failed')), true, 'Safari');
  assert.equal(offline.isOffline(new TypeError('NetworkError when attempting to fetch resource.')), true, 'Firefox');
  assert.equal(offline.isOffline({ message: 'new row violates row-level security policy' }), false);
  navigator.onLine = false;
  assert.equal(offline.isOffline({ message: 'anything' }), true, 'the phone says it is offline');
});

// ---- the browse page -------------------------------------------------------------

test('browse: the saved list shows, then the network\'s list replaces it and is saved', async () => {
  reset({ 'recipes:all': [CHILI] });
  let release;
  current = fakeSupabase({ 'public.recipes': () => new Promise((r) => { release = r; }) });
  const page = window.browsePage();
  const loading = page.init();
  await new Promise((r) => setImmediate(r));
  assert.equal(page.loading, false, 'no waiting on the network');
  assert.deepEqual(page.all.map((r) => r.title), ['White Chicken Chili']);
  release({ data: [CHILI, OATS], error: null });
  await loading;
  assert.deepEqual(page.all.map((r) => r.title), ['White Chicken Chili', 'Overnight Oats']);
  assert.deepEqual(offline.savedRecipes().map((r) => r.id), [38, 40]);
  assert.deepEqual(current.calls[0].steps[0], ['select', '*'], 'every column, so any recipe page opens offline');
});

test('browse: offline with recipes saved shows them and no error; with none saved, says so', async () => {
  reset({ 'recipes:all': [CHILI, OATS] });
  current = fakeSupabase({ 'public.recipes': { data: null, error: FAILED } });
  let page = window.browsePage();
  await page.init();
  assert.equal(page.error, null);
  assert.equal(page.all.length, 2);

  reset();
  page = window.browsePage();
  await page.init();
  assert.equal(page.error, "You're offline, and no recipes are saved on this phone yet.");
  assert.equal(page.loading, false);

  current = fakeSupabase({ 'public.recipes': { data: null, error: { message: 'boom' } } });
  page = window.browsePage();
  await page.init();
  assert.equal(page.error, "Couldn't load recipes. boom");
});

// ---- the recipe page -------------------------------------------------------------

test('recipe: the saved copy opens at once, and the network\'s copy replaces it and is saved', async () => {
  reset({ 'recipes:all': [CHILI] });
  let release;
  current = fakeSupabase({ signedOut: true, 'public.recipes': () => new Promise((r) => { release = r; }) });
  const page = window.recipePage();
  const loading = page.init();
  await new Promise((r) => setImmediate(r));
  assert.equal(page.loading, false);
  assert.equal(page.recipe.title, 'White Chicken Chili');
  release({ data: { ...CHILI, title: 'Chili, edited' }, error: null });
  await loading;
  assert.equal(page.recipe.title, 'Chili, edited');
  assert.equal(offline.savedRecipe(38).title, 'Chili, edited');
});

test('recipe: offline, the saved copy stays; a recipe never saved says so; a deleted one is let go', async () => {
  reset({ 'recipes:all': [CHILI] });
  current = fakeSupabase({ signedOut: true, 'public.recipes': { data: null, error: FAILED } });
  let page = window.recipePage();
  await page.init();
  assert.equal(page.recipe.title, 'White Chicken Chili');
  assert.equal(page.error, null);

  reset();
  page = window.recipePage();
  await page.init();
  assert.equal(page.error, "You're offline, and this recipe isn't saved on this phone yet.");

  current = fakeSupabase({ signedOut: true, 'public.recipes': { data: null, error: { message: 'boom' } } });
  page = window.recipePage();
  await page.init();
  assert.equal(page.error, "Couldn't load this recipe.");

  reset({ 'recipes:all': [CHILI, OATS] });
  current = fakeSupabase({ signedOut: true, 'public.recipes': { data: null, error: null } });
  page = window.recipePage();
  await page.init();
  assert.equal(page.recipe, null);
  assert.equal(page.error, 'Recipe not found.');
  assert.deepEqual(offline.savedRecipes().map((r) => r.id), [40]);
});

test('recipe: deleting it drops the saved copy', async () => {
  reset({ 'recipes:all': [CHILI, OATS] });
  current = fakeSupabase({ signedOut: true, 'public.recipes': { data: CHILI, error: null } });
  const page = window.recipePage();
  await page.init();
  await page.doDelete();
  assert.equal(window.location.href, '/');
  assert.deepEqual(offline.savedRecipes().map((r) => r.id), [40]);
});

// ---- the edit page ----------------------------------------------------------------

function editPage(form = {}) {
  const page = window.editPage();
  page.form = { ...page.form, title: 'White Chicken Chili', ingredients: ['3 lb chicken breast'], instructions: [''], ...form };
  return page;
}

test('edit: a save with no signal keeps the changes on the phone, and saves them when the signal is back', async () => {
  reset();
  current = fakeSupabase({ 'public.recipes': { error: FAILED } });
  const page = editPage({ notes: 'less salt' });
  await page.save();
  assert.equal(page.error, 'No signal. Your changes are saved on this phone and will save when you’re back online.');
  assert.equal(page.saving, false);
  assert.equal(window.location.href, '', 'stays on the page');
  assert.equal(offline.savedDraft('38').form.notes, 'less salt');

  await page.save();
  assert.equal(listeners.filter((l) => l.name === 'online').length, 1, 'one retry waiting, however many tries');

  current = fakeSupabase({ 'public.recipes': { error: null } });
  listeners.find((l) => l.name === 'online').fn();
  await new Promise((r) => setImmediate(r));
  const update = current.calls.find((c) => c.steps[0][0] === 'update');
  assert.equal(update.steps[0][1].notes, 'less salt');
  assert.equal(window.location.href, '/recipe.html?id=38');
  assert.equal(offline.savedDraft('38'), null, 'saved, so no longer kept');
});

test('edit: the server saying no is an error, not a draft', async () => {
  reset();
  current = fakeSupabase({ 'public.recipes': { error: { message: 'not allowed' } } });
  const page = editPage();
  await page.save();
  assert.equal(page.error, 'Save failed: not allowed');
  assert.equal(offline.savedDraft('38'), null);
});

const EDITOR = { 'public.rpc.is_editor': { data: true, error: null }, 'public.rpc.is_admin': { data: true, error: null }, 'public.rpc.my_household': { data: [], error: null } };

test('edit: opening a recipe for editing brings back its kept draft over the saved recipe', async () => {
  reset({ 'recipes:draft:38': { form: { notes: 'less salt' }, itemFixes: {} } });
  current = fakeSupabase({ ...EDITOR, 'public.recipes': { data: { ...CHILI, notes: 'old', created_by: 'me@example.com' }, error: null } });
  const page = window.editPage();
  page.$nextTick = () => {};
  await page.init();
  assert.equal(page.form.notes, 'less salt');
  assert.equal(page.form.title, 'White Chicken Chili', 'the rest from the recipe');
});

test('edit: a new recipe brings back its kept draft too', async () => {
  reset({ 'recipes:draft:new': { form: { title: 'Lentil soup' }, itemFixes: {} } });
  window.location.search = '';
  try {
    current = fakeSupabase(EDITOR);
    const page = window.editPage();
    page.$nextTick = () => {};
    await page.init();
    assert.equal(page.form.title, 'Lentil soup');
  } finally {
    window.location.search = '?id=38';
  }
});

test('edit: a kept draft comes back the next time the recipe is opened for editing', () => {
  reset({ 'recipes:draft:38': { form: { notes: 'less salt', title: 'Chili' }, itemFixes: { '3 lb chicken breast': { name: 'chicken' } } } });
  const page = editPage({ notes: '' });
  page._restoreDraft();
  assert.equal(page.form.notes, 'less salt');
  assert.equal(page.form.title, 'Chili');
  assert.deepEqual(page.itemFixes, { '3 lb chicken breast': { name: 'chicken' } });
  assert.deepEqual(toasts, ['Your unsaved changes are back. Save when you’re ready.']);

  reset();
  const fresh = editPage({ notes: 'mine' });
  fresh._restoreDraft();
  assert.equal(fresh.form.notes, 'mine', 'nothing kept, nothing changed');
  assert.deepEqual(toasts, []);
});

// ---- the service worker -----------------------------------------------------------

const swSource = await readFile(new URL('../docs/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://recipes.cartergividen.com';

function worker({ network, saved = {} }) {
  const on = {};
  const timers = [];
  const store = new Map(Object.entries(saved));
  const fetched = [];
  const key = (req, opts) => {
    const u = new URL(typeof req === 'string' ? (req.startsWith('http') ? req : ORIGIN + req) : req.url);
    if (u.origin !== ORIGIN) return u.href;
    return opts?.ignoreSearch ? u.pathname : u.pathname + u.search;
  };
  const caches = {
    match: async (req, opts) => store.get(key(req, opts)),
    open: async () => ({ put: async (req, res) => { store.set(key(req), res); } }),
  };
  vm.runInNewContext(swSource, {
    self: { location: { origin: ORIGIN }, addEventListener: (n, fn) => { on[n] = fn; }, clients: {} },
    URL, console, caches, Response: { error: () => 'error' },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); },
    fetch: (req) => {
      const path = key(req);
      fetched.push(path);
      const answer = network(path);
      if (answer === 'hang') return new Promise(() => {});
      if (answer === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(answer);
    },
  });
  const settle = () => new Promise((r) => setImmediate(r));
  const request = (path, extra) => {
    let response;
    on.fetch({ request: { method: 'GET', url: path.startsWith('http') ? path : ORIGIN + path, ...extra.request }, clientId: extra.clientId ?? '',
      resultingClientId: extra.resultingClientId ?? '', respondWith: (p) => { response = p; } });
    return response;
  };
  return {
    fetched, timers, store,
    open: (path, id) => request(path, { request: { mode: 'navigate' }, resultingClientId: id }),
    load: (path, id) => request(path, { clientId: id }),
    async tick() { await settle(); timers.splice(0).forEach((t) => t.fn()); await settle(); },
  };
}

const res = (name) => ({ ok: true, clone() { return this; }, name });
const SAVED = { '/index.html': 'saved home', '/recipe.html': 'saved recipe page', '/js/app.js': 'saved app.js' };

test('sw: a page slow to arrive opens from the cache after three seconds, and its code comes from the cache', async () => {
  const sw = worker({ network: () => 'hang', saved: SAVED });
  const page = sw.open('/recipe.html?id=38', 'tab');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(sw.timers.map((t) => t.ms), [3000]);
  await sw.tick();
  assert.equal(await page, 'saved recipe page', 'the recipe page, whatever its id');
  const before = sw.fetched.length;
  assert.equal(await sw.load('/js/app.js', 'tab'), 'saved app.js');
  assert.equal(sw.fetched.length, before);
});

test('sw: offline, a recipe page opens as the recipe page, not the home page', async () => {
  const sw = worker({ network: () => 'offline', saved: SAVED });
  assert.equal(await sw.open('/recipe.html?id=40', 'tab'), 'saved recipe page');
  assert.equal(await sw.open('/nowhere.html', 'tab2'), 'saved home');
});

test('sw: a page that arrives in time is fresh, and so is its code; both are saved', async () => {
  const sw = worker({ network: (p) => res(p), saved: SAVED });
  assert.equal((await sw.open('/recipe.html?id=38', 'tab')).name, '/recipe.html?id=38');
  assert.equal((await sw.load('/js/app.js', 'tab')).name, '/js/app.js');
  await new Promise((r) => setImmediate(r));
  assert.equal(sw.store.get('/js/app.js').name, '/js/app.js');
});

test('sw: a page that arrives after the wait is still saved for next time', async () => {
  let arrive;
  const sw = worker({ network: (p) => (p === '/index.html' ? { then: (ok) => { arrive = ok; } } : 'hang'), saved: SAVED });
  const page = sw.open('/index.html', 'tab');
  await sw.tick();
  assert.equal(await page, 'saved home');
  arrive(res('new home'));
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(sw.store.get('/index.html').name, 'new home');
});

test('sw: a first visit with nothing saved waits for the network, past the three seconds', async () => {
  let arrive;
  const sw = worker({ network: (p) => (p === '/index.html' ? { then: (ok) => { arrive = ok; } } : 'hang') });
  const page = sw.open('/index.html', 'tab');
  await sw.tick();
  arrive(res('first'));
  assert.equal((await page).name, 'first');
});

test('sw: code offline comes from the cache, or the home page when it was never saved', async () => {
  const sw = worker({ network: () => 'offline', saved: SAVED });
  assert.equal(await sw.load('/js/app.js', 'fresh-tab'), 'saved app.js');
  assert.equal(await sw.load('/js/missing.js', 'fresh-tab'), 'saved home');
});

const MEASURES = 'https://plates.cartergividen.com/js/measures.js';
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.107.0/dist/umd/supabase.js';

test('sw: the outside files the pages need are fresh online and kept for offline; other outside files are left alone', async () => {
  const online = worker({ network: (p) => res(p), saved: SAVED });
  assert.equal((await online.load(MEASURES, 'tab')).name, MEASURES);
  assert.equal((await online.load(SUPABASE_JS, 'tab')).name, SUPABASE_JS);
  await new Promise((r) => setImmediate(r));
  assert.equal(online.store.get(MEASURES).name, MEASURES);
  assert.equal(online.store.get(SUPABASE_JS).name, SUPABASE_JS);
  assert.equal(online.load('https://fonts.googleapis.com/css2?family=Quicksand', 'tab'), undefined, 'not handled');
  assert.equal(online.load('https://hyxttezhchkihuubyprb.supabase.co/rest/v1/prices', 'tab'), undefined, 'not handled');

  const offline = worker({ network: () => 'offline', saved: { [MEASURES]: 'kept measures' } });
  assert.equal(await offline.load(MEASURES, 'tab'), 'kept measures');
  assert.equal(await offline.load(SUPABASE_JS, 'tab'), 'error', 'never kept: fails, not the home page');
});
