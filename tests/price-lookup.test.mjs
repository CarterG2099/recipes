/**
 * Walmart prices: the SerpApi client both functions share (recipes-mcp/walmart.js)
 * and price-lookup's steps — stopping before the month's searches run out, having
 * Gemini pick a product, and saving only a price the product's own name backs up.
 * SerpApi, Gemini and the database are faked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchesLeft, searchWalmart, WalmartError } from '../supabase/functions/recipes-mcp/walmart.js';
import {
  askPick, lookNext, lookMany, PER_RUN, RUN_BUDGET_MS, perUnit, priceNow, pickRequest, pricedPick, PickError, PICK_PROMPT,
  SEARCH_FLOOR, REFRESH_FLOOR, LOW_PAUSE_MINUTES, BUSY_PAUSE_MINUTES, ERROR_PAUSE_MINUTES,
} from '../supabase/functions/price-lookup/lookup.js';

const KEY = 'sekrit-key';
const reply = (status, body) => ({ ok: status === 200, status, json: async () => body });
function fetches(...replies) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ url: new URL(url), init });
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetch, asked, apiKey: KEY };
}

// ── SerpApi ──

const item = (title, price, extra = {}) => ({
  title, seller_name: 'Walmart.com', out_of_stock: false, primary_offer: { offer_price: price }, price_per_unit: { amount: '2.6 ¢/fl oz' }, ...extra,
});
const results = (organic_results, store_id = '1234') => reply(200, { search_information: { location: { store_id } }, organic_results });

test("a search asks for the store's prices and keeps what Walmart itself sells", async () => {
  const f = fetches(results([
    item('Great Value 1% Milk, Gallon', 3.38),
    item('Milk by someone else', 9, { seller_name: 'Milk Reseller LLC' }),
    item('No price', null), { title: 'No offer', seller_name: 'Walmart.com' },
    item('The Great Value Guide', 5, { out_of_stock: true, price_per_unit: undefined }),
  ]));
  assert.deepEqual(await searchWalmart('1% milk', '1234', f), [
    { name: 'Great Value 1% Milk, Gallon', price: 3.38, unit_price: '2.6 ¢/fl oz', in_stock: true, store_brand: true },
    { name: 'The Great Value Guide', price: 5, unit_price: null, in_stock: false, store_brand: false },
  ]);
  const { url } = f.asked[0];
  assert.equal(url.origin + url.pathname, 'https://serpapi.com/search.json');
  assert.deepEqual(Object.fromEntries(url.searchParams), { engine: 'walmart', query: '1% milk', store_id: '1234', api_key: KEY });
});

test("another store's prices are refused", async () => {
  await assert.rejects(searchWalmart('milk', '1234', fetches(results([item('Milk', 3)], '99'))), (e) => e instanceof WalmartError && e.kind === 'store');
  await assert.rejects(searchWalmart('milk', '1234', fetches(reply(200, { organic_results: [item('Milk', 3)] }))), { kind: 'store' });
});

test('no matches is an empty list, any other trouble is an error without the key in it', async () => {
  assert.deepEqual(await searchWalmart('zzz', '1234', fetches(reply(200, { error: "Walmart hasn't returned any results for this query." }))), []);
  const errors = [
    fetches(reply(401, { error: `Invalid API key ${KEY}` })),
    fetches(reply(200, { error: `Broken for ${KEY}` })),
    fetches(new Error(`couldn't reach https://serpapi.com/?api_key=${KEY}`)),
  ];
  for (const f of errors) {
    await assert.rejects(searchWalmart('milk', '1234', f), (e) => e instanceof WalmartError && e.kind === 'error' && !e.message.includes(KEY));
  }
});

test('searches left come from the account page, and a missing count is an error, not a guess', async () => {
  const f = fetches(reply(200, { total_searches_left: 245 }));
  assert.equal(await searchesLeft(f), 245);
  assert.equal(f.asked[0].url.pathname, '/account.json');
  assert.equal(await searchesLeft(fetches(reply(200, { total_searches_left: 0 }))), 0);
  for (const r of [reply(200, {}), reply(200, { total_searches_left: '245' }), reply(401, { error: KEY, total_searches_left: 5 })]) {
    await assert.rejects(searchesLeft(fetches(r)), (e) => e instanceof WalmartError && !e.message.includes(KEY));
  }
});

// ── the pick ──

const PRODUCTS = [
  { name: 'Bush\'s Black Beans, 16 oz Can', price: 1.48, unit_price: '9.3 ¢/oz', in_stock: true, store_brand: false },
  { name: 'Great Value Black Beans, 15.5 oz Can', price: 0.86, unit_price: '5.5 ¢/oz', in_stock: true, store_brand: true },
  { name: 'Chicken Breasts, 2.5 - 4 lb Tray', price: 10.5, unit_price: '$2.67/lb', in_stock: true, store_brand: false },
  { name: 'Red Onion, Each', price: 1.12, unit_price: null, in_stock: true, store_brand: false },
];

test('prices per pound and ounce', () => {
  assert.deepEqual(perUnit('$2.67/lb'), { price: 2.67, size: 'per lb' });
  assert.deepEqual(perUnit('12.4 ¢/oz'), { price: 1.98, size: 'per lb' });
  assert.deepEqual(perUnit('98 ¢/lb'), { price: 0.98, size: 'per lb' });
  for (const bad of ['$1.00/ea', '2.6 ¢/fl oz', '2.67/lb', '', null]) assert.equal(perUnit(bad), null, String(bad));
});

test('a pick becomes a price only with a size the product name gives', () => {
  assert.deepEqual(pricedPick({ pick: 2, by_weight: false, size: '15.5 oz' }, PRODUCTS), { name: PRODUCTS[1].name, size: '15.5 oz', price: 0.86 });
  assert.deepEqual(pricedPick({ pick: 3, by_weight: true, size: null }, PRODUCTS), { name: PRODUCTS[2].name, size: 'per lb', price: 2.67 });
  assert.deepEqual(pricedPick({ pick: 4, by_weight: false, size: 'each' }, PRODUCTS), { name: PRODUCTS[3].name, size: 'each', price: 1.12 });
  assert.equal(pricedPick({ pick: 4, size: '1 ct' }, PRODUCTS).size, '1 ct');
  const tub = [{ name: 'Vanilla Protein Powder - 20 Servings', price: 47.97, unit_price: null }];
  assert.equal(pricedPick({ pick: 1, size: '20 Servings' }, tub).size, '20 ct');
  for (const no of [
    { pick: null }, { pick: 0, size: '1 lb' }, { pick: 9, size: '1 lb' }, { pick: '2', size: '15.5 oz' }, null,
    { pick: 2, size: '15 oz' }, { pick: 2, size: null }, { pick: 4, by_weight: true },
  ]) assert.equal(pricedPick(no, PRODUCTS), null, JSON.stringify(no));
});

test('Gemini is told the food, how recipes word it, and the product already bought', () => {
  const food = { ingredient_key: 'black bean', lines: ['1 can black beans'], product_name: 'GV Beans', product_size: '15 oz' };
  const [prompt, asked] = pickRequest(food, PRODUCTS);
  assert.equal(prompt.text, PICK_PROMPT);
  assert.match(PICK_PROMPT, /Prefer the store's own brand \(store_brand: true\)/);
  assert.match(PICK_PROMPT, /Prefer a regular product over an organic one, unless the recipe asks for organic/);
  assert.match(PICK_PROMPT, /a gallon of milk, a tub of yogurt/);
  assert.match(PICK_PROMPT, /not a single-serve cup or snack pack, and not a bulk or multi-pack one/);
  assert.doesNotMatch(PICK_PROMPT, /ordinary household size/);
  const said = JSON.parse(asked.text);
  assert.equal(said.ingredient, 'black bean');
  assert.deepEqual(said.in_recipes, ['1 can black beans']);
  assert.equal(said['already buys'], 'GV Beans, 15 oz');
  assert.deepEqual([said.products[1].number, said.products[1].store_brand], [2, true]);
  assert.equal('already buys' in JSON.parse(pickRequest({ ingredient_key: 'x', lines: null }, [])[1].text), false);
  assert.equal('how this household shops' in JSON.parse(asked.text), false);
});

test("Gemini is told how the household shops, and to follow it over the store's defaults", () => {
  const notes = 'Great Value when Walmart has it. Milk by the gallon.';
  const [, asked] = pickRequest({ ingredient_key: 'milk', lines: ['1 cup milk'], shop_notes: notes }, PRODUCTS);
  assert.equal(JSON.parse(asked.text)['how this household shops'], notes);
  assert.match(PICK_PROMPT, /3\. If "how this household shops" is given, follow it over the rules below\./);
  // It comes after "it must be that food" and "already buys", which it can't override.
  assert.ok(PICK_PROMPT.indexOf('how this household shops') > PICK_PROMPT.indexOf('already buys'));
});

const gemini = (text) => reply(200, { candidates: [{ content: { parts: [{ text }] } }] });

test('a busy model hands over to the next; all busy waits; anything else is an error', async () => {
  const ask = (f) => askPick({ ingredient_key: 'x' }, PRODUCTS, { ...f, models: ['a', 'b'] });
  const f = fetches(reply(429), gemini('{"pick":2}'));
  assert.deepEqual(await ask(f), { pick: 2 });
  assert.deepEqual(f.asked.map((a) => a.url.pathname.match(/models\/(.):/)[1]), ['a', 'b']);
  assert.equal(f.asked[0].url.href.includes(KEY), false);
  await assert.rejects(ask(fetches(reply(503), reply(429))), (e) => e instanceof PickError && e.kind === 'busy');
  await assert.rejects(ask(fetches(new Error('gone'), new Error('gone'))), { kind: 'busy' });
  await assert.rejects(ask(fetches(reply(400))), { kind: 'error' });
  await assert.rejects(ask(fetches(gemini('not json'))), { kind: 'error' });
});

test('a model that hangs is given up on in time for the next', async () => {
  const hang = (signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const asked = [];
  const fetch = async (url, { signal }) => {
    asked.push(url.match(/models\/(.):/)[1]);
    return asked.length === 1 ? hang(signal) : gemini('{"pick":2}');
  };
  // An AbortSignal's timer doesn't keep Node running by itself.
  const alive = setTimeout(() => {}, 5_000);
  const options = { apiKey: KEY, models: ['a', 'b'], fetch };
  assert.deepEqual(await askPick({ ingredient_key: 'x' }, PRODUCTS, { ...options, modelTimeout: 20, deadline: AbortSignal.timeout(2_000) }), { pick: 2 });
  assert.deepEqual(asked, ['a', 'b']);
  const stalls = { ok: true, status: 200, json: async () => { throw new DOMException('stopped', 'TimeoutError'); } };
  assert.deepEqual(await askPick({ ingredient_key: 'x' }, PRODUCTS, { ...fetches(stalls, gemini('{"pick":1}')), models: ['a', 'b'] }), { pick: 1 });
  asked.length = 0;
  await assert.rejects(askPick({ ingredient_key: 'x' }, PRODUCTS, { ...options, deadline: AbortSignal.timeout(20) }), { kind: 'busy' });
  assert.deepEqual(asked, ['a'], 'out of time altogether, so no more are asked');
  clearTimeout(alive);
});

// ── one lookup ──

const FOOD = { book: 'b', store: 'Walmart', store_id: '1234', ingredient_key: 'black bean', lines: [], product_name: null, product_size: null };
const boom = (kind) => async () => { throw Object.assign(new Error('boom'), { kind }); };

function world({ food = FOOD, product = null, left = 200, search = async () => PRODUCTS, pick = async () => ({ pick: 2, size: '15.5 oz' }), stores } = {}) {
  const did = [];
  const note = (name, value) => async (...args) => { did.push([name, ...args.map((a) => a?.ingredient_key ?? a)]); return value; };
  const db = { claim: note('claim', food), save: note('save'), none: note('none'), giveBack: note('giveBack'), pause: note('pause'),
    claimRefresh: note('claimRefresh', product), saveRefresh: note('saveRefresh'), pauseRefresh: note('pauseRefresh') };
  const searched = [];
  const steps = { left: async () => left, pick, stores, search: async (...a) => { searched.push(a); return search(...a); } };
  return { did, searched, go: () => lookNext(db, steps) };
}

test('a food is searched for at its store and its price saved', async () => {
  const w = world();
  const out = await w.go();
  assert.equal(out.status, 'found');
  assert.deepEqual(w.searched, [['black bean', 'Walmart', '1234']]);
  assert.deepEqual(w.did, [['claim', ['Walmart']], ['save', 'black bean', { name: PRODUCTS[1].name, size: '15.5 oz', price: 0.86 }]]);
});

test('a product already chosen is what gets searched for', async () => {
  const w = world({ food: { ...FOOD, product_name: 'Bettergoods Spaghetti', product_size: '10 oz' } });
  await w.go();
  assert.deepEqual(w.searched, [['Bettergoods Spaghetti 10 oz', 'Walmart', '1234']]);
});

test('Walmart lookups leave 20 of the month\'s searches for asking Claude, and refreshing stops well before that', () => {
  assert.equal(SEARCH_FLOOR, 20);
  assert.ok(REFRESH_FLOOR > SEARCH_FLOOR);
});

test('at the floor nothing is searched, and it waits a day', async () => {
  const low = world({ left: SEARCH_FLOOR });
  assert.equal((await low.go()).status, 'low');
  assert.deepEqual(low.searched, []);
  assert.deepEqual(low.did, [['pause', LOW_PAUSE_MINUTES, ['Walmart']]]);
  const above = world({ left: SEARCH_FLOOR + 1 });
  await above.go();
  assert.equal(above.searched.length, 1);
});

test("if the searches left can't be read, nothing is searched", async () => {
  const db = { claim: () => assert.fail('claimed') };
  await assert.rejects(lookNext(db, { left: boom('error'), search: () => assert.fail('searched') }));
});

// ── refreshing ──

const SAVED = { store: 'Walmart', store_id: '1234', name: 'Great Value Black Beans, 15.5 oz Can', size: '15.5 oz' };

test("a saved product's price now is that very product's, by the pound if it was saved so", () => {
  assert.equal(priceNow({ ...SAVED, name: SAVED.name.toUpperCase() }, PRODUCTS), 0.86);
  assert.equal(priceNow({ name: PRODUCTS[2].name, size: 'per lb' }, PRODUCTS), 2.67);
  assert.equal(priceNow({ name: PRODUCTS[3].name, size: 'per lb' }, PRODUCTS), null, 'no price by the pound to compare');
  assert.equal(priceNow({ name: 'Great Value Black Beans', size: '15.5 oz' }, PRODUCTS), null);
});

test('with no new food waiting, an old price is refreshed without asking Gemini', async () => {
  const w = world({ food: null, product: SAVED, pick: () => assert.fail('asked') });
  assert.deepEqual(await w.go(), { status: 'refreshed', name: SAVED.name, price: 0.86 });
  assert.deepEqual(w.searched, [[SAVED.name, 'Walmart', '1234']]);
  assert.deepEqual(w.did, [['claim', ['Walmart']], ['claimRefresh', ['Walmart']], ['saveRefresh', SAVED, 0.86]]);
});

test('a new food goes before any refresh', async () => {
  const w = world({ product: SAVED });
  assert.equal((await w.go()).status, 'found');
  assert.equal(w.did.some(([name]) => name === 'claimRefresh'), false);
});

test('refreshing stops at its own floor, where new foods still get looked up', async () => {
  const w = world({ food: null, product: SAVED, left: REFRESH_FLOOR });
  assert.equal((await w.go()).status, 'low for refreshing');
  assert.deepEqual(w.did, [['claim', ['Walmart']], ['pauseRefresh', LOW_PAUSE_MINUTES, ['Walmart']]]);
  assert.deepEqual(w.searched, []);
  assert.equal((await world({ left: REFRESH_FLOOR }).go()).status, 'found');
  assert.equal((await world({ food: null, product: SAVED, left: REFRESH_FLOOR + 1 }).go()).status, 'refreshed');
});

test('a product that is gone, or a search that fails, leaves the saved price alone', async () => {
  const gone = world({ food: null, product: SAVED, search: async () => PRODUCTS.slice(2) });
  assert.equal((await gone.go()).status, 'not refreshed');
  assert.deepEqual(gone.did, [['claim', ['Walmart']], ['claimRefresh', ['Walmart']]]);
  for (const [kind, minutes] of [['error', ERROR_PAUSE_MINUTES], ['store', LOW_PAUSE_MINUTES]]) {
    const down = world({ food: null, product: SAVED, search: boom(kind) });
    assert.equal((await down.go()).status, 'refresh failed');
    assert.deepEqual(down.did, [['claim', ['Walmart']], ['claimRefresh', ['Walmart']], ['pause', minutes, ['Walmart']]]);
  }
});

test('nothing waiting does nothing', async () => {
  const w = world({ food: null });
  assert.deepEqual(await w.go(), { status: 'idle' });
  assert.deepEqual(w.searched, []);
});

test("nothing found, or nothing that fits, is settled so it isn't searched again", async () => {
  const empty = world({ search: async () => [], pick: () => assert.fail('asked') });
  assert.equal((await empty.go()).status, 'none');
  assert.deepEqual(empty.did.at(-1), ['none', 'black bean', 'nothing found']);
  const unfit = world({ pick: async () => ({ pick: null }) });
  assert.equal((await unfit.go()).status, 'none');
  assert.deepEqual(unfit.did.at(-1), ['none', 'black bean', 'nothing fits']);
});

test('trouble waits: a day for the wrong store, less for the rest, saving nothing', async () => {
  const store = world({ search: boom('store') });
  assert.equal((await store.go()).status, 'failed');
  assert.deepEqual(store.did, [['claim', ['Walmart']], ['giveBack', 'black bean'], ['pause', LOW_PAUSE_MINUTES, ['Walmart']]]);
  const down = world({ search: boom('error') });
  await down.go();
  assert.deepEqual(down.did, [['claim', ['Walmart']], ['pause', ERROR_PAUSE_MINUTES, ['Walmart']]]);
  const busy = world({ pick: boom('busy') });
  assert.equal((await busy.go()).status, 'busy');
  assert.deepEqual(busy.did, [['claim', ['Walmart']], ['giveBack', 'black bean'], ['pause', BUSY_PAUSE_MINUTES, ['Walmart']]]);
  const odd = world({ pick: boom('error') });
  assert.equal((await odd.go()).status, 'failed');
  assert.deepEqual(odd.did, [['claim', ['Walmart']]], 'counts as a try, so it ends after three');
});

import { savingLeft } from '../supabase/functions/price-lookup/lookup.js';

test('savingLeft: saves the count and passes it on; a failed save still passes it on', async () => {
  const saved = [];
  assert.equal(await savingLeft(async () => 214, async (n) => { saved.push(n); })(), 214);
  assert.deepEqual(saved, [214]);
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await savingLeft(async () => 7, async () => { throw new Error('down'); })(), 7);
  } finally { console.warn = warn; }
});

// ── Smith's, through Kroger ──

import { krogerProducts, krogerToken, searchKroger, krogerStores, KrogerError } from '../supabase/functions/price-lookup/kroger.js';
import { SERPAPI_STORES } from '../supabase/functions/price-lookup/lookup.js';

test('low on SerpApi searches, Smith\'s lookups go on and Walmart waits', async () => {
  const both = ['Walmart', "Smith's"];
  const low = world({ left: SEARCH_FLOOR, stores: both, food: { ...FOOD, store: "Smith's", store_id: '70100' } });
  assert.equal((await low.go()).status, 'found');
  assert.deepEqual(low.did[0], ['claim', ["Smith's"]]);
  assert.deepEqual(low.searched, [['black bean', "Smith's", '70100']]);
  assert.deepEqual(SERPAPI_STORES, ['Walmart']);
  // Nothing for Smith's either: no pause, so Smith's isn't held up; and refreshing is Smith's-only too.
  const idle = world({ left: SEARCH_FLOOR, stores: both, food: null, product: null });
  assert.deepEqual(await idle.go(), { status: 'low for refreshing', left: SEARCH_FLOOR });
  assert.deepEqual(idle.did, [['claim', ["Smith's"]], ['claimRefresh', ["Smith's"]]]);
  // With plenty left, both.
  const plenty = world({ stores: both });
  await plenty.go();
  assert.deepEqual(plenty.did[0], ['claim', both]);
  // A store's own trouble pauses only that store; Gemini being busy pauses both.
  const smiths = { ...FOOD, store: "Smith's", store_id: '70100' };
  const down = world({ stores: both, food: smiths, search: boom('error') });
  await down.go();
  assert.deepEqual(down.did.at(-1), ['pause', ERROR_PAUSE_MINUTES, ["Smith's"]]);
  const gone = world({ stores: both, food: null, product: { ...SAVED, store: "Smith's" }, search: boom('error') });
  await gone.go();
  assert.deepEqual(gone.did.at(-1), ['pause', ERROR_PAUSE_MINUTES, ["Smith's"]]);
  const busy = world({ stores: both, food: smiths, pick: async () => { throw new PickError('busy', 'Gemini 429'); } });
  await busy.go();
  assert.deepEqual(busy.did.at(-1), ['pause', BUSY_PAUSE_MINUTES, both]);
});

const KROGER = {
  data: [
    { description: 'Kroger Black Beans', brand: 'Kroger', items: [{ size: '15.5 oz', price: { regular: 0.99, promo: 0.79 }, inventory: { stockLevel: 'HIGH' } }] },
    { description: "Bush's Black Beans", brand: "Bush's", items: [{ size: '16 oz', price: { regular: 1.49, promo: 0 } }] },
    { description: 'Chicken Breast', brand: 'Heritage Farm', items: [{ size: '1 lb', soldBy: 'WEIGHT', price: { regular: 3.49, promo: 0 } }] },
    { description: 'No Price Here', brand: 'Kroger', items: [{ size: '1 ct' }] },
    { description: 'Simple Truth Organic Beans', brand: 'Simple Truth Organic', items: [{ size: '15 oz', price: { regular: 1.29 }, inventory: { stockLevel: 'TEMPORARILY_OUT_OF_STOCK' } }] },
  ],
};

test("krogerProducts: Kroger's products in the lookup's shape, sale price first, by the pound when sold by weight", () => {
  assert.deepEqual(krogerProducts(KROGER), [
    { name: 'Kroger Black Beans, 15.5 oz', price: 0.79, unit_price: null, in_stock: true, store_brand: true },
    { name: "Bush's Black Beans, 16 oz", price: 1.49, unit_price: null, in_stock: true, store_brand: false },
    { name: 'Chicken Breast, 1 lb', price: 3.49, unit_price: '$3.49/lb', in_stock: true, store_brand: true },
    { name: 'Simple Truth Organic Beans, 15 oz', price: 1.29, unit_price: null, in_stock: false, store_brand: false },
  ]);
  assert.deepEqual(krogerProducts({}), []);
  // A pick from them is checked against the size in the name, as for Walmart.
  assert.deepEqual(pricedPick({ pick: 1, size: '15.5 oz' }, krogerProducts(KROGER)), { name: 'Kroger Black Beans, 15.5 oz', size: '15.5 oz', price: 0.79 });
  assert.deepEqual(pricedPick({ pick: 3, by_weight: true }, krogerProducts(KROGER)), { name: 'Chicken Breast, 1 lb', price: 3.49, size: 'per lb' });
});

test('kroger: a token from the client id and secret, then a search at the store', async () => {
  const sent = [];
  const fake = (reply) => async (url, init) => { sent.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => reply }; };
  assert.equal(await krogerToken({ clientId: 'id', clientSecret: 'sh', fetch: fake({ access_token: 'T' }) }), 'T');
  assert.equal(sent[0].url, 'https://api.kroger.com/v1/connect/oauth2/token');
  assert.equal(sent[0].init.headers.Authorization, `Basic ${btoa('id:sh')}`);
  assert.equal(sent[0].init.body, 'grant_type=client_credentials&scope=product.compact');
  const products = await searchKroger('one two three four five six seven eight nine', '70100', { token: 'T', fetch: fake(KROGER) });
  assert.equal(products.length, 4);
  const u = new URL(sent[1].url);
  assert.equal(u.pathname, '/v1/products');
  assert.equal(u.searchParams.get('filter.term'), 'one two three four five six seven eight');
  assert.equal(u.searchParams.get('filter.locationId'), '70100');
  assert.equal(sent[1].init.headers.Authorization, 'Bearer T');
  const stores = await krogerStores('84057', { token: 'T', fetch: fake({ data: [{ locationId: '70100', name: "Smith's Orem", address: { addressLine1: '1 Main', city: 'Orem' } }] }) });
  assert.deepEqual(stores, [{ locationId: '70100', name: "Smith's Orem", address: '1 Main, Orem' }]);
  const near = new URL(sent[2].url);
  assert.deepEqual([near.pathname, near.searchParams.get('filter.zipCode.near')], ['/v1/locations', '84057']);
});

test('kroger: a failure says why, without the secret, and no token is an error', async () => {
  const no = async () => ({ ok: false, status: 401, json: async () => ({ error_description: 'bad client' }) });
  await assert.rejects(krogerToken({ clientId: 'id', clientSecret: 'SECRET', fetch: no }), (e) => e instanceof KrogerError && /401: bad client/.test(e.message) && !/SECRET/.test(e.message));
  const down = async () => { throw new TypeError('connect failed https://x?secret=SECRET'); };
  await assert.rejects(searchKroger('beans', '1', { token: 'T', fetch: down }), (e) => e.kind === 'error' && !/SECRET/.test(e.message));
  const empty = async () => ({ ok: true, status: 200, json: async () => ({}) });
  await assert.rejects(krogerToken({ clientId: 'id', clientSecret: 's', fetch: empty }), /no token/);
});

// ── several a run ──

function run({ stores = ['Walmart', "Smith's"], waiting = 9, left = 200, results } = {}) {
  const did = [];
  let n = 0;
  let asked = 0;
  const db = {
    claim: async (open) => { did.push(['claim', open]); return n++ < waiting ? { ...FOOD, store: open.at(-1), ingredient_key: `food ${n}` } : null; },
    save: async () => {}, none: async () => {}, giveBack: async () => {}, pause: async (...a) => did.push(['pause', ...a]),
    claimRefresh: async () => null, saveRefresh: async () => {}, pauseRefresh: async () => {},
  };
  const steps = { stores, left: async () => { asked++; return left; }, search: async () => PRODUCTS, pick: async () => ({ pick: 2, size: '15.5 oz' }) };
  return { did, go: (opts) => lookMany(db, results ? { ...steps, search: results } : steps, opts), asked: () => asked };
}

test('lookMany: up to 5 a run, Walmart only first and only on its turn, searches left asked once', async () => {
  const turn = run();
  const out = await turn.go({ serpTurn: true });
  assert.equal(out.length, PER_RUN);
  assert.deepEqual(turn.did.map(([, open]) => open), [['Walmart', "Smith's"], ...Array(PER_RUN - 1).fill(["Smith's"])]);
  assert.equal(turn.asked(), 1);
  const off = run();
  await off.go({ serpTurn: false });
  assert.deepEqual(off.did.map(([, open]) => open), Array(PER_RUN).fill(["Smith's"]));
  // Walmart alone, off its turn: nothing at all.
  const alone = run({ stores: ['Walmart'] });
  assert.deepEqual(await alone.go({ serpTurn: false }), []);
  assert.deepEqual((await run({ stores: ['Walmart'] }).go({ serpTurn: true })).length, 1);
});

test('lookMany: stops when nothing is left to do, on trouble, or out of time', async () => {
  const few = run({ waiting: 2 });
  assert.deepEqual((await few.go()).map((r) => r.status), ['found', 'found', 'idle']);
  const down = run({ results: boom('error') });
  assert.deepEqual((await down.go()).map((r) => r.status), ['failed']);
  let t = 0;
  const slow = run();
  const out = await slow.go({ now: () => (t += RUN_BUDGET_MS / 2) });
  assert.equal(out.length, 1, 'the second would start at the budget');
});
