/**
 * The service worker must hand the page the files the server has now, not the
 * browser's saved copies. GitHub Pages lets browsers reuse files for 10
 * minutes; a page that got a new browse.js with an old cooking.js after a
 * deploy failed its import and loaded nothing.
 *
 * Runs its own small server for docs/ that sends Pages' caching header, so a
 * "deploy" can be faked by changing what it serves for one file.
 */
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

let server;
let origin;
const overrides = new Map();   // path -> body served in place of the file on disk

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    let p = new URL(req.url, 'http://x').pathname;
    if (p === '/') p = '/index.html';
    try {
      const body = overrides.get(p) ?? await readFile(path.join(DOCS, p));
      const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
      const headers = { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream', 'cache-control': 'max-age=600', etag };
      if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return; }
      res.writeHead(200, headers);
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => server.close());

test('after a deploy, the next load gets the new file, not the browser\'s saved copy', async ({ page }) => {
  // No page.route here: Playwright turns the browser's HTTP cache off whenever
  // routing is on, and that cache is the thing under test.
  await page.goto(`${origin}/`);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();   // now the service worker controls the page
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);

  const cooking = () => page.evaluate(() => fetch('/js/cooking.js').then((r) => r.text()));
  expect(await cooking()).not.toContain('deployed-later');

  // "Deploy" a new cooking.js while the browser still holds the old one as fresh.
  overrides.set('/js/cooking.js', `${await readFile(path.join(DOCS, 'js/cooking.js'), 'utf8')}\n// deployed-later\n`);
  await page.reload();
  expect(await cooking()).toContain('deployed-later');
});
