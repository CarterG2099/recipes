/**
 * Shared set-up for the browser tests that run against this checkout's docs/
 * rather than the live site. Pages are served from disk through request
 * routing and every Supabase call is faked, so no login or deployed function is
 * needed. Only the pinned supabase-js CDN script is fetched for real.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs');
const MEASURES = path.resolve(DOCS, '../tests/helpers/measures.js');
export const MEASURES_URL = 'https://plates.cartergividen.com/js/measures.js';
export const SAMPLE_IMAGE = path.resolve(DOCS, '../sample-photo.jpeg');
export const ORIGIN = 'https://recipes.test';
export const SUPABASE = 'https://hyxttezhchkihuubyprb.supabase.co';
export const LINK = 'https://sugarspunrun.com/meringue-cookie-recipe/';
export const EMAIL = 'editor@example.com';
export const PDF = { name: 'recipe.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

export const DRAFT = {
  title: 'Meringue Cookies Recipe',
  ingredients: ['3 large egg whites', '3/4 cup granulated sugar'],
  instructions: ['Preheat oven to 225F.', 'Whip the whites.'],
  tags: [], source_url: LINK,
};

export const EMPTY_DRAFT = {
  title: '', ingredients: [], instructions: [], tags: [], source_url: LINK,
  warning: "Couldn't find a structured recipe on that page. You may need to enter the details manually.",
};

export const SAVED = {
  id: 31, title: 'Meringue Cookies', description: null, ingredients: [], instructions: [],
  prep_time_minutes: null, cook_time_minutes: null, servings: null, tags: [],
  source_url: LINK, created_by: EMAIL, image_urls: [], notes: null, is_favorite: false, needs_review: false,
  servings_count: null, calories: null, protein_g: null, carbs_g: null, fat_g: null,
  fiber_g: null, sodium_mg: null, nutrition_source: null, created_at: '2026-01-01T00:00:00Z',
};

function fakeJwt() {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', email: EMAIL, role: 'authenticated', exp: 4102444800 })}.sig`;
}

// An option may be a value, or a function of the request body that returns one.
const pick = (v, arg) => (typeof v === 'function' ? v(arg) : v);

/**
 * Serve docs/, fake Supabase as a signed-in editor, and record what the page sent.
 *   draft      — what both readers return (or (body) => draft)
 *   urlError   — import-url fails with this message (or (body) => message|null)
 *   photoError — import-photo fails with this message (or (body) => message|null)
 *   recipes    — rows for the browse list and for ?id= lookups (SAVED is id 31)
 *   admin      — whether the signed-in editor is an admin (admins may edit anything)
 *   estimate   — what estimate-nutrition returns (or (body) => reply); an `error` key fails it
 *                'drop' loses the connection before the reply, as when the page is left
 *   prices     — the starting price list; kept in memory and changed by the page's writes
 *   notes      — kitchen_notes rows; kept in memory and changed by the page's writes
 *   receipt    — what read-receipt reads (or (body) => reply); an `error` key fails it
 *   editors    — the allowlist rows the Admin page sees; editor_name() reads their display_name
 *   signedOut  — no session at all, as for a visitor who isn't logged in
 *   household  — emails in the signed-in editor's household, their own included
 *   updated    — (id, body) => the row a recipe update sends back; omit for no reply
 *   priceBook  — what recipe_prices() says of the recipe's price book: 'own' (the
 *                prices above, yours to change), 'other' (the prices above, someone
 *                else's) or 'none' (not yours to see)
 *   measures   — false to fail loading Plates' measures.js (otherwise the copy in tests/helpers)
 *   learned    — the weights lookup-usda's reference mode returns (ingredient_measures rows),
 *                or 'fail' for it to fail
 *   cookbooks  — the starting cookbooks rows; kept in memory and changed by the page's writes
 *   bookFiles  — { file_path: bytes } already in the cookbooks bucket; uploads are added
 *   chunks     — the cookbook_chunks rows already queued; the page's inserts are added
 *   chunkError — a message to fail the next chunk insert with
 *   uploadFails — (name) => true to fail uploading that file to the cookbooks bucket
 *   list       — the shopping list to start with: { recipes: [{ id, recipe_id, times }],
 *                items: [{ item, name, checked }] }; kept in memory and changed by the
 *                page's writes (calls.listWrites has each one)
 *   plates     — { member, runs }: whether plates.is_member() says yes, and the open
 *                cooks plates.cook_runs has; saves land in calls.cookWrites
 */
export async function setUp(page, {
  draft = DRAFT, urlError = null, photoError = null, recipes = [SAVED], admin = true, estimate = null,
  prices = [], receipt = null, editors = [], signedOut = false, household = [], updated = null,
  priceBook = 'own', measures = true, learned = [], cookbooks = [], bookFiles = {}, chunks = [], chunkError = null,
  uploadFails = () => false, list = { recipes: [], items: [] }, plates = { member: false, runs: [] },
  lookup = null, notes = [],
} = {}) {
  const calls = {
    imports: [], photoReads: [], uploads: [], inserts: [], updates: [], estimates: [],
    receiptReads: [], priceWrites: [], receiptWrites: [], nameLookups: [], editorWrites: [], recipeReads: [],
    bookUploads: [], bookDownloads: [], bookRemovals: [], cookbookWrites: [], chunkInserts: [], bookReads: [],
    listWrites: [], cookWrites: [], noteWrites: [],
  };
  const db = {
    prices: prices.map((p) => ({ ...p })), receipts: [], nextId: 1000, notes: notes.map((n) => ({ ...n })),
    cookbooks: cookbooks.map((b) => ({ ...b })), bookFiles: { ...bookFiles }, chunks: chunks.map((c) => ({ ...c })),
    chunkError,
    listRecipes: (list.recipes || []).map((r) => ({ ...r })), listItems: (list.items || []).map((i) => ({ checked: false, name: null, ...i })),
    listStores: (list.stores || []).map((name, i) => ({ id: 500 + i, name, position: 0 })),
    listFoods: (list.foods || []).map((f) => ({ store: null, usually_have: false, ...f })),
  };
  const user = { id: 'u1', email: EMAIL, aud: 'authenticated', role: 'authenticated' };
  const session = {
    access_token: fakeJwt(), refresh_token: 'r', token_type: 'bearer',
    expires_in: 3600, expires_at: 4102444800, user,
  };
  if (!signedOut) {
    await page.addInitScript(([s]) => {
      localStorage.setItem('sb-hyxttezhchkihuubyprb-auth-token', s);
    }, [JSON.stringify(session)]);
  }

  await page.route(`${ORIGIN}/**`, async (route) => {
    let p = new URL(route.request().url()).pathname;
    if (p === '/') p = '/index.html';
    try {
      const body = await readFile(path.join(DOCS, p));
      await route.fulfill({ body, contentType: TYPES[path.extname(p)] || 'application/octet-stream' });
    } catch {
      await route.fulfill({ status: 404, body: '' });
    }
  });

  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': '*',
    'access-control-allow-methods': '*',
  };

  await page.route(MEASURES_URL, async (route) => {
    if (!measures) return route.fulfill({ status: 404, headers: cors, body: '' });
    return route.fulfill({ headers: cors, contentType: 'text/javascript', body: await readFile(MEASURES) });
  });
  const json = (route, body, status = 200) =>
    route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  await page.route(`${SUPABASE}/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors, body: '' });
    const { pathname, searchParams } = new URL(req.url());

    if (pathname === '/rest/v1/rpc/is_editor') return json(route, true);
    if (req.headers()['accept-profile'] === 'plates' || req.headers()['content-profile'] === 'plates') {
      if (pathname === '/rest/v1/rpc/is_member') return json(route, !!plates.member);
      if (pathname === '/rest/v1/cook_runs' && req.method() === 'GET') return json(route, plates.runs || []);
      if (pathname === '/rest/v1/cook_runs' && req.method() === 'POST') {
        calls.cookWrites.push(req.postDataJSON());
        return json(route, null, 201);
      }
    }
    if (pathname === '/rest/v1/rpc/is_admin') return json(route, admin);
    if (pathname === '/functions/v1/estimate-nutrition') {
      const body = req.postDataJSON();
      calls.estimates.push(body);
      const reply = await pick(estimate, body);
      if (reply === 'drop') return route.abort('failed');
      if (reply?.error) return json(route, reply, 502);
      return json(route, reply);
    }
    if (pathname === '/rest/v1/rpc/my_household') return json(route, household);
    if (pathname === '/rest/v1/rpc/my_price_lookup') return json(route, lookup);
    if (pathname === '/functions/v1/lookup-usda' && req.postDataJSON()?.mode === 'reference') {
      if (learned === 'fail') return json(route, { error: 'down' }, 502);
      return json(route, { nutrition: [], measures: learned, products: [] });
    }
    if (pathname === '/rest/v1/rpc/recipe_prices') {
      if (priceBook === 'none') return json(route, null);
      return json(route, { own: priceBook === 'own', prices: [...db.prices].sort((a, b) => a.name.localeCompare(b.name)) });
    }
    if (pathname === '/rest/v1/rpc/editor_name') {
      const { who } = req.postDataJSON();
      calls.nameLookups.push(who);
      const row = editors.find((e) => e.email.toLowerCase() === who.toLowerCase());
      return json(route, row?.display_name?.trim() || who);
    }
    if (pathname === '/rest/v1/allowed_emails') {
      if (req.method() === 'PATCH') {
        calls.editorWrites.push({ email: searchParams.get('email'), ...req.postDataJSON() });
        return json(route, null, 204);
      }
      return json(route, editors);
    }
    if (pathname === '/auth/v1/user') return json(route, user);
    if (pathname === '/functions/v1/import-url') {
      const body = req.postDataJSON();
      calls.imports.push(body);
      const err = pick(urlError, body);
      if (err) return json(route, { error: err }, 502);
      return json(route, pick(draft, body));
    }
    if (pathname === '/rest/v1/cookbook_chunks') {
      const bookIs = (searchParams.get('cookbook_id') || '').replace(/^eq\./, '');
      if (req.method() === 'HEAD') {
        const n = db.chunks.filter((c) => c.cookbook_id === bookIs).length;
        return route.fulfill({ status: 200, headers: { ...cors, 'access-control-expose-headers': 'content-range', 'content-range': `*/${n}` }, body: '' });
      }
      if (req.method() === 'GET') {
        const rows = db.chunks.filter((c) => c.cookbook_id === bookIs).sort((a, b) => b.to_page - a.to_page);
        return json(route, rows.slice(0, 1).map((c) => ({ to_page: c.to_page })));
      }
      if (req.method() === 'POST') {
        if (db.chunkError) {
          const message = db.chunkError;
          db.chunkError = null;
          return json(route, { message }, 500);
        }
        const row = req.postDataJSON();
        calls.chunkInserts.push(row);
        db.chunks.push(row);
        return json(route, null, 201);
      }
    }
    if (pathname === '/rest/v1/cookbooks') {
      const idIs = (searchParams.get('id') || '').replace(/^eq\./, '');
      if (req.method() === 'GET') {
        if (idIs) {
          calls.bookReads.push(idIs);
          return json(route, db.cookbooks.find((b) => b.id === idIs) ?? null);
        }
        return json(route, [...db.cookbooks].sort((a, b) => a.title.localeCompare(b.title)));
      }
      if (req.method() === 'POST') {
        const row = { read_through: 0, recipes: [], skipped: [], created_at: new Date().toISOString(), ...req.postDataJSON() };
        calls.cookbookWrites.push({ insert: req.postDataJSON() });
        db.cookbooks.push(row);
        return json(route, null, 201);
      }
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        calls.cookbookWrites.push({ update: idIs, ...body });
        Object.assign(db.cookbooks.find((b) => b.id === idIs) || {}, body);
        return json(route, null, 204);
      }
      if (req.method() === 'DELETE') {
        calls.cookbookWrites.push({ delete: idIs });
        db.cookbooks = db.cookbooks.filter((b) => b.id !== idIs);
        return json(route, null, 204);
      }
    }
    if (pathname === '/storage/v1/object/sign/cookbooks' && req.method() === 'POST') {
      const { paths } = req.postDataJSON();
      return json(route, paths.map((p) => ({ path: p, signedURL: `/object/sign/cookbooks/${p}?token=t`, error: null })));
    }
    if (pathname.startsWith('/storage/v1/object/sign/cookbooks/')) {
      const name = pathname.replace('/storage/v1/object/sign/cookbooks/', '');
      return json(route, { signedURL: `/object/sign/cookbooks/${name}?token=t` });
    }
    if (pathname === '/storage/v1/object/cookbooks' && req.method() === 'DELETE') {
      const { prefixes } = req.postDataJSON();
      calls.bookRemovals.push(...prefixes);
      for (const p of prefixes) delete db.bookFiles[p];
      return json(route, []);
    }
    if (pathname.startsWith('/storage/v1/object/cookbooks/')) {
      const name = pathname.replace('/storage/v1/object/cookbooks/', '');
      if (req.method() === 'POST') {
        if (uploadFails(name)) return json(route, { statusCode: '500', error: 'Internal', message: 'storage is down' }, 500);
        const bytes = req.postDataBuffer();
        calls.bookUploads.push({ name, type: req.headers()['content-type'], size: bytes.length, upsert: req.headers()['x-upsert'] === 'true' });
        db.bookFiles[name] = bytes;
        return json(route, { Key: `cookbooks/${name}` });
      }
      calls.bookDownloads.push(name);
      if (!db.bookFiles[name]) return json(route, { error: 'not found' }, 404);
      return route.fulfill({ headers: { ...cors, 'content-type': 'application/pdf' }, body: Buffer.from(db.bookFiles[name]) });
    }
    if (pathname === '/functions/v1/import-photo') {
      const body = req.postDataJSON();
      calls.photoReads.push(body);
      const err = pick(photoError, body);
      if (err) return json(route, { error: err }, 502);
      return json(route, pick(draft, body));
    }
    if (pathname === '/functions/v1/read-receipt') {
      const body = req.postDataJSON();
      calls.receiptReads.push(body);
      const reply = pick(receipt, body);
      if (reply?.error) return json(route, reply, 502);
      const saved = { id: db.nextId++, store: 'Walmart', status: 'review', created_at: new Date().toISOString(), ...reply };
      db.receipts.unshift(saved);
      return json(route, saved);
    }
    if (pathname === '/rest/v1/prices') {
      const id = Number((searchParams.get('id') || '').replace('eq.', ''));
      if (req.method() === 'GET') {
        // Only the columns asked for, as PostgREST does, so a page that forgets one sees it missing.
        const cols = (searchParams.get('select') || '*').split(',').map((c) => c.trim());
        const pick = (r) => (cols.includes('*') ? r : Object.fromEntries(cols.filter((c) => c in r).map((c) => [c, r[c]])));
        return json(route, [...db.prices].sort((a, b) => a.name.localeCompare(b.name)).map(pick));
      }
      if (req.method() === 'POST') {
        const rows = [].concat(req.postDataJSON()).map((r) => ({ id: db.nextId++, ...r }));
        calls.priceWrites.push({ insert: rows });
        db.prices.push(...rows);
        return json(route, rows, 201);
      }
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        const idIs = searchParams.get('id') || '';
        const keyIs = searchParams.get('ingredient_key');
        if (keyIs == null && idIs.startsWith('eq.')) calls.priceWrites.push({ update: id, ...body });
        else calls.priceWrites.push({ where: Object.fromEntries(searchParams), ...body });
        const hit = (p) => (!idIs || (idIs.startsWith('eq.') ? p.id === Number(idIs.slice(3)) : p.id !== Number(idIs.slice(4))))
          && (keyIs == null || p.ingredient_key === keyIs.replace(/^eq\./, ''));
        db.prices.filter(hit).forEach((p) => Object.assign(p, body));
        return json(route, null, 204);
      }
      if (req.method() === 'DELETE') {
        calls.priceWrites.push({ delete: id });
        db.prices = db.prices.filter((p) => p.id !== id);
        return json(route, null, 204);
      }
    }
    if (pathname === '/rest/v1/receipts') {
      if (req.method() === 'GET') {
        const status = (searchParams.get('status') || '').replace('eq.', '');
        return json(route, db.receipts.filter((r) => !status || r.status === status));
      }
      if (req.method() === 'PATCH') {
        const id = Number((searchParams.get('id') || '').replace('eq.', ''));
        const body = req.postDataJSON();
        calls.receiptWrites.push({ id, ...body });
        Object.assign(db.receipts.find((r) => r.id === id) || {}, body);
        return json(route, null, 204);
      }
    }
    if (pathname.startsWith('/storage/v1/object/recipe-images/')) {
      calls.uploads.push(pathname);
      return json(route, { Key: pathname.replace('/storage/v1/object/', '') });
    }
    if (pathname === '/rest/v1/kitchen_notes') {
      const id = searchParams.get('id')?.replace(/^eq\./, '');
      if (req.method() === 'GET') {
        return json(route, [...db.notes].sort((a, b) => a.position - b.position || a.id - b.id));
      }
      if (req.method() === 'POST') {
        const row = req.postDataJSON();
        calls.noteWrites.push({ insert: row });
        db.notes.push({ id: db.nextId++, ...row });
        return json(route, null, 201);
      }
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        calls.noteWrites.push({ update: body, id: Number(id) });
        Object.assign(db.notes.find((n) => String(n.id) === id) || {}, body);
        return json(route, null, 204);
      }
      if (req.method() === 'DELETE') {
        calls.noteWrites.push({ delete: Number(id) });
        db.notes = db.notes.filter((n) => String(n.id) !== id);
        return json(route, null, 204);
      }
    }
    const LIST_TABLES = {
      '/rest/v1/shopping_list_recipes': ['recipes', 'recipe_id', 'listRecipes'],
      '/rest/v1/shopping_list_items': ['items', 'item', 'listItems'],
      '/rest/v1/shopping_stores': ['stores', 'name', 'listStores'],
      '/rest/v1/shopping_foods': ['foods', 'food', 'listFoods'],
    };
    if (LIST_TABLES[pathname]) {
      const [table, key, rows] = LIST_TABLES[pathname];
      const recipesTable = table === 'recipes';
      const where = Object.fromEntries([...searchParams].filter(([k]) => !['select', 'on_conflict', 'order'].includes(k)));
      const matches = (r) => Object.entries(where).every(([k, v]) => {
        const [op, val] = [v.slice(0, v.indexOf('.')), v.slice(v.indexOf('.') + 1)];
        if (op === 'eq') return String(r[k]) === val;
        if (op === 'neq') return String(r[k]) !== val;
        if (op === 'gt') return Number(r[k]) > Number(val);
        if (op === 'like') return new RegExp(`^${val.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*')}$`).test(String(r[k]));
        return true;
      });
      if (req.method() === 'GET') {
        const out = db[rows].filter(matches);
        if (table === 'stores' && /position/.test(searchParams.get('order') || '')) out.sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.id - b.id);
        return json(route, out);
      }
      if (req.method() === 'POST') {
        const body = [].concat(req.postDataJSON());
        for (const row of body) {
          calls.listWrites.push({ table, upsert: row });
          const had = db[rows].find((r) => String(r[key]) === String(row[key]));
          if (had) Object.assign(had, row);
          else if (table === 'foods') db[rows].push({ store: null, usually_have: false, ...row });
          else if (table === 'stores') db[rows].push({ id: db.nextId++, ...row });
          else db[rows].push({ id: db.nextId++, checked: false, name: null, times: 1, ...row });
        }
        return json(route, null, 201);
      }
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        calls.listWrites.push({ table, update: body, where });
        db[rows].filter(matches).forEach((r) => Object.assign(r, body));
        return json(route, null, 204);
      }
      if (req.method() === 'DELETE') {
        calls.listWrites.push({ table, delete: where });
        db[rows] = db[rows].filter((r) => !matches(r));
        return json(route, null, 204);
      }
    }
    if (pathname === '/rest/v1/recipes') {
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        calls.inserts.push(body);
        return json(route, { id: 99 + calls.inserts.length - 1, title: body.title }, 201);
      }
      if (req.method() === 'PATCH') {
        const body = req.postDataJSON();
        calls.updates.push({ id: searchParams.get('id'), body });
        if (updated) return json(route, updated(Number(searchParams.get('id').replace('eq.', '')), body));
        return json(route, null, 204);
      }
      const id = searchParams.get('id');
      calls.recipeReads.push(id);
      if (id?.startsWith('in.(')) {
        const ids = id.slice(4, -1).split(',');
        return json(route, recipes.filter((r) => ids.includes(String(r.id))));
      }
      if (id) return json(route, recipes.find((r) => `eq.${r.id}` === id) ?? null);
      // The Add page's "Waiting for you": your own that still need review.
      if (searchParams.get('needs_review') === 'eq.true') {
        const by = (searchParams.get('created_by') || '').replace(/^eq\./, '');
        return json(route, recipes.filter((r) => r.needs_review && (!by || r.created_by === by)));
      }
      return json(route, recipes);
    }
    return json(route, {});
  });

  // The fake database too, so a test can play the server's part (read-cookbooks).
  Object.defineProperty(calls, 'db', { value: db });
  return calls;
}
