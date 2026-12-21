import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metaSite, captionFromPreview, readMetaPost } from '../supabase/functions/import-url/social.js';
import { sharedLink, linkErrorMessage } from '../docs/js/importing.js';

const POST = 'https://www.instagram.com/reel/C1abcDEF/';
const CAPTION = 'Creamy coconut lime chicken\n\nIngredients\n4 chicken breasts\n3 tbsp butter\n\nSear, simmer, serve.';
const DRAFT = {
  title: 'Creamy Coconut Lime Chicken', ingredients: ['4 chicken breasts', '3 tbsp butter'],
  instructions: ['Sear, simmer, serve.'], servings: null, prep_time_minutes: null, cook_time_minutes: null,
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');
const igPage = (caption) => `<html><head><meta property="og:title" content="Rae on Instagram"><meta property="og:description" content="${esc(`1,234 likes, 56 comments - raecooks on December 1, 2026: "${caption}"`)}" /></head></html>`;

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => body });
const gemini = (read) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(read) }] } }] });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
    for (const [match, answer] of routes) if (match(String(url))) return answer();
    throw new Error(`no route for ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const isGemini = (u) => u.startsWith('https://generativelanguage.googleapis.com/');

test('metaSite: Instagram and Facebook links, including fb.watch and subdomains', () => {
  assert.equal(metaSite(POST), 'Instagram');
  assert.equal(metaSite('https://instagram.com/p/xyz'), 'Instagram');
  assert.equal(metaSite('https://www.facebook.com/share/r/abc/'), 'Facebook');
  assert.equal(metaSite('https://m.facebook.com/reel/1'), 'Facebook');
  assert.equal(metaSite('https://fb.watch/abc/'), 'Facebook');
  assert.equal(metaSite('https://www.tiktok.com/@x/video/1'), null);
  assert.equal(metaSite('https://notinstagram.com/p/1'), null);
  assert.equal(metaSite('nope'), null);
});

test('captionFromPreview: Instagram\'s preview gives the caption and the account name', () => {
  assert.deepEqual(captionFromPreview(igPage(CAPTION)), { caption: CAPTION, author: 'raecooks' });
});

test('captionFromPreview: other preview text (Facebook) is used whole; attributes in either order', () => {
  assert.deepEqual(
    captionFromPreview(`<meta content="${esc(CAPTION)}" property="og:description">`),
    { caption: CAPTION, author: null },
  );
  assert.deepEqual(captionFromPreview('<html></html>'), { caption: '', author: null });
});

test('readMetaPost: the caption goes to Gemini and comes back as a draft crediting the account', async () => {
  const fetch = fakeFetch([[(u) => u === POST, () => reply(200, igPage(CAPTION))], [isGemini, () => gemini(DRAFT)]]);
  const r = await readMetaPost(POST, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ...DRAFT, tags: [], description: 'From raecooks on Instagram.', source_url: POST });
  assert.equal(fetch.calls[1].body.contents[0].parts[1].text, CAPTION);
});

test('readMetaPost: a login wall or no recipe each say what to do', async () => {
  const wall = fakeFetch([[(u) => u === POST, () => reply(200, '<html><title>Log in</title></html>')]]);
  const w = await readMetaPost(POST, { apiKey: 'k', models: ['a'], fetch: wall });
  assert.equal(w.status, 502);
  assert.match(linkErrorMessage(w.body.error), /couldn't open that page/);

  const FB = 'https://www.facebook.com/share/r/abc/';
  const none = fakeFetch([[(u) => u === FB, () => reply(200, `<meta property="og:description" content="Recipe in comments!">`)], [isGemini, () => gemini({ title: '', ingredients: [], instructions: [] })]]);
  const n = await readMetaPost(FB, { apiKey: 'k', models: ['a'], fetch: none });
  assert.equal(n.status, 422);
  assert.equal(n.body.error, 'No recipe in the Facebook description');
  assert.match(linkErrorMessage(n.body.error), /That post's description doesn't have the recipe written out\. Try screenshots/);
});

test('sharedLink: the link from whichever field the sharing app filled', () => {
  const p = (q) => new URLSearchParams(q);
  assert.equal(sharedLink(p('url=https%3A%2F%2Fwww.tiktok.com%2Ft%2FZT5XYjpu8%2F')), 'https://www.tiktok.com/t/ZT5XYjpu8/');
  assert.equal(sharedLink(p('title=Look&text=Try+this+https%3A%2F%2Fvm.tiktok.com%2FZMabc%2F+yum')), 'https://vm.tiktok.com/ZMabc/');
  assert.equal(sharedLink(p('title=https%3A%2F%2Fwww.instagram.com%2Freel%2FC1%2F')), 'https://www.instagram.com/reel/C1/');
  assert.equal(sharedLink(p('text=just+words')), null);
  assert.equal(sharedLink(p('')), null);
});
