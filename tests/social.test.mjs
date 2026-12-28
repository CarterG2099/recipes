import { test } from 'node:test';
import assert from 'node:assert/strict';
import { metaSite, captionFromPreview, readMetaPost, instagramCode, instagramCodeInPage, captionFromEmbed, embedUrl, IMPORTER_HEADERS, captionFromData, captionsFromData, sameCaption, postCaption, isInstagramShare, postFromShareLink } from '../supabase/functions/import-url/social.js';
import { sharedLink, linkErrorMessage } from '../docs/js/importing.js';

const POST = 'https://www.instagram.com/reel/C1abcDEF/';
const CAPTION = 'Creamy coconut lime chicken\n\nIngredients\n4 chicken breasts\n3 tbsp butter\n\nSear, simmer, serve.';
const DRAFT = {
  title: 'Creamy Coconut Lime Chicken', ingredients: ['4 chicken breasts', '3 tbsp butter'],
  instructions: ['Sear, simmer, serve.'], servings: null, prep_time_minutes: null, cook_time_minutes: null,
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\n/g, '&#10;');
const igPage = (caption) => `<html><head><meta property="og:title" content="Rae on Instagram"><meta property="og:description" content="${esc(`1,234 likes, 56 comments - raecooks on December 1, 2026: "${caption}"`)}" /></head></html>`;

const reply = (status, body, extra = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => body, headers: new Headers(extra.headers ?? {}), ...extra, ...(extra.headers ? { headers: new Headers(extra.headers) } : {}) });
const gemini = (read) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(read) }] } }] });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null, agent: opts?.headers?.['User-Agent'] ?? null, redirect: opts?.redirect ?? null });
    for (const [match, answer] of routes) if (match(String(url), opts)) return answer(String(url), opts);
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
  assert.equal(w.status, 422);
  assert.match(linkErrorMessage(w.body.error), /Instagram didn't let us read that post\. Take screenshots/);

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

const EMBED = `<html><body><div class="Caption"><a class="CaptionUsername" href="https://www.instagram.com/raecooks/">raecooks</a><br /><br />Creamy coconut lime chicken<br /><br />Ingredients<br />4 chicken breasts<br />3 tbsp butter<br /><br />Sear, simmer, serve. #dinner &amp; more<div class="CaptionComments"><a>View all 56 comments</a></div></div></body></html>`;
const LOGIN = '<html><head><title>Instagram</title></head><body>Log in</body></html>';

test('instagramCode: the post code from post, reel and tv links and the log-in page next; none from a share link', () => {
  assert.equal(instagramCode('https://www.instagram.com/reel/C1abcDEF/?igsh=x'), 'C1abcDEF');
  assert.equal(instagramCode('https://www.instagram.com/p/Cx_9-a/'), 'Cx_9-a');
  assert.equal(instagramCode('https://www.instagram.com/raecooks/reel/C1abc/'), 'C1abc');
  assert.equal(instagramCode('https://instagram.com/tv/Bq1/'), 'Bq1');
  assert.equal(instagramCode('https://www.instagram.com/share/GqGiJSzHh'), null);
  // A share link's own code isn't the post's.
  assert.equal(instagramCode('https://www.instagram.com/share/reel/BAm3xYz9/'), null);
  assert.equal(instagramCode('https://www.instagram.com/share/p/BAm3xYz9/'), null);
  assert.equal(instagramCode('https://www.instagram.com/accounts/login/?next=%2Fshare%2Freel%2FBAm3xYz9%2F'), null);
  assert.equal(instagramCode('https://www.instagram.com/accounts/login/?next=%2Freel%2FC1abc%2F%3Figsh%3Dx'), 'C1abc');
  assert.equal(instagramCode('https://www.instagram.com/accounts/login/?next=%2Fraecooks%2F'), null);
});

test('captionFromEmbed: the caption, line breaks kept, and the account; nothing from another page', () => {
  assert.deepEqual(captionFromEmbed(EMBED), {
    caption: 'Creamy coconut lime chicken\n\nIngredients\n4 chicken breasts\n3 tbsp butter\n\nSear, simmer, serve. #dinner & more',
    author: 'raecooks',
  });
  assert.deepEqual(captionFromEmbed(LOGIN), { caption: '', author: null });
});

test('readMetaPost: a share link that lands on the log-in page is read from the post\'s embed page', async () => {
  const SHARE = 'https://www.instagram.com/share/GqGiJSzHh';
  const fetch = fakeFetch([
    [(u) => u === SHARE, () => reply(200, LOGIN, { url: 'https://www.instagram.com/reel/C1abcDEF/?igsh=x' })],
    [(u) => u === embedUrl('C1abcDEF'), () => reply(200, EMBED)],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ...DRAFT, tags: [], description: 'From raecooks on Instagram.', source_url: 'https://www.instagram.com/p/C1abcDEF/' });
  assert.match(fetch.calls.find((c) => isGemini(c.url)).body.contents[0].parts[1].text, /^Creamy coconut lime chicken\n\nIngredients\n4 chicken breasts/);
});

test('readMetaPost: the embed page is skipped when the preview already had the caption', async () => {
  const fetch = fakeFetch([[(u) => u === POST, () => reply(200, igPage(CAPTION))], [isGemini, () => gemini(DRAFT)]]);
  await readMetaPost(POST, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(fetch.calls.some((c) => c.url.includes('/embed/')), false);
});

const SHELL = (head, body = '') => `<html><head><title>Instagram</title>${head}</head><body>${body}<script>window.x = 1</script></body></html>`;

test('instagramCodeInPage: from the canonical link, og:url, or the shortcode in the page data; else null', () => {
  assert.deepEqual(instagramCodeInPage(SHELL('<link rel="canonical" href="https://www.instagram.com/reel/C1abcDEF/">')), { code: 'C1abcDEF', from: 'canonical' });
  assert.deepEqual(instagramCodeInPage(SHELL('<link href="https://www.instagram.com/p/Cx_9-a1/" rel="canonical">')), { code: 'Cx_9-a1', from: 'canonical' });
  assert.deepEqual(instagramCodeInPage(SHELL('<meta property="og:url" content="https://www.instagram.com/reel/C2xyz12/">')), { code: 'C2xyz12', from: 'og:url' });
  assert.deepEqual(instagramCodeInPage(SHELL('', '<script type="application/json">{"media":{"code":"C3qrs789","id":"1"}}</script>')), { code: 'C3qrs789', from: 'data' });
  assert.deepEqual(instagramCodeInPage(SHELL('', '<script>{\\"shortcode\\":\\"C4tuv012\\"}</script>')), { code: 'C4tuv012', from: 'data' });
  // A canonical link to the home page isn't a post; the data's code is used instead.
  assert.deepEqual(instagramCodeInPage(SHELL('<link rel="canonical" href="https://www.instagram.com/">', '{"code":"C5wxy345"}')), { code: 'C5wxy345', from: 'data' });
  assert.equal(instagramCodeInPage(SHELL('<link rel="canonical" href="https://www.instagram.com/">')), null);
});

test('readMetaPost: a share link answered with the app shell is read via the code inside the page', async () => {
  const SHARE = 'https://www.instagram.com/share/GqGiJSzHh';
  const fetch = fakeFetch([
    [(u) => u === SHARE, () => reply(200, SHELL('<link rel="canonical" href="https://www.instagram.com/reel/C1abcDEF/">'), { url: SHARE })],
    [(u) => u === embedUrl('C1abcDEF'), () => reply(200, EMBED)],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.equal(r.body.source_url, 'https://www.instagram.com/p/C1abcDEF/');
  assert.equal(r.body.description, 'From raecooks on Instagram.');
});

test('readMetaPost: a /share/reel/ link reads the post its page names, not the share\'s own code', async () => {
  const SHARE = 'https://www.instagram.com/share/reel/BAm3xYz9/';
  const fetch = fakeFetch([
    [(u) => u === SHARE, () => reply(200, SHELL('<link rel="canonical" href="https://www.instagram.com/reel/C1abcDEF/">'), { url: SHARE })],
    [(u) => u === embedUrl('C1abcDEF'), () => reply(200, EMBED)],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.equal(r.body.source_url, 'https://www.instagram.com/p/C1abcDEF/');
  assert.ok(!fetch.calls.some((c) => c.url.includes('BAm3xYz9') && c.url !== SHARE), 'never asked for the share code as a post');
});

const SHARE_LINK = 'https://www.instagram.com/share/F-tGpKtvk';
const asImporter = (u, opts) => u === SHARE_LINK && opts?.headers?.['User-Agent'] === IMPORTER_HEADERS['User-Agent'];
const asBrowser = (u, opts) => u === SHARE_LINK && opts?.headers?.['User-Agent'] !== IMPORTER_HEADERS['User-Agent'];

test('readMetaPost: a share link that redirects an importer to the post is read from the embed page', async () => {
  const fetch = fakeFetch([
    [asBrowser, () => reply(200, SHELL(''), { url: SHARE_LINK })],
    [asImporter, () => reply(302, '', { headers: { location: 'https://www.instagram.com/reel/C1abcDEF/?igsh=x' } })],
    [(u) => u === embedUrl('C1abcDEF'), () => reply(200, EMBED)],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE_LINK, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.equal(r.body.source_url, 'https://www.instagram.com/p/C1abcDEF/');
  const asked = fetch.calls.find((c) => c.agent === IMPORTER_HEADERS['User-Agent']);
  assert.equal(asked.redirect, 'manual');
});

test('readMetaPost: a share link that gives an importer the preview text is read from that', async () => {
  const fetch = fakeFetch([
    [asBrowser, () => reply(200, SHELL(''), { url: SHARE_LINK })],
    [asImporter, () => reply(200, igPage(CAPTION).replace('</head>', '<link rel="canonical" href="https://www.instagram.com/reel/C1abcDEF/"></head>'))],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE_LINK, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.equal(r.body.description, 'From raecooks on Instagram.');
  assert.equal(fetch.calls.some((c) => c.url.includes('/embed/')), false);
});

test('readMetaPost: a share link nobody will name the post for says to use screenshots', async () => {
  const fetch = fakeFetch([
    [asBrowser, () => reply(200, SHELL(''), { url: SHARE_LINK })],
    [asImporter, () => reply(200, SHELL(''))],
  ]);
  const r = await readMetaPost(SHARE_LINK, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 422);
  assert.equal(linkErrorMessage(r.body.error), "Instagram didn't let us read that post. Take screenshots of the recipe and add those instead.");
  assert.equal(fetch.calls.some((c) => c.url.includes('generativelanguage')), false);
});

const REEL = 'DSF-X0yk3AN';
const POST_PAGE = `https://www.instagram.com/p/${REEL}/`;
const DATA_CAPTION = 'Creamy coconut lime chicken\n\nIngredients\n4 chicken breasts\n"3" tbsp butter';

test('captionFromData: the caption in the page data, plain or inside a JavaScript string; else ""', () => {
  const data = { shortcode_media: { edge_media_to_caption: { edges: [{ node: { created_at: '1', text: DATA_CAPTION } }] } } };
  assert.equal(captionFromData(`<script type="application/json">${JSON.stringify(data)}</script>`), DATA_CAPTION);
  const item = { items: [{ caption: { pk: '9', text: DATA_CAPTION } }] };
  assert.equal(captionFromData(`<script>{"x":1,${JSON.stringify(item).slice(1)}</script>`), DATA_CAPTION);
  // Inside a JS string the quotes are escaped once more.
  assert.equal(captionFromData(`<script>s.handle(${JSON.stringify(JSON.stringify(data))})</script>`), DATA_CAPTION);
  assert.equal(captionFromData('<script>{"caption":null,"text":"x"}</script>'), '');
  assert.equal(captionFromData('<html></html>'), '');
});

test('postCaption: the post page as importer first; then as browser; then the embed page', async () => {
  const preview = igPage(CAPTION);
  const asImp = (u, o) => u === POST_PAGE && o.headers['User-Agent'] === IMPORTER_HEADERS['User-Agent'];
  const asBrw = (u, o) => u === POST_PAGE && o.headers['User-Agent'] !== IMPORTER_HEADERS['User-Agent'];
  const isEmbed = (u) => u === embedUrl(REEL);
  const data = `<script>${JSON.stringify({ edge_media_to_caption: { edges: [{ node: { text: DATA_CAPTION } }] } })}</script>`;

  let fetch = fakeFetch([[asImp, () => reply(200, preview)]]);
  assert.deepEqual(await postCaption(REEL, fetch), { caption: CAPTION, author: 'raecooks' });
  assert.equal(fetch.calls.length, 1);

  fetch = fakeFetch([[asImp, () => reply(403, '')], [asBrw, () => reply(200, data)]]);
  assert.deepEqual(await postCaption(REEL, fetch), { caption: DATA_CAPTION, author: null });

  fetch = fakeFetch([[asImp, () => reply(200, LOGIN)], [asBrw, () => reply(200, LOGIN)], [isEmbed, () => reply(200, EMBED)]]);
  assert.equal((await postCaption(REEL, fetch)).author, 'raecooks');
  assert.equal(fetch.calls.length, 3);

  fetch = fakeFetch([[asImp, () => reply(200, LOGIN)], [asBrw, () => reply(200, LOGIN)], [isEmbed, () => reply(200, `<html>${data}</html>`)]]);
  assert.equal((await postCaption(REEL, fetch)).caption, DATA_CAPTION);

  fetch = fakeFetch([[asImp, () => reply(200, LOGIN)], [asBrw, () => reply(200, LOGIN)], [isEmbed, () => reply(200, LOGIN)]]);
  assert.deepEqual(await postCaption(REEL, fetch), { caption: '', author: null });
});

test('readMetaPost: the share link from the log, end to end: redirect for the importer, caption from the post page', async () => {
  const SHARE = 'https://www.instagram.com/share/GMa7QyZLX';
  const fetch = fakeFetch([
    [(u, o) => u === SHARE && o.headers['User-Agent'] !== IMPORTER_HEADERS['User-Agent'], () => reply(200, SHELL(''), { url: SHARE })],
    [(u, o) => u === SHARE, () => reply(302, '', { headers: { location: `https://www.instagram.com/reel/${REEL}/?gwpx=NTc4&utm_source=ig_web_copy_link` } })],
    [(u, o) => u === POST_PAGE && o.headers['User-Agent'] === IMPORTER_HEADERS['User-Agent'], () => reply(200, igPage(CAPTION))],
    [isGemini, () => gemini(DRAFT)],
  ]);
  const r = await readMetaPost(SHARE, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.equal(r.body.source_url, POST_PAGE);
  assert.equal(r.body.description, 'From raecooks on Instagram.');
});

test('postCaption: the full caption in the page data wins over the shortened preview, which still names the account', async () => {
  const SHORT = 'Creamy coconut lime chicken Ingredients 4 chicken breasts 3 tbsp butter 1 can coconut...';
  const data = JSON.stringify({ edge_media_to_caption: { edges: [{ node: { text: DATA_CAPTION } }] } });
  const page = igPage(SHORT).replace('</head>', `</head><body><script>${data}</script></body>`);
  const fetch = fakeFetch([[(u) => u === POST_PAGE, () => reply(200, page)]]);
  assert.deepEqual(await postCaption(REEL, fetch), { caption: DATA_CAPTION, author: 'raecooks' });
});

const OTHER = 'Best brownies ever!! Follow for more #dessert';

test('captionsFromData: every caption in the data, the post\'s own kind first, each once', () => {
  const page = `<script>${JSON.stringify({ related: [{ caption: { text: OTHER } }], edge_media_to_caption: { edges: [{ node: { text: DATA_CAPTION } }] }, again: { caption: { text: DATA_CAPTION } } })}</script>`;
  assert.deepEqual(captionsFromData(page), [DATA_CAPTION, OTHER]);
  assert.deepEqual(captionsFromData('<html></html>'), []);
});

test('sameCaption: the full caption the shortened preview was made from', () => {
  const SHORT = 'Creamy coconut lime chicken Ingredients 4 chicken breasts 3 tbsp butter 1 can coconut...';
  assert.equal(sameCaption(DATA_CAPTION, SHORT), true);
  assert.equal(sameCaption(DATA_CAPTION, 'Creamy coconut lime chicken'), true);
  assert.equal(sameCaption(OTHER, SHORT), false);
  assert.equal(sameCaption(DATA_CAPTION, ''), false);
  assert.equal(sameCaption('', SHORT), false);
});

test("postCaption: another post's caption in the data is passed over for this post's, or the preview", async () => {
  const SHORT = 'Creamy coconut lime chicken Ingredients 4 chicken breasts 3 tbsp butter 1 can coconut...';
  // Like the log: a page whose data holds a suggested post's caption before this one's.
  const both = JSON.stringify({ suggested: [{ caption: { text: OTHER } }], items: [{ caption: { text: DATA_CAPTION } }] });
  let page = igPage(SHORT).replace('</head>', `</head><body><script>${both}</script></body>`);
  let fetch = fakeFetch([[(u) => u === POST_PAGE, () => reply(200, page)]]);
  assert.deepEqual(await postCaption(REEL, fetch), { caption: DATA_CAPTION, author: 'raecooks' });

  // Only another post's caption there: the preview is used, as with no data at all.
  const alone = await postCaption(REEL, fakeFetch([[(u) => u === POST_PAGE, () => reply(200, igPage(SHORT))]]));
  const other = JSON.stringify({ suggested: [{ caption: { text: OTHER } }] });
  page = igPage(SHORT).replace('</head>', `</head><body><script>${other}</script></body>`);
  fetch = fakeFetch([[(u) => u === POST_PAGE, () => reply(200, page)]]);
  const got = await postCaption(REEL, fetch);
  assert.deepEqual(got, alone);
  assert.notEqual(got.caption, OTHER);
});

// ---- a share link's post, for playing its video on the recipe page ----

const SHARE = 'https://www.instagram.com/share/IgfwKSIIL';

test('isInstagramShare: only Instagram share links', () => {
  for (const yes of [SHARE, 'https://instagram.com/share/IgfwKSIIL/', 'https://www.instagram.com/share/reel/BAm3xYz9/', 'https://m.instagram.com/share/p/AbC_d-1/?igsh=x']) assert.ok(isInstagramShare(yes), yes);
  for (const no of [POST, 'http://www.instagram.com/share/IgfwKSIIL', 'https://www.instagram.com/share/', 'https://www.instagram.com/share/a/b/c',
    'https://instagram.com.evil.example/share/Igf', 'https://evilinstagram.com/share/IgfwKSIIL', 'https://evil.example/share/IgfwKSIIL', 'https://www.facebook.com/share/r/abc/', 'nope', '']) assert.ok(!isInstagramShare(no), no);
});

test('postFromShareLink: where the link forwards, else the post its page names, else what a previewer is told', async () => {
  // Forwarded straight to the reel (what Instagram does today).
  const forwards = fakeFetch([[(u) => u === SHARE, () => reply(200, '<html></html>', { url: 'https://www.instagram.com/reel/C0jHdjwvpAB/?avpt=x&utm_source=ig_web_copy_link' })]]);
  assert.equal(await postFromShareLink(SHARE, { fetch: forwards }), 'https://www.instagram.com/p/C0jHdjwvpAB/');
  assert.equal(forwards.calls.length, 1);
  // Sent to log in, which names the post it came from.
  const login = fakeFetch([[(u) => u === SHARE, () => reply(200, '<html></html>', { url: 'https://www.instagram.com/accounts/login/?next=%2Freel%2FC0jHdjwvpAB%2F' })]]);
  assert.equal(await postFromShareLink(SHARE, { fetch: login }), 'https://www.instagram.com/p/C0jHdjwvpAB/');
  // The app's shell, naming the post inside.
  const shell = fakeFetch([
    [(u, o) => u === SHARE && o.redirect === 'follow', () => reply(200, '<html><link rel="canonical" href="https://www.instagram.com/reel/C0jHdjwvpAB/"></html>', { url: SHARE })],
    [(u) => u === SHARE, () => reply(200, '<html></html>', { url: SHARE })],
  ]);
  assert.equal(await postFromShareLink(SHARE, { fetch: shell }), 'https://www.instagram.com/p/C0jHdjwvpAB/');
  // Nothing as a browser; asked again as a link previewer, it forwards.
  const previewer = fakeFetch([
    [(u, o) => u === SHARE && o.redirect === 'manual', () => reply(302, '', { headers: { location: 'https://www.instagram.com/reel/C0jHdjwvpAB/' } })],
    [(u) => u === SHARE, () => reply(200, '<html></html>', { url: SHARE })],
  ]);
  assert.equal(await postFromShareLink(SHARE, { fetch: previewer }), 'https://www.instagram.com/p/C0jHdjwvpAB/');
  assert.equal(previewer.calls.at(-1).agent, IMPORTER_HEADERS['User-Agent']);
  // Nowhere to be found, or Instagram not answering at all.
  const nothing = fakeFetch([[(u) => u === SHARE, () => reply(200, '<html></html>', { url: SHARE })]]);
  assert.equal(await postFromShareLink(SHARE, { fetch: nothing }), null);
  // A /share/reel/X link left where it is: X is the share's code, not the post's.
  const REEL_SHARE = 'https://www.instagram.com/share/reel/BAm3xYz9/';
  const stays = fakeFetch([[(u) => u === REEL_SHARE, () => reply(200, '<html></html>', { url: REEL_SHARE })]]);
  assert.equal(await postFromShareLink(REEL_SHARE, { fetch: stays }), null);
  assert.equal(await postFromShareLink(SHARE, { fetch: async () => { throw new TypeError('down'); } }), null);
  // Not a share link: nothing is fetched.
  let asked = 0;
  assert.equal(await postFromShareLink(POST, { fetch: async () => { asked++; } }), null);
  assert.equal(await postFromShareLink('https://evil.example/share/x', { fetch: async () => { asked++; } }), null);
  assert.equal(asked, 0);
});
