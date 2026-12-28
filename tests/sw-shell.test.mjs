import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

// The service worker saves this list for offline use; a page or module left
// off it fails to open with no connection, which nothing else would show.
const sw = readFileSync('docs/sw.js', 'utf8');
const start = sw.indexOf('const SHELL');
const listed = [...sw.slice(start, sw.indexOf('];', start)).matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('sw SHELL: every page that runs the app is kept offline', () => {
  const pages = readdirSync('docs').filter((f) => f.endsWith('.html'))
    .filter((f) => readFileSync(`docs/${f}`, 'utf8').includes('src="/js/app.js"'))
    .map((f) => `/${f}`);
  assert.ok(pages.includes('/notes.html'));
  assert.deepEqual(pages.filter((p) => !listed.includes(p)), []);
});

test('sw SHELL: every module is kept offline', () => {
  const modules = [
    ...readdirSync('docs/js').filter((f) => f.endsWith('.js')).map((f) => `/js/${f}`),
    ...readdirSync('docs/js/pages').filter((f) => f.endsWith('.js')).map((f) => `/js/pages/${f}`),
  ];
  assert.deepEqual(modules.filter((m) => !listed.includes(m)), []);
});
