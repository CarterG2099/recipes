/**
 * plates-connect.html is the Allow/Deny page for Plates' Claude connector.
 * Supabase only answers it from the shared project's Site URL, this site, so
 * it lives here while its look and logic load from Plates. Its own policy has
 * to let each of those in, or the page is blank.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../docs/plates-connect.html', import.meta.url), 'utf8');
const csp = Object.fromEntries(html.match(/Content-Security-Policy" content="([^"]+)"/)[1]
  .split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
const matches = (source, url) => source.startsWith('https://*.')
  ? new URL(url).hostname.endsWith(source.slice('https://*'.length))
  : url.startsWith(source);
const allows = (directive, url) => (csp[directive] ?? csp['default-src']).some((s) => matches(s, url));

test('Plates\' scripts, styles and icon load under the page\'s own policy', () => {
  const scripts = [...html.matchAll(/(?:src="|from ')(https:[^"']+)/g)].map((m) => m[1]);
  const styles = [...html.matchAll(/rel="stylesheet" href="([^"]+)"/g)].map((m) => m[1]);
  const icon = html.match(/rel="icon" href="([^"]+)"/)[1];
  assert.ok(scripts.some((u) => u === 'https://plates.cartergividen.com/js/connect.js'));
  assert.equal(styles.length, 3);
  for (const u of scripts) assert.ok(allows('script-src', u), u);
  for (const u of styles) assert.ok(allows('style-src', u), u);
  assert.ok(allows('img-src', icon), icon);
  assert.ok(allows('connect-src', 'https://hyxttezhchkihuubyprb.supabase.co/auth/v1/oauth/authorizations/x'));
});

test('every stage Plates\' connect.js can return has a section to show', () => {
  for (const stage of ['loading', 'ask', 'signin', 'refused', 'expired', 'missing', 'leaving']) {
    assert.match(html, new RegExp(`data-stage="${stage}"`), stage);
  }
  assert.match(html, /<button[^>]*data-allow/);
  assert.match(html, /<button[^>]*data-deny/);
});
