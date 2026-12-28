/**
 * The recipe site as an AI connector (supabase/functions/recipes-mcp): the
 * tools, the protocol around them, and the sign-in check in front.
 *
 * The same .ts files Deno runs, imported here; the database is a stand-in
 * that applies only the filters the code asks for (helpers/fake-postgrest.mjs),
 * with `canWrite` playing the part of the row rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './helpers/fake-postgrest.mjs';
import { itemsForSave } from '../docs/js/ingredients.js';

const tools = await import('../supabase/functions/recipes-mcp/tools.ts');
const mcp = await import('../supabase/functions/recipes-mcp/mcp.ts');
const http = await import('../supabase/functions/recipes-mcp/http.ts');

const ME = 'aana@example.com';

const A = 'https://x.supabase.co/storage/v1/object/public/recipe-images/a.jpg';
const B = 'https://x.supabase.co/storage/v1/object/public/recipe-images/b.jpg';
const recipe = (id, extra = {}) => ({
  id, title: `Recipe ${id}`, description: null, ingredients: ['1 cup rice'], instructions: ['Cook it.'],
  prep_time_minutes: 5, cook_time_minutes: 20, servings: '4', tags: [], source_url: null, notes: null,
  is_favorite: false, needs_review: false, created_by: ME, updated_at: '2026-12-01T00:00:00Z',
  ingredient_items: [{ name: 'rice' }], calories: 300, ...extra,
});

function world(extra = {}) {
  const tables = {
    recipes: [
      recipe(1, { title: 'White Chicken Chili', tags: ['dinner', 'chicken'], is_favorite: true }),
      recipe(2, { title: 'Banana Bread', tags: ['baking'], notes: 'Use very ripe bananas', image_urls: [A] }),
      recipe(3, { title: 'Chicken Tacos', tags: ['dinner', 'chicken'], created_by: 'mom@example.com' }),
    ],
  };
  // Aana edits her own; Mom's recipes are another household's.
  const db = fakeDb(tables, {
    canWrite: (_t, kind, row) => kind === 'insert' ? row.created_by === ME : row.created_by === ME,
    ...extra,
  });
  return { tables, db, ctx: { db, me: ME, readItems: itemsForSave } };
}

const tool = (name) => tools.TOOLS.find((t) => t.name === name);
const run = (name, args, ctx) => tool(name).run(args, ctx);

// ---- reading ----------------------------------------------------------------

test('search finds by title, description or notes, any case', async () => {
  const { ctx } = world();
  assert.deepEqual((await run('search_recipes', { query: 'chicken' }, ctx)).recipes.map((r) => r.id), [3, 1]);
  assert.deepEqual((await run('search_recipes', { query: 'RIPE' }, ctx)).recipes.map((r) => r.id), [2]);
});

test('search narrows by tag and favorites, and links each recipe', async () => {
  const { ctx } = world();
  const found = await run('search_recipes', { tag: 'Dinner', favorites_only: true }, ctx);
  assert.deepEqual(found.recipes.map((r) => r.id), [1]);
  assert.equal(found.recipes[0].link, 'https://recipes.cartergividen.com/recipe.html?id=1');
});

test("search can't be steered with PostgREST syntax in the words", async () => {
  const { ctx } = world();
  const found = await run('search_recipes', { query: 'x,title.ilike.%' }, ctx);
  assert.deepEqual(found.recipes, []);
});

test('search returns a summary, not the full recipe, and caps the count', async () => {
  const { ctx } = world();
  const found = await run('search_recipes', { limit: 1 }, ctx);
  assert.equal(found.recipes.length, 1);
  assert.equal(found.recipes[0].ingredients, undefined);
});

test('tags are counted, most used first', async () => {
  const { ctx } = world();
  assert.deepEqual((await run('list_tags', {}, ctx)).tags,
    [{ tag: 'chicken', recipes: 2 }, { tag: 'dinner', recipes: 2 }, { tag: 'baking', recipes: 1 }]);
});

test('a recipe in full, and a missing one said plainly', async () => {
  const { ctx } = world();
  const r = await run('get_recipe', { id: 2 }, ctx);
  assert.equal(r.title, 'Banana Bread');
  assert.deepEqual(r.ingredients, ['1 cup rice']);
  assert.equal(r.ingredient_items, undefined);
  assert.deepEqual(r.image_urls, ['https://x.supabase.co/storage/v1/object/public/recipe-images/a.jpg']);
  await assert.rejects(run('get_recipe', { id: 99 }, ctx), /No recipe 99/);
  await assert.rejects(run('get_recipe', { id: 'two' }, ctx), tools.Refusal);
});

// ---- adding -----------------------------------------------------------------

test('adding stamps the person, marks it for review, and reads each ingredient line as the site does', async () => {
  const { ctx, db } = world();
  const out = await run('create_recipe', {
    title: '  Lentil Soup ', ingredients: ['1 cup lentils', ' ', '4 cups stock'], instructions: ['Simmer.'],
    tags: ['Soup', 'soup', 'dinner'], prep_time_minutes: 10,
  }, ctx);
  const row = db.writes.at(-1).row;
  assert.equal(row.title, 'Lentil Soup');
  assert.deepEqual(row.ingredients, ['1 cup lentils', '4 cups stock']);
  assert.deepEqual(row.tags, ['soup', 'dinner']);
  assert.equal(row.created_by, ME);
  assert.equal(row.needs_review, true);
  assert.deepEqual(row.ingredient_items, [
    { qty: 1, unit: 'cup', size: null, name: 'lentil', staple: false },
    { qty: 4, unit: 'cup', size: null, name: 'stock', staple: false },
  ]);
  assert.equal(out.link, `https://recipes.cartergividen.com/recipe.html?id=${out.added.id}`);
});

test("created_by can't be set by the caller", async () => {
  const { ctx, db } = world();
  await run('create_recipe', { title: 'X', ingredients: [], instructions: [], created_by: 'mom@example.com' }, ctx);
  assert.equal(db.writes.at(-1).row.created_by, ME);
});

test('someone who is not an editor is told so', async () => {
  const { ctx } = world({ canWrite: () => false });
  await assert.rejects(run('create_recipe', { title: 'X', ingredients: [], instructions: [] }, ctx),
    (e) => e instanceof tools.Refusal && /editors can add/.test(e.message));
});

test('bad input is refused before anything is written', async () => {
  const { ctx, db } = world();
  const bad = [
    { ingredients: [], instructions: [] },
    { title: '   ', ingredients: [], instructions: [] },
    { title: 'X', ingredients: 'flour', instructions: [] },
    { title: 'X', ingredients: [], instructions: [], prep_time_minutes: -5 },
    { title: 'X', ingredients: [], instructions: [], prep_time_minutes: 2.5 },
    { title: 'X', ingredients: [], instructions: [], source_url: 'javascript:alert(1)' },
    { title: 'X', ingredients: [], instructions: [], is_favorite: 'yes' },
    { title: 'x'.repeat(20_001), ingredients: [], instructions: [] },
  ];
  for (const args of bad) await assert.rejects(run('create_recipe', args, ctx), tools.Refusal, JSON.stringify(args).slice(0, 80));
  assert.equal(db.writes.length, 0);
});

// ---- changing ---------------------------------------------------------------

test('only the fields given change', async () => {
  const { ctx, tables } = world();
  const out = await run('update_recipe', { id: 2, notes: 'Add walnuts', is_favorite: true }, ctx);
  const r = tables.recipes.find((x) => x.id === 2);
  assert.equal(r.notes, 'Add walnuts');
  assert.equal(r.is_favorite, true);
  assert.equal(r.title, 'Banana Bread');
  assert.deepEqual(r.ingredient_items, [{ name: 'rice' }]);
  assert.equal(r.needs_review, false);
  assert.deepEqual(out.changed.sort(), ['is_favorite', 'notes']);
});

test('new ingredients are read again line by line, as the edit page does, and mark it for review', async () => {
  const { ctx, tables } = world();
  const out = await run('update_recipe', { id: 2, ingredients: ['3 bananas', 'For the topping:', '2 cups flour', 'Salt'] }, ctx);
  const r = tables.recipes.find((x) => x.id === 2);
  assert.deepEqual(r.ingredients, ['3 bananas', 'For the topping:', '2 cups flour', 'Salt']);
  assert.deepEqual(r.ingredient_items, itemsForSave(r.ingredients));
  assert.equal(r.ingredient_items.length, 4);
  assert.equal(r.ingredient_items[1], null);
  assert.deepEqual(r.ingredient_items[2], { qty: 2, unit: 'cup', size: null, name: 'flour', staple: false });
  assert.equal(r.ingredient_items[3].staple, true);
  assert.equal(out.changed.includes('ingredient_items'), false);
  assert.equal(r.needs_review, true);
});

test("another household's recipe is refused, and changed nothing", async () => {
  const { ctx, tables } = world();
  await assert.rejects(run('update_recipe', { id: 3, title: 'Mine now' }, ctx), /can't change that recipe/);
  assert.equal(tables.recipes.find((x) => x.id === 3).title, 'Chicken Tacos');
  await assert.rejects(run('update_recipe', { id: 42, title: 'Y' }, ctx), /No recipe 42/);
});

test('an update with nothing in it, or a blank title, is refused', async () => {
  const { ctx, db } = world();
  await assert.rejects(run('update_recipe', { id: 2 }, ctx), /Nothing to change/);
  await assert.rejects(run('update_recipe', { id: 2, title: '' }, ctx), /title is required/);
  assert.equal(db.writes.length, 0);
});

// ---- prices -----------------------------------------------------------------

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const TODAY = daysAgo(0);

/** Aana's price book; the row rules have already narrowed it to her book. */
function priceWorld({ editor = true } = {}) {
  const tables = {
    prices: [
      { id: 1, name: 'Great Value Black Beans', size: '15 oz can', price: 0.98, store: 'Walmart', seen_on: daysAgo(40), ingredient_key: 'black beans', created_by: 'mom@example.com' },
      { id: 2, name: 'Bananas', size: 'per lb', price: 0.5, store: 'Walmart', seen_on: daysAgo(3), ingredient_key: null, created_by: ME },
      { id: 3, name: 'Saffron', size: '1 g', price: 12, store: 'Estimate', seen_on: daysAgo(90), ingredient_key: null, created_by: ME },
      { id: 4, name: 'Bush\'s Black Beans', size: '16 oz can', price: 1.48, store: 'Walmart', seen_on: daysAgo(10), ingredient_key: null, created_by: ME },
      { id: 5, name: '100% Juice', size: '64 oz', price: 3.12, store: 'Walmart', seen_on: daysAgo(5), ingredient_key: null, created_by: ME },
    ],
  };
  const db = fakeDb(tables, { canWrite: () => editor });
  return { tables, db, ctx: { db, me: ME, readItems: itemsForSave } };
}

test('prices on record come oldest first, with how old each is', async () => {
  const { ctx } = priceWorld();
  const { prices, count } = await run('list_prices', {}, ctx);
  assert.deepEqual(prices.map((p) => [p.id, p.days_old]), [[3, 90], [1, 40], [4, 10], [5, 5], [2, 3]]);
  assert.equal(count, 5);
  assert.deepEqual(Object.keys(prices[0]).sort(), ['days_old', 'id', 'ingredient_key', 'name', 'price', 'seen_on', 'size', 'store']);
});

test('prices narrow by words in the name, by age, and to a count', async () => {
  const { ctx } = priceWorld();
  assert.deepEqual((await run('list_prices', { query: 'black BEANS' }, ctx)).prices.map((p) => p.id), [1, 4]);
  assert.deepEqual((await run('list_prices', { older_than_days: 10 }, ctx)).prices.map((p) => p.id), [3, 1]);
  assert.deepEqual((await run('list_prices', { limit: 2 }, ctx)).prices.map((p) => p.id), [3, 1]);
  assert.deepEqual((await run('list_prices', { query: '100%' }, ctx)).prices.map((p) => p.id), [5]);
  assert.deepEqual((await run('list_prices', { query: '_' }, ctx)).prices, [], 'an underscore is a character, not any character');
  await assert.rejects(run('list_prices', { older_than_days: -1 }, ctx), tools.Refusal);
});

test('a new price is added as the signed-in person, Walmart and today unless told', async () => {
  const { ctx, db, tables } = priceWorld();
  const out = await run('save_price', { name: '  Great Value Long Grain Rice ', size: '2 lb bag', price: 1.4449 }, ctx);
  assert.equal(out.outcome, 'added');
  const { id: _id, ...written } = db.writes[0].row;
  assert.deepEqual(written, { name: 'Great Value Long Grain Rice', size: '2 lb bag', price: 1.44, store: 'Walmart', seen_on: TODAY, created_by: ME });
  assert.equal('book' in written, false, "the database puts it in the person's own book");
  assert.equal(tables.prices.length, 6);
  assert.equal(out.price.price, 1.44);
});

test('the same item and size, in any case, is replaced rather than added again', async () => {
  const { ctx, tables } = priceWorld();
  const out = await run('save_price', { name: 'bananas', size: 'PER LB', price: 0.54 }, ctx);
  assert.equal(out.outcome, `updated: was $0.50 on ${daysAgo(3)}`);
  assert.equal(tables.prices.length, 5);
  assert.deepEqual(tables.prices.find((p) => p.id === 2), {
    id: 2, name: 'bananas', size: 'PER LB', price: 0.54, store: 'Walmart', seen_on: TODAY, ingredient_key: null, created_by: ME,
  });
  const same = await run('save_price', { name: 'Bananas', size: 'per lb', price: 0.54 }, ctx);
  assert.equal(same.outcome, 'updated: same price, newer date');
});

test('another size of the same item is its own price', async () => {
  const { ctx, tables } = priceWorld();
  assert.equal((await run('save_price', { name: 'Bananas', size: 'each', price: 0.25 }, ctx)).outcome, 'added');
  assert.equal((await run('save_price', { name: 'Bananas', price: 0.25 }, ctx)).outcome, 'added');
  assert.equal(tables.prices.length, 7);
  assert.equal((await run('save_price', { name: 'bananas', size: '', price: 0.3 }, ctx)).outcome.startsWith('updated'), true, 'no size matches no size');
});

test("a name's % and _ are taken as written when looking for the same item", async () => {
  const { ctx, tables } = priceWorld();
  assert.equal((await run('save_price', { name: '100_ Juice', size: '64 oz', price: 3 }, ctx)).outcome, 'added');
  assert.equal(tables.prices.find((p) => p.id === 5).price, 3.12);
});

test('an older price leaves a newer one on record alone', async () => {
  const { ctx, db, tables } = priceWorld();
  const out = await run('save_price', { name: 'Bananas', size: 'per lb', price: 0.45, seen_on: daysAgo(4) }, ctx);
  assert.equal(out.outcome, `kept: the price on record is from ${daysAgo(3)}, newer than ${daysAgo(4)}`);
  assert.deepEqual(db.writes, []);
  assert.equal(tables.prices.find((p) => p.id === 2).price, 0.5);
  assert.equal(out.price.id, 2);
});

test("an estimate doesn't replace a real price, but a real price replaces an estimate", async () => {
  const { ctx, db, tables } = priceWorld();
  const guess = await run('save_price', { name: 'Bananas', size: 'per lb', price: 0.6, store: 'Estimate' }, ctx);
  assert.equal(guess.outcome, 'kept: the price on record is a real Walmart price, not replaced by an estimate');
  assert.deepEqual(db.writes, []);
  assert.equal((await run('save_price', { name: 'Saffron', size: '1 g', price: 11, store: 'Estimate' }, ctx)).outcome.startsWith('updated'), true);
  assert.equal((await run('save_price', { name: 'Saffron', size: '1 g', price: 9.97 }, ctx)).outcome.startsWith('updated'), true);
  assert.deepEqual(tables.prices.find((p) => p.id === 3), {
    id: 3, name: 'Saffron', size: '1 g', price: 9.97, store: 'Walmart', seen_on: TODAY, ingredient_key: null, created_by: ME,
  });
});

test("linking a food keys it as Plates does and takes the link from the food's old price", async () => {
  const { ctx, tables } = priceWorld();
  const out = await run('save_price', { name: "Bush's Black Beans", size: '16 oz can', price: 1.5, ingredient_key: '  Black   BEANS ' }, ctx);
  assert.equal(out.price.ingredient_key, 'black beans');
  assert.equal(tables.prices.find((p) => p.id === 4).ingredient_key, 'black beans');
  assert.equal(tables.prices.find((p) => p.id === 1).ingredient_key, null);
  assert.equal(tools.ingredientKey('  Chicken\tBreast '), 'chicken breast');
});

test('a product already linked to another food keeps it and gets a row for the new one', async () => {
  const { ctx, tables } = priceWorld();
  const args = { name: 'Great Value Black Beans', size: '15 oz can', price: 0.86, ingredient_key: 'canned beans' };
  const out = await run('save_price', args, ctx);
  assert.equal(out.price.ingredient_key, 'canned beans');
  const beans = () => tables.prices.filter((p) => p.name === 'Great Value Black Beans').map((p) => [p.ingredient_key, p.price]);
  assert.deepEqual(beans(), [['black beans', 0.86], ['canned beans', 0.86]]);
  assert.equal(new Set(tables.prices.map((p) => p.id)).size, tables.prices.length, 'the new row has its own id');
  await run('save_price', args, ctx);
  assert.equal(beans().length, 2, 'saving again finds its own row');
});

// ---- finding a Walmart price --------------------------------------------------

function shop({ store = '1234', left = 100, found = 12, ...extra } = {}) {
  const searched = [];
  const walmart = {
    left: async () => left,
    search: async (...a) => { searched.push(a); return Array.from({ length: found }, (_, i) => ({ name: `Milk ${i}`, price: 3 })); },
  };
  return { searched, ctx: { db: fakeDb({}, { rpcs: { my_walmart_store: store } }), me: ME, readItems: itemsForSave, walmart, ...extra } };
}

test("a Walmart search uses the person's own store and returns the closest few", async () => {
  const { ctx, searched } = shop();
  const out = await run('find_walmart_price', { query: ' 1% milk gallon ' }, ctx);
  assert.deepEqual(searched, [['1% milk gallon', '1234']]);
  assert.equal(out.store, 'Walmart #1234');
  assert.equal(out.products.length, 10);
  assert.equal(out.products[0].name, 'Milk 0');
  assert.equal(out.searches_left, 99);
});

test('no search is made near the monthly limit, without a store, a key or anything to look for', async () => {
  const refused = async (opts, args, why) => {
    const { ctx, searched } = shop(opts);
    await assert.rejects(run('find_walmart_price', args, ctx), (e) => e instanceof tools.Refusal && why.test(e.message));
    assert.deepEqual(searched, []);
  };
  await refused({ left: tools.SEARCH_RESERVE }, { query: 'milk' }, /Only 10 Walmart searches are left/);
  await refused({ store: null }, { query: 'milk' }, /aren't set up for this person/);
  await refused({ walmart: undefined }, { query: 'milk' }, /aren't set up/);
  await refused({}, { query: ' ' }, /query is required/);
  const { ctx, searched } = shop({ left: tools.SEARCH_RESERVE + 1 });
  await run('find_walmart_price', { query: 'milk' }, ctx);
  assert.equal(searched.length, 1);
});

test('a kept price can still be linked to a food', async () => {
  const { ctx, tables } = priceWorld();
  const out = await run('save_price', { name: 'Bananas', size: 'per lb', price: 0.45, seen_on: daysAgo(9), ingredient_key: 'banana' }, ctx);
  assert.match(out.outcome, /^kept/);
  assert.equal(tables.prices.find((p) => p.id === 2).ingredient_key, 'banana');
});

test('someone who is not an editor is told they cannot save prices', async () => {
  const { ctx, tables } = priceWorld({ editor: false });
  await assert.rejects(run('save_price', { name: 'Eggs', size: '12 ct', price: 2.5 }, ctx), { message: "Only the recipe site's editors can save prices." });
  await assert.rejects(run('save_price', { name: 'Bananas', size: 'per lb', price: 0.6 }, ctx), { message: "Only the recipe site's editors can save prices." });
  assert.equal(tables.prices.find((p) => p.id === 2).price, 0.5);
});

test('a bad price, date or name is refused before anything is written', async () => {
  const { ctx, db } = priceWorld();
  for (const args of [
    { size: '1 lb', price: 1 },
    { name: '  ', price: 1 },
    { name: 'Eggs', price: -1 },
    { name: 'Eggs', price: '2.50' },
    { name: 'Eggs', price: Infinity },
    { name: 'Eggs', price: 1, seen_on: '12/16/2026' },
    { name: 'Eggs', price: 1, seen_on: '2026-02-31x' },
    { name: 'Eggs', price: 1, seen_on: daysAgo(-2) },
    { name: 'Eggs', price: 1, store: 7 },
  ]) await assert.rejects(run('save_price', args, ctx), tools.Refusal, JSON.stringify(args));
  assert.deepEqual(db.writes, []);
});

test('nothing can delete, and the writes say so', () => {
  assert.deepEqual(tools.TOOLS.map((t) => t.name),
    ['search_recipes', 'list_tags', 'get_recipe', 'create_recipe', 'update_recipe', 'set_recipe_photos', 'list_prices', 'find_walmart_price', 'save_price']);
  for (const t of tools.TOOLS) {
    assert.equal(t.annotations.readOnlyHint, !['create_recipe', 'update_recipe', 'set_recipe_photos', 'save_price'].includes(t.name), t.name);
    if (!t.annotations.readOnlyHint) assert.equal(t.annotations.destructiveHint, false);
  }
});

// ---- the protocol -----------------------------------------------------------

test('initialize, tools/list and a notification', async () => {
  const { ctx } = world();
  const init = await mcp.answer({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, ctx);
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.equal(init.result.serverInfo.name, 'recipes');
  const list = await mcp.answer({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx);
  assert.equal(list.result.tools.length, 9);
  assert.equal(list.result.tools[0].run, undefined);
  assert.equal(await mcp.answer({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null);
});

test('a refusal comes back as a tool error the AI can read', async () => {
  const { ctx } = world();
  const res = await mcp.answer({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_recipe', arguments: { id: 99 } } }, ctx);
  assert.equal(res.result.isError, true);
  assert.match(res.result.content[0].text, /No recipe 99/);
  const unknown = await mcp.answer({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'delete_recipe' } }, ctx);
  assert.equal(unknown.error.code, -32602);
});

// ---- the sign-in check ------------------------------------------------------

const deps = (ctx) => ({
  resource: 'https://ref.supabase.co/functions/v1/recipes-mcp',
  issuer: 'https://ref.supabase.co/auth/v1',
  connect: async (token) => (token === 'good' ? ctx : null),
});
const post = (body, token) => new Request('https://ref.supabase.co/functions/v1/recipes-mcp', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
});

test('no token or a bad one gets a 401 that says where to sign in', async () => {
  const { ctx } = world();
  for (const token of [null, 'bad']) {
    const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, token), deps(ctx));
    assert.equal(res.status, 401);
    assert.match(res.headers.get('WWW-Authenticate'), /recipes-mcp\/\.well-known\/oauth-protected-resource/);
  }
});

test('the metadata names the shared sign-in server, and a good token is answered', async () => {
  const { ctx } = world();
  const meta = await (await http.handle(new Request('https://ref.supabase.co/functions/v1/recipes-mcp/.well-known/oauth-protected-resource'), deps(ctx))).json();
  assert.deepEqual(meta.authorization_servers, ['https://ref.supabase.co/auth/v1']);
  const res = await http.handle(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'good'), deps(ctx));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result.tools.length, 9);
});

// ---- photos -----------------------------------------------------------------

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

/** A world where Aana may edit her own recipes, pictures come from `web`, and stored ones are kept. */
function photoWorld({ web = {}, editor = true } = {}) {
  const w = world({ rpcs: { is_editor: editor, can_edit: ({ owner }) => owner === ME } });
  const fetched = [];
  const stored = [];
  w.ctx.fetch = async (url) => {
    fetched.push(url);
    const page = web[url];
    if (!page) return new Response('not here', { status: 404 });
    return new Response(page.body ?? JPEG, { headers: { 'content-type': page.type ?? 'image/jpeg', ...(page.headers ?? {}) } });
  };
  w.ctx.photos = {
    async store(bytes, type) {
      stored.push({ bytes: [...bytes], type });
      return `https://x.supabase.co/storage/v1/object/public/recipe-images/new${stored.length}.${tools.PHOTO_TYPES[type]}`;
    },
  };
  return { ...w, fetched, stored };
}

test('photos: a picture from the web is downloaded, stored and added where it is put', async () => {
  const { ctx, tables, stored } = photoWorld({ web: { 'https://site.com/bread.png': { type: 'image/png; charset=binary' } } });
  const out = await run('set_recipe_photos', { id: 2, photos: ['https://site.com/bread.png', A] }, ctx);
  const added = 'https://x.supabase.co/storage/v1/object/public/recipe-images/new1.png';
  assert.deepEqual(out.photos, [added, A]);
  assert.equal(out.added, 1);
  assert.equal(out.removed, 0);
  assert.deepEqual(stored, [{ bytes: [...JPEG], type: 'image/png' }]);
  assert.deepEqual(tables.recipes.find((r) => r.id === 2).image_urls, [added, A]);
  assert.equal(out.link, 'https://recipes.cartergividen.com/recipe.html?id=2');
});

test('photos: removing and reordering download nothing', async () => {
  const { ctx, tables, fetched, stored } = photoWorld();
  tables.recipes.find((r) => r.id === 2).image_urls = [A, B];
  assert.deepEqual((await run('set_recipe_photos', { id: 2, photos: [B, A] }, ctx)).photos, [B, A]);
  const out = await run('set_recipe_photos', { id: 2, photos: [B] }, ctx);
  assert.deepEqual(out.photos, [B]);
  assert.equal(out.removed, 1);
  assert.deepEqual((await run('set_recipe_photos', { id: 2, photos: [] }, ctx)).photos, []);
  assert.deepEqual(fetched, []);
  assert.deepEqual(stored, []);
});

test("photos: someone who can't edit the recipe is refused before anything is downloaded", async () => {
  const theirs = photoWorld({ web: { 'https://site.com/a.jpg': {} } });
  await assert.rejects(run('set_recipe_photos', { id: 3, photos: ['https://site.com/a.jpg'] }, theirs.ctx), /can't change that recipe/);
  assert.deepEqual(theirs.fetched, []);
  const notEditor = photoWorld({ web: { 'https://site.com/a.jpg': {} }, editor: false });
  await assert.rejects(run('set_recipe_photos', { id: 2, photos: ['https://site.com/a.jpg'] }, notEditor.ctx), /can't change that recipe/);
  assert.deepEqual(notEditor.fetched, []);
  await assert.rejects(run('set_recipe_photos', { id: 99, photos: [] }, theirs.ctx), /No recipe 99/);
});

test('photos: only real pictures of a sensible size, from web addresses, are taken', async () => {
  const big = tools.MAX_PHOTO_BYTES + 1;
  const { ctx, tables, stored } = photoWorld({
    web: {
      'https://site.com/page': { type: 'text/html', body: '<html>' },
      'https://site.com/logo.svg': { type: 'image/svg+xml', body: '<svg/>' },
      'https://site.com/huge.jpg': { headers: { 'content-length': String(big) } },
      'https://site.com/endless.jpg': { body: new Uint8Array(big) },
    },
  });
  const tries = [
    ['https://site.com/page', /isn't a JPEG, PNG, WebP or GIF/],
    ['https://site.com/logo.svg', /isn't a JPEG, PNG, WebP or GIF/],
    ['https://site.com/huge.jpg', /over 10 MB/],
    ['https://site.com/endless.jpg', /over 10 MB/],
    ['https://site.com/gone.jpg', /answered 404/],
    ['file:///etc/passwd', /must be an http\(s\) web address/],
    ['not a link', /isn't a web address/],
  ];
  for (const [address, why] of tries) {
    await assert.rejects(run('set_recipe_photos', { id: 2, photos: [A, address] }, ctx), why, address);
  }
  assert.deepEqual(stored, []);
  assert.deepEqual(tables.recipes.find((r) => r.id === 2).image_urls, [A], 'left as it was');
  await assert.rejects(run('set_recipe_photos', { id: 2, photos: 'x' }, ctx), /must be a list/);
  await assert.rejects(run('set_recipe_photos', { id: 2, photos: Array.from({ length: 21 }, (_, i) => `${A}?${i}`) }, ctx), /at most 20/);
});

test('photos: the same address twice is one photo', async () => {
  const { ctx } = photoWorld();
  assert.deepEqual((await run('set_recipe_photos', { id: 2, photos: [A, ` ${A} `, ''] }, ctx)).photos, [A]);
});

// ---- servings and nutrition -------------------------------------------------

test('servings: changing them shares the nutrition out over the new count', async () => {
  const { ctx, tables } = world();
  Object.assign(tables.recipes.find((r) => r.id === 2), {
    servings: '3', servings_count: 3, calories: 136, protein_g: 3.8, carbs_g: 11.6, fat_g: 9.8, fiber_g: 4.8, sodium_mg: 301,
  });
  const out = await run('update_recipe', { id: 2, servings: '6' }, ctx);
  const r = tables.recipes.find((x) => x.id === 2);
  assert.deepEqual(
    { servings: r.servings, servings_count: r.servings_count, calories: r.calories, protein_g: r.protein_g, carbs_g: r.carbs_g, fat_g: r.fat_g, fiber_g: r.fiber_g, sodium_mg: r.sodium_mg },
    { servings: '6', servings_count: 6, calories: 68, protein_g: 1.9, carbs_g: 5.8, fat_g: 4.9, fiber_g: 2.4, sodium_mg: 151 },
  );
  assert.deepEqual(out.nutrition, { per_serving: { calories: 68, protein_g: 1.9, carbs_g: 5.8, fat_g: 4.9, fiber_g: 2.4, sodium_mg: 151 }, servings_count: 6 });
  // Back again, from the count it now has.
  await run('update_recipe', { id: 2, servings: '3' }, ctx);
  assert.equal(tables.recipes.find((x) => x.id === 2).calories, 136);
});

test('servings: the count comes from the text as the site reads it, and only known numbers change', async () => {
  const { ctx, tables } = world();
  const r = tables.recipes.find((x) => x.id === 2);
  Object.assign(r, { servings: '4-6', servings_count: null, calories: 300, protein_g: null, carbs_g: null, fat_g: null, fiber_g: null, sodium_mg: null });
  await run('update_recipe', { id: 2, servings: '8 servings' }, ctx);
  assert.equal(r.servings_count, 8);
  assert.equal(r.calories, 150, 'from 4, the lower end of 4-6');
  assert.equal(r.protein_g, null);
  // Same count in other words: nothing to share out.
  assert.equal((await run('update_recipe', { id: 2, servings: '8' }, ctx)).nutrition, undefined);
  assert.equal(r.calories, 150);
  // No number to go by: left alone.
  await run('update_recipe', { id: 2, servings: 'a loaf' }, ctx);
  assert.equal(r.calories, 150);
  assert.equal(r.servings_count, 8);
  assert.deepEqual([tools.servingsCount('1 1/2'), tools.servingsCount('1/2'), tools.servingsCount('2,5'), tools.servingsCount('0')], [1.5, 0.5, 2.5, null]);
});

test('servings: with no nutrition yet only the count is kept; with new ingredients nothing is shared out', async () => {
  const { ctx, tables } = world();
  const r = tables.recipes.find((x) => x.id === 2);
  Object.assign(r, { servings: '4', servings_count: null, calories: null });
  const out = await run('update_recipe', { id: 2, servings: '2' }, ctx);
  assert.equal(r.servings_count, 2);
  assert.equal(out.nutrition, undefined);
  Object.assign(r, { servings: '4', servings_count: 4, calories: 400 });
  await run('update_recipe', { id: 2, servings: '8', ingredients: ['2 cups rice'] }, ctx);
  assert.equal(r.calories, 400, 'the old numbers are for the old ingredients; the site works them out again');
  assert.equal(r.needs_review, true);
});

test('servings: a count set on the site wins over the text; with no count to go from, the numbers are left', async () => {
  const { ctx, tables } = world();
  const r = tables.recipes.find((x) => x.id === 2);
  Object.assign(r, { servings: '4-6', servings_count: 5, calories: 200 });
  await run('update_recipe', { id: 2, servings: '10' }, ctx);
  assert.equal(r.calories, 100, 'from the 5 set on the site, not the 4 in the text');
  Object.assign(r, { servings: 'a loaf', servings_count: null, calories: 200 });
  await run('update_recipe', { id: 2, servings: '10' }, ctx);
  assert.equal(r.calories, 200);
  assert.equal(r.servings_count, 10);
});

// ---- working the recipe out after saving -------------------------------------

/** A world where lines are read as the site reads them and Calculate answers `answer`. */
function calcWorld(answer = { per_serving: { calories: 210 }, servings_count: 4, source: 'ingredients' }) {
  const w = world();
  const asked = [];
    w.ctx.calculate = async (recipe) => { asked.push(recipe); return typeof answer === 'function' ? answer(recipe) : answer; };
  return { ...w, asked };
}

test('adding reads the lines as the site does and works the nutrition out', async () => {
  const { ctx, db, asked } = calcWorld();
  const out = await run('create_recipe', { title: 'Lentil Soup', ingredients: ['1 cup lentils', '4 cups stock'], instructions: ['Simmer.'], servings: '4-6' }, ctx);
  const row = db.writes.find((w) => w.kind === 'insert').row;
  assert.deepEqual(row.ingredient_items, itemsForSave(['1 cup lentils', '4 cups stock']));
  assert.equal(row.ingredient_items[0].name, 'lentil');
  assert.deepEqual(asked, [{ id: out.added.id, title: 'Lentil Soup', ingredients: ['1 cup lentils', '4 cups stock'], servings_count: 4 }]);
  assert.deepEqual(out.nutrition, { status: 'worked out', per_serving: { calories: 210 }, servings_count: 4, source: 'ingredients' });
});

test('new lines are read again and worked out; other changes leave the numbers', async () => {
  const { ctx, tables, asked } = calcWorld();
  const r = tables.recipes.find((x) => x.id === 2);
  Object.assign(r, { servings_count: 8, calories: null });
  const out = await run('update_recipe', { id: 2, ingredients: ['3 bananas', '2 cups flour'] }, ctx);
  assert.deepEqual(r.ingredient_items, itemsForSave(['3 bananas', '2 cups flour']));
  assert.equal(asked.length, 1);
  assert.equal(asked[0].servings_count, 8, 'the count set on the site');
  assert.equal(out.nutrition.status, 'worked out');
  await run('update_recipe', { id: 2, notes: 'Use ripe ones' }, ctx);
  await run('update_recipe', { id: 2, title: 'Best Banana Bread' }, ctx);
  assert.equal(asked.length, 1);
});

test('a recipe that still has numbers, or no lines, is not worked out again', async () => {
  const { ctx, tables, asked } = calcWorld();
  // Numbers saved along with the lines are kept by the database, so nothing to do.
  tables.recipes.find((x) => x.id === 2).calories = 300;
  assert.equal((await run('update_recipe', { id: 2, ingredients: ['3 bananas'] }, ctx)).nutrition, undefined);
  assert.equal((await run('create_recipe', { title: 'Empty', ingredients: [], instructions: [] }, ctx)).nutrition, undefined);
  assert.deepEqual(asked, []);
});

test('when Calculate is slow or fails, the recipe is still saved and the result says so', async () => {
  const slow = calcWorld({ pending: true });
  const a = await run('create_recipe', { title: 'A', ingredients: ['1 egg'], instructions: [] }, slow.ctx);
  assert.match(a.nutrition.status, /being worked out/);
  assert.ok(a.added.id);
  const failing = calcWorld({ error: "it doesn't say how many servings it makes" });
  const b = await run('create_recipe', { title: 'B', ingredients: ['1 egg'], instructions: [] }, failing.ctx);
  assert.equal(b.nutrition.status, "couldn't be worked out: it doesn't say how many servings it makes");
});
