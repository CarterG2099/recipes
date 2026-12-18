import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities } from '../supabase/functions/import-url/entities.js';
import { fetchPage, PageError, BROWSER_HEADERS, archiveUrl, archivedPage, geminiReadsPage } from '../supabase/functions/import-url/page.js';

test('decodeEntities: &nbsp; becomes a plain space and doubled spaces collapse', () => {
  assert.equal(
    decodeEntities('Stir in vanilla extract.&nbsp; If using food coloring, add it now.'),
    'Stir in vanilla extract. If using food coloring, add it now.',
  );
  assert.equal(decodeEntities('1&#160;cup sugar'), '1 cup sugar');
  assert.equal(decodeEntities('1 cup'), '1 cup');
});

test('decodeEntities: common named entities', () => {
  assert.equal(decodeEntities('Salt &amp; pepper'), 'Salt & pepper');
  assert.equal(decodeEntities('&quot;soft peaks&quot;'), '"soft peaks"');
  assert.equal(decodeEntities('Bake at 350&deg;F'), 'Bake at 350°F');
  assert.equal(decodeEntities('&frac12; cup'), '½ cup');
  assert.equal(decodeEntities('Mom&rsquo;s'), 'Mom’s');
});

test('decodeEntities: decimal and hex numeric entities', () => {
  assert.equal(decodeEntities('Mom&#39;s'), "Mom's");
  assert.equal(decodeEntities('Mom&#x27;s'), "Mom's");
  assert.equal(decodeEntities('Mom&#X27;s'), "Mom's");
});

test('decodeEntities: double-encoded entities are fully decoded', () => {
  assert.equal(decodeEntities('vanilla.&amp;nbsp; Then'), 'vanilla. Then');
  assert.equal(decodeEntities('Salt &amp;amp; pepper'), 'Salt & pepper');
});

test('decodeEntities: leaves unknown entities and plain ampersands alone', () => {
  assert.equal(decodeEntities('&bogus; stays'), '&bogus; stays');
  assert.equal(decodeEntities('&constructor; stays'), '&constructor; stays');
  assert.equal(decodeEntities('Salt & pepper'), 'Salt & pepper');
  assert.equal(decodeEntities('&#xZZ; stays'), '&#xZZ; stays');
});

test('decodeEntities: trims', () => {
  assert.equal(decodeEntities('  Whisk  '), 'Whisk');
  assert.equal(decodeEntities('&nbsp;Whisk&nbsp;'), 'Whisk');
});

// ---- fetching the page ----------------------------------------------------------

test('fetchPage asks as a browser would, not as an importer', async () => {
  let asked;
  const html = await fetchPage('https://example.com/granola/', {
    fetch: async (url, init) => { asked = { url, init }; return { ok: true, status: 200, text: async () => '<html>' }; },
  });
  assert.equal(html, '<html>');
  assert.equal(asked.url, 'https://example.com/granola/');
  assert.equal(asked.init.redirect, 'follow');
  assert.equal(asked.init.headers, BROWSER_HEADERS);
  assert.match(BROWSER_HEADERS['User-Agent'], /^Mozilla\/5\.0 \(.+\) .*Chrome\/\d+/);
  assert.doesNotMatch(BROWSER_HEADERS['User-Agent'], /importer|recipes\.cartergividen/i);
  assert.match(BROWSER_HEADERS.Accept, /text\/html/);
  assert.ok(BROWSER_HEADERS['Accept-Language']);
});

test('fetchPage says what the site did when it refuses or never answers', async () => {
  await assert.rejects(fetchPage('https://example.com/', { fetch: async () => ({ ok: false, status: 403 }) }),
    (e) => e instanceof PageError && e.status === 403 && /answered 403/.test(e.message));
  await assert.rejects(fetchPage('https://example.com/', { fetch: async () => { throw new TypeError('dns'); } }),
    (e) => e instanceof PageError && e.status === 0 && /no answer \(TypeError\)/.test(e.message));
});

test('the archive is asked for its latest copy as the site sent it', async () => {
  assert.equal(archiveUrl('https://cookieandkate.com/healthy-granola-recipe/'),
    'https://web.archive.org/web/2id_/https://cookieandkate.com/healthy-granola-recipe/');
  let asked;
  const html = await archivedPage('https://example.com/a/', { fetch: async (url, init) => { asked = { url, init }; return { ok: true, status: 200, text: async () => '<html>' }; } });
  assert.equal(html, '<html>');
  assert.equal(asked.url, 'https://web.archive.org/web/2id_/https://example.com/a/');
  await assert.rejects(archivedPage('https://example.com/a/', { fetch: async () => ({ ok: false, status: 404 }) }), { status: 404 });
});

// ---- Gemini opening the page --------------------------------------------------

const PAGE = 'https://example.com/granola/';
const RECIPE = { title: 'Healthy Granola', ingredients: ['4 cups rolled oats', ' ', 'For the topping:'], instructions: ['Bake.'], prep_time_minutes: 10, cook_time_minutes: 2.5, servings: 8 };
const geminiSays = (text, status = 'URL_RETRIEVAL_STATUS_SUCCESS') => ({
  ok: true, status: 200,
  json: async () => ({ candidates: [{ content: { parts: [{ text }] }, urlContextMetadata: { urlMetadata: [{ retrievedUrl: PAGE, urlRetrievalStatus: status }] } }] }),
});
function geminiFetch(...replies) {
  const asked = [];
  return { asked, fetch: async (url, init) => { asked.push({ url, body: JSON.parse(init.body), headers: init.headers }); const r = replies.shift(); if (r instanceof Error) throw r; return r; } };
}
const read = (f, models = ['a', 'b']) => geminiReadsPage(PAGE, { apiKey: 'k', models, fetch: f.fetch });

test('Gemini is asked to open the page itself, and its reading becomes a draft', async () => {
  const f = geminiFetch(geminiSays('```json\n' + JSON.stringify(RECIPE) + '\n```'));
  assert.deepEqual(await read(f), {
    title: 'Healthy Granola', ingredients: ['4 cups rolled oats', 'For the topping:'], instructions: ['Bake.'],
    prep_time_minutes: 10, cook_time_minutes: null, servings: '8',
  });
  assert.deepEqual(f.asked[0].body.tools, [{ url_context: {} }]);
  assert.ok(f.asked[0].body.contents[0].parts[0].text.includes(PAGE));
  assert.equal(f.asked[0].headers['x-goog-api-key'], 'k');
  assert.doesNotMatch(f.asked[0].url, /key=/);
});

test("a reading of a page Gemini didn't open is never used, nor an empty one", async () => {
  for (const status of ['URL_RETRIEVAL_STATUS_ERROR', 'URL_RETRIEVAL_STATUS_UNSAFE', '']) {
    assert.equal(await read(geminiFetch(geminiSays(JSON.stringify(RECIPE), status))), null, status);
  }
  const noMeta = { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(RECIPE) }] } }] }) };
  assert.equal(await read(geminiFetch(noMeta)), null);
  assert.equal(await read(geminiFetch(geminiSays('{"title":"","ingredients":[],"instructions":[]}'))), null);
  assert.equal(await read(geminiFetch(geminiSays('Sorry, I could not open it.'))), null);
});

test('a busy model hands over to the next; other trouble gives up', async () => {
  const f = geminiFetch({ ok: false, status: 429 }, geminiSays(JSON.stringify(RECIPE)));
  assert.equal((await read(f)).title, 'Healthy Granola');
  assert.deepEqual(f.asked.map((a) => a.url.match(/models\/(.):/)[1]), ['a', 'b']);
  assert.equal(await read(geminiFetch(new Error('timeout'), { ok: false, status: 503 })), null);
  const bad = geminiFetch({ ok: false, status: 400 }, geminiSays(JSON.stringify(RECIPE)));
  assert.equal(await read(bad), null);
  assert.equal(bad.asked.length, 1);
});
