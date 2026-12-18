import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeEntities } from '../supabase/functions/import-url/entities.js';
import { fetchPage, PageError, BROWSER_HEADERS } from '../supabase/functions/import-url/page.js';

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
