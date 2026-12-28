import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTikTok, captionFromPage, tiktokCaption, readTikTok, videoLink, isShortTikTok, videoFromShortLink } from '../supabase/functions/import-url/tiktok.js';
import { videoEmbed, playerFor } from '../docs/js/importing.js';
import { recipeFromCaption } from '../supabase/functions/import-url/caption.js';
import { linkErrorMessage } from '../docs/js/importing.js';

const VIDEO = 'https://www.tiktok.com/@rae/video/7421234567890123456';
const CAPTION = 'Creamy coconut lime chicken & rice\n\nServes 4\n\nIngredients\n•4 boneless, skinless chicken breasts\n•3 tablespoons butter\n•1 can coconut milk\n\nSear in butter. Make the sauce. Simmer.\n#easydinnerideas #highproteinmeals';
const DRAFT = {
  title: 'Creamy Coconut Lime Chicken & Rice',
  ingredients: ['4 boneless, skinless chicken breasts', '3 tablespoons butter', '1 can coconut milk'],
  instructions: ['Sear in butter.', 'Make the sauce.', 'Simmer.'],
  servings: '4', prep_time_minutes: null, cook_time_minutes: null,
};

const reply = (status, body, extra = {}) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), ...extra,
});
const gemini = (read) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(read) }] } }] });

/** A stand-in fetch: each route is [test(url) → boolean, (url, opts) → reply]; it records every call. */
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url: String(url), body: opts?.body ? JSON.parse(opts.body) : null });
    for (const [match, answer] of routes) if (match(String(url))) return answer(String(url), opts);
    throw new Error(`no route for ${url}`);
  };
  fn.calls = calls;
  return fn;
}
const isOembed = (u) => u.startsWith('https://www.tiktok.com/oembed?');
const isGemini = (u) => u.startsWith('https://generativelanguage.googleapis.com/');

test('isTikTok: video links and the share button\'s short links, nothing else', () => {
  assert.equal(isTikTok(VIDEO), true);
  assert.equal(isTikTok('https://vm.tiktok.com/ZMabc123/'), true);
  assert.equal(isTikTok('https://tiktok.com/@rae/video/1'), true);
  assert.equal(isTikTok('https://www.allrecipes.com/recipe/1/'), false);
  assert.equal(isTikTok('https://nottiktok.com/x'), false);
  assert.equal(isTikTok('not a link'), false);
});

test('captionFromPage: the description from the page\'s embedded data, else its og:description', () => {
  const data = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { desc: CAPTION, author: { nickname: 'Rae' } } } } } };
  const html = `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script></html>`;
  assert.deepEqual(captionFromPage(html), { caption: CAPTION, author: 'Rae' });
  assert.deepEqual(captionFromPage('<meta property="og:description" content="Easy pasta">'), { caption: 'Easy pasta', author: null });
  assert.deepEqual(captionFromPage('<html></html>'), { caption: '', author: null });
});

test('tiktokCaption: oEmbed first; a short link is followed to the video first', async () => {
  const fetch = fakeFetch([
    [(u) => u.startsWith('https://vm.tiktok.com/'), () => reply(200, '', { url: VIDEO })],
    [isOembed, () => reply(200, { title: CAPTION, author_name: 'Rae' })],
  ]);
  assert.deepEqual(await tiktokCaption('https://vm.tiktok.com/ZMabc123/', { fetch }), { caption: CAPTION, author: 'Rae', link: VIDEO });
  assert.equal(fetch.calls[1].url, `https://www.tiktok.com/oembed?url=${encodeURIComponent(VIDEO)}`);
});

test('tiktokCaption: when oEmbed refuses, the description is read from the video page', async () => {
  const data = { __DEFAULT_SCOPE__: { 'webapp.video-detail': { itemInfo: { itemStruct: { desc: CAPTION, author: { uniqueId: 'rae' } } } } } };
  const fetch = fakeFetch([
    [isOembed, () => reply(400, {})],
    [(u) => u === VIDEO, () => reply(200, `<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__">${JSON.stringify(data)}</script>`)],
  ]);
  assert.deepEqual(await tiktokCaption(VIDEO, { fetch }), { caption: CAPTION, author: 'rae', link: VIDEO });
});

test('tiktokCaption: nothing from either gives an empty caption', async () => {
  const fetch = fakeFetch([[isOembed, () => reply(404, {})], [(u) => u === VIDEO, () => reply(403, '')]]);
  assert.equal((await tiktokCaption(VIDEO, { fetch })).caption, '');
});

test('recipeFromCaption: the description goes to Gemini and comes back as a draft; a busy model is skipped', async () => {
  let n = 0;
  const fetch = fakeFetch([[isGemini, () => (n++ === 0 ? reply(503, {}) : gemini(DRAFT))]]);
  assert.deepEqual(await recipeFromCaption(CAPTION, { apiKey: 'k', models: ['a', 'b'], fetch }), DRAFT);
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[1].body.contents[0].parts[1].text, CAPTION);
});

test('recipeFromCaption: a description with no recipe is null; Gemini down throws', async () => {
  const none = fakeFetch([[isGemini, () => gemini({ title: 'Recipe in bio', ingredients: [], instructions: [] })]]);
  assert.equal(await recipeFromCaption('Recipe in bio!', { apiKey: 'k', models: ['a'], fetch: none }), null);
  const down = fakeFetch([[isGemini, () => reply(503, {})]]);
  await assert.rejects(recipeFromCaption(CAPTION, { apiKey: 'k', models: ['a'], fetch: down }), /busy/);
});

test('readTikTok: a draft crediting the creator, with the video as its source', async () => {
  const fetch = fakeFetch([[isOembed, () => reply(200, { title: CAPTION, author_name: 'Rae' })], [isGemini, () => gemini(DRAFT)]]);
  const r = await readTikTok(VIDEO, { apiKey: 'k', models: ['a'], fetch });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ...DRAFT, tags: [], description: 'From Rae on TikTok.', source_url: VIDEO });
});

test('readTikTok: no recipe in the description, or no description, says so in words the app turns into advice', async () => {
  const none = fakeFetch([[isOembed, () => reply(200, { title: 'Recipe in bio!', author_name: 'Rae' })], [isGemini, () => gemini({ title: '', ingredients: [], instructions: [] })]]);
  const r = await readTikTok(VIDEO, { apiKey: 'k', models: ['a'], fetch: none });
  assert.equal(r.status, 422);
  assert.match(linkErrorMessage(r.body.error), /That post's description doesn't have the recipe written out\. Try screenshots/);

  const gone = fakeFetch([[isOembed, () => reply(404, {})], [(u) => u === VIDEO, () => reply(404, '')]]);
  const g = await readTikTok(VIDEO, { apiKey: 'k', models: ['a'], fetch: gone });
  assert.equal(g.status, 502);
  assert.match(linkErrorMessage(g.body.error), /couldn't open that page/);
});

const OEMBED = {
  title: CAPTION, author_name: 'Rae', author_url: 'https://www.tiktok.com/@rae',
  embed_product_id: '7421234567890123456',
  html: '<blockquote class="tiktok-embed" cite="https://www.tiktok.com/@rae/video/7421234567890123456" data-video-id="7421234567890123456"></blockquote>',
};

test('videoLink: the full video link from the embed code, else the author page and video number', () => {
  assert.equal(videoLink(OEMBED), VIDEO);
  assert.equal(videoLink({ ...OEMBED, html: '' }), VIDEO);
  assert.equal(videoLink({ ...OEMBED, html: '', author_url: 'https://www.tiktok.com/@rae/' }), VIDEO);
  assert.equal(videoLink({ ...OEMBED, html: '', embed_product_id: 'abc' }), null);
  assert.equal(videoLink({ ...OEMBED, html: '', author_url: 'https://evil.example/@rae' }), null);
  assert.equal(videoLink({}), null);
});

test('tiktokCaption: a short share link is saved as the full video link oEmbed names, so the video can play', async () => {
  const SHORT = 'https://www.tiktok.com/t/ZT5XYjpu8/';
  const fetch = fakeFetch([
    [(u) => u === SHORT, () => reply(200, '', { url: SHORT })],
    [isOembed, () => reply(200, OEMBED)],
  ]);
  const got = await tiktokCaption(SHORT, { fetch });
  assert.equal(got.link, VIDEO);
  assert.deepEqual(videoEmbed(got.link), { site: 'TikTok', src: 'https://www.tiktok.com/player/v1/7421234567890123456' });
  // Without a video number from oEmbed, the link stays as it was.
  const bare = fakeFetch([[(u) => u === SHORT, () => reply(200, '', { url: SHORT })], [isOembed, () => reply(200, { title: CAPTION })]]);
  assert.equal((await tiktokCaption(SHORT, { fetch: bare })).link, SHORT);
});

test('videoEmbed: TikTok video and Instagram post links get their player; anything else none', () => {
  assert.deepEqual(videoEmbed(VIDEO), { site: 'TikTok', src: 'https://www.tiktok.com/player/v1/7421234567890123456' });
  assert.deepEqual(videoEmbed('https://m.tiktok.com/@rae/video/7421234567890123456?lang=en'), { site: 'TikTok', src: 'https://www.tiktok.com/player/v1/7421234567890123456' });
  assert.deepEqual(videoEmbed('https://www.instagram.com/p/DSF-X0yk3AN/'), { site: 'Instagram', src: 'https://www.instagram.com/p/DSF-X0yk3AN/embed/' });
  assert.deepEqual(videoEmbed('https://www.instagram.com/reel/DSF-X0yk3AN/?igsh=x'), { site: 'Instagram', src: 'https://www.instagram.com/p/DSF-X0yk3AN/embed/' });
  assert.deepEqual(videoEmbed('https://www.instagram.com/raecooks/reel/C1abc/'), { site: 'Instagram', src: 'https://www.instagram.com/p/C1abc/embed/' });
  assert.deepEqual(videoEmbed('https://www.tiktok.com/t/ZT5XYjpu8/'), { site: 'TikTok', src: null, short: 'https://www.tiktok.com/t/ZT5XYjpu8/' });
  assert.deepEqual(videoEmbed('https://vm.tiktok.com/ZMabc/'), { site: 'TikTok', src: null, short: 'https://vm.tiktok.com/ZMabc/' });
  // An Instagram share link names no post, so it's looked up like a TikTok short link.
  assert.deepEqual(videoEmbed('https://www.instagram.com/share/GMa7QyZLX'), { site: 'Instagram', src: null, short: 'https://www.instagram.com/share/GMa7QyZLX' });
  assert.deepEqual(videoEmbed('https://www.instagram.com/share/reel/GMa7QyZLX/'), { site: 'Instagram', src: null, short: 'https://www.instagram.com/share/reel/GMa7QyZLX/' });
  for (const none of ['https://www.tiktok.com/@rae', 'https://www.tiktok.com/t/ZT5XYjpu8/extra', 'https://www.instagram.com/raecooks/',
    'https://www.instagram.com/share/a/b/c', 'https://www.instagram.com/share/reel/GMa7QyZLX/more', 'https://nottiktok.com/@x/video/7421234567890123456', 'javascript:alert(1)//tiktok.com/video/1234567', '', null]) {
    assert.equal(videoEmbed(none), null, String(none));
  }
});

test('isShortTikTok: only the share button\'s short links', () => {
  for (const yes of ['https://www.tiktok.com/t/ZT5XYjpu8/', 'https://tiktok.com/t/ZT5XYjpu8', 'https://vm.tiktok.com/ZMabc/', 'https://vt.tiktok.com/ZSabc/']) assert.ok(isShortTikTok(yes), yes);
  for (const no of [VIDEO, 'https://www.tiktok.com/@rae', 'https://www.tiktok.com/t/ZT5/x', 'https://evil.example/t/ZT5XYjpu8/', 'https://vm.tiktok.com.evil.example/ZM/', 'not a link', '']) assert.ok(!isShortTikTok(no), no);
});

test('videoFromShortLink: the video a short link leads to, else the one oEmbed names, else null', async () => {
  const SHORT = 'https://www.tiktok.com/t/ZT5XYjpu8/';
  const leads = fakeFetch([[(u) => u === SHORT, () => reply(200, '', { url: 'https://www.tiktok.com/@rae/video/7421234567890123456?is_from_webapp=1' })]]);
  assert.equal(await videoFromShortLink(SHORT, { fetch: leads }), VIDEO);
  const named = fakeFetch([[(u) => u === SHORT, () => reply(200, '', { url: SHORT })], [isOembed, () => reply(200, OEMBED)]]);
  assert.equal(await videoFromShortLink(SHORT, { fetch: named }), VIDEO);
  const silent = fakeFetch([[(u) => u === SHORT, () => reply(200, '', { url: SHORT })], [isOembed, () => reply(404, {})]]);
  assert.equal(await videoFromShortLink(SHORT, { fetch: silent }), null);
  let asked = 0;
  assert.equal(await videoFromShortLink('https://example.com/t/abc/', { fetch: async () => { asked++; } }), null);
  assert.equal(await videoFromShortLink(VIDEO, { fetch: async () => { asked++; } }), null);
  assert.equal(asked, 0);
});

test('playerFor: full links play as they are; short ones play what the lookup finds, only if it is a TikTok video', async () => {
  const never = async () => { throw new Error('looked up'); };
  assert.equal(await playerFor(videoEmbed(VIDEO), never), 'https://www.tiktok.com/player/v1/7421234567890123456');
  assert.equal(await playerFor(null, never), null);
  const short = videoEmbed('https://www.tiktok.com/t/ZT5XYjpu8/');
  const asked = [];
  assert.equal(await playerFor(short, async (u) => { asked.push(u); return { video: VIDEO }; }), 'https://www.tiktok.com/player/v1/7421234567890123456');
  assert.deepEqual(asked, ['https://www.tiktok.com/t/ZT5XYjpu8/']);
  assert.equal(await playerFor(short, async () => ({ video: null })), null);
  assert.equal(await playerFor(short, async () => ({ video: 'https://evil.example/video/7421234567890123456' })), null);
  assert.equal(await playerFor(short, async () => ({ video: 'https://www.tiktok.com/t/ZT5XYjpu8/' })), null);
  // An Instagram share link plays the post found, and only an Instagram post.
  const share = videoEmbed('https://www.instagram.com/share/GMa7QyZLX');
  assert.equal(await playerFor(share, async () => ({ video: 'https://www.instagram.com/p/C0jHdjwvpAB/' })), 'https://www.instagram.com/p/C0jHdjwvpAB/embed/');
  assert.equal(await playerFor(share, async () => ({ video: VIDEO })), null);
  assert.equal(await playerFor(short, async () => ({ video: 'https://www.instagram.com/p/C0jHdjwvpAB/' })), null);
});
