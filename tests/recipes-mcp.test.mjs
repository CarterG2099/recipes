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

const tools = await import('../supabase/functions/recipes-mcp/tools.ts');
const mcp = await import('../supabase/functions/recipes-mcp/mcp.ts');
const http = await import('../supabase/functions/recipes-mcp/http.ts');

const ME = 'aana@example.com';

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
      recipe(2, { title: 'Banana Bread', tags: ['baking'], notes: 'Use very ripe bananas' }),
      recipe(3, { title: 'Chicken Tacos', tags: ['dinner', 'chicken'], created_by: 'mom@example.com' }),
    ],
  };
  // Aana edits her own; Mom's recipes are another household's.
  const db = fakeDb(tables, {
    canWrite: (_t, kind, row) => kind === 'insert' ? row.created_by === ME : row.created_by === ME,
    ...extra,
  });
  return { tables, db, ctx: { db, me: ME } };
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
  await assert.rejects(run('get_recipe', { id: 99 }, ctx), /No recipe 99/);
  await assert.rejects(run('get_recipe', { id: 'two' }, ctx), tools.Refusal);
});

// ---- adding -----------------------------------------------------------------

test('adding stamps the person, marks it for review, and leaves the shopping list to the site', async () => {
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
  assert.equal(row.ingredient_items, null);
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

test('new ingredients clear the stored readings and mark it for review', async () => {
  const { ctx, tables } = world();
  await run('update_recipe', { id: 2, ingredients: ['3 bananas', '2 cups flour'] }, ctx);
  const r = tables.recipes.find((x) => x.id === 2);
  assert.deepEqual(r.ingredients, ['3 bananas', '2 cups flour']);
  assert.equal(r.ingredient_items, null);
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

test('nothing can delete, and the writes say so', () => {
  assert.deepEqual(tools.TOOLS.map((t) => t.name),
    ['search_recipes', 'list_tags', 'get_recipe', 'create_recipe', 'update_recipe']);
  for (const t of tools.TOOLS) {
    assert.equal(t.annotations.readOnlyHint, !['create_recipe', 'update_recipe'].includes(t.name), t.name);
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
  assert.equal(list.result.tools.length, 5);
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
  assert.equal((await res.json()).result.tools.length, 5);
});
