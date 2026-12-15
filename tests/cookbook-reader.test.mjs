/**
 * read-cookbooks: asking Gemini for the recipes on a chunk of pages, and the
 * steps of reading one chunk — the daily cap, waiting when Gemini is busy,
 * splitting a chunk that takes too long, skipping one that keeps failing, and
 * tidying up the page files afterwards. Supabase and Gemini are faked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTENTS_PROMPT, contentsParts, cleanContents, addFound, askGemini, readNext, pagesDone, ReadError,
  DAILY_READS, PAUSE_MINUTES, MAX_TRIES,
} from '../supabase/functions/read-cookbooks/reader.js';

test('each page is labelled with its number, and only recipes on those pages are kept', () => {
  const pages = [{ page: 21, imageBase64: 'AAA' }, { page: 22, imageBase64: 'BBB' }];
  assert.deepEqual(contentsParts(pages), [
    { text: CONTENTS_PROMPT },
    { text: 'Page 21:' }, { inline_data: { mime_type: 'application/pdf', data: 'AAA' } },
    { text: 'Page 22:' }, { inline_data: { mime_type: 'application/pdf', data: 'BBB' } },
  ]);
  assert.match(CONTENTS_PROMPT, /never the number printed/);
  assert.deepEqual(cleanContents({ recipes: [
    { title: ' Egg Bites ', page: 21 }, { title: 'Printed number', page: 140 }, { title: '', page: 22 }, { page: 22 }, 'junk',
    { title: 'As text', page: '22' },
  ] }, pages), [{ title: 'Egg Bites', page: 21 }, { title: 'As text', page: 22 }]);
  assert.deepEqual(cleanContents({}, pages), []);
  assert.deepEqual(cleanContents(null, pages), []);
});

test('recipes found are added in page order, once each, and only on the pages looked at', () => {
  const kept = [{ title: 'Protein Pancakes', page: 3 }];
  const found = [
    { title: ' Chicken Burrito Bowl ', page: 12 },
    { title: 'protein pancakes', page: 3 },        // already there
    { title: 'Turkey Chili', page: 11 },
    { title: 'Turkey Chili', page: 25 },           // not on these pages
    { title: '', page: 13 },
    { title: 'No page' },
    { title: 'Half a page', page: 11.5 },
    { title: 'Egg Bites', page: '14' },
  ];
  assert.deepEqual(addFound(kept, found, 11, 20), [
    { title: 'Protein Pancakes', page: 3 },
    { title: 'Turkey Chili', page: 11 },
    { title: 'Chicken Burrito Bowl', page: 12 },
    { title: 'Egg Bites', page: 14 },
  ]);
  assert.deepEqual(kept, [{ title: 'Protein Pancakes', page: 3 }], 'the old list is left as it was');
  assert.deepEqual(addFound(null, [{ title: 'Two on a page', page: 4 }, { title: 'Second', page: 4 }], 1, 10).map((r) => r.title), ['Two on a page', 'Second']);
  assert.deepEqual(addFound([], null, 1, 10), []);
});

// ── Gemini ──

const PAGES = [{ page: 5, imageBase64: 'AAA' }, { page: 6, imageBase64: 'BBB' }];
const reply = (status, body) => ({
  ok: status === 200, status,
  json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const answer = (obj) => reply(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });

/** A fetch that hands out `replies` in turn and notes which model each call asked. */
function fakeFetch(replies) {
  const asked = [];
  const fetch = async (url, init) => {
    asked.push({ model: url.match(/models\/([^:]+):/)[1], body: JSON.parse(init.body), signal: init.signal });
    const r = replies.shift();
    if (r instanceof Error) throw r;
    return r;
  };
  return { fetch, asked };
}

test('Gemini is asked for the recipes on the pages, and its list is tidied', async () => {
  const { fetch, asked } = fakeFetch([answer({ recipes: [{ title: 'Egg Bites', page: 6 }, { title: 'Elsewhere', page: 9 }] })]);
  const deadline = new AbortController().signal;
  const found = await askGemini(PAGES, { apiKey: 'k', models: ['m1', 'm2'], fetch, deadline });
  assert.deepEqual(found, [{ title: 'Egg Bites', page: 6 }]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].model, 'm1');
  assert.deepEqual(asked[0].body.contents[0].parts, contentsParts(PAGES));
  assert.equal(asked[0].body.generationConfig.responseMimeType, 'application/json');
  assert.equal(asked[0].signal, deadline, 'the deadline is passed on');
});

test('an overloaded model is tried again, then the next model; out of quota moves on straight away', async () => {
  const { fetch, asked } = fakeFetch([reply(503, 'busy'), reply(503, 'busy'), reply(429, 'quota'), answer({ recipes: [] })]);
  assert.deepEqual(await askGemini(PAGES, { apiKey: 'k', models: ['m1', 'm2', 'm3'], fetch }), []);
  assert.deepEqual(asked.map((a) => a.model), ['m1', 'm1', 'm2', 'm3']);
});

test('every model out of quota or overloaded is "busy"; a bad request is an error', async () => {
  let f = fakeFetch([reply(429, 'quota'), reply(429, 'quota')]);
  await assert.rejects(askGemini(PAGES, { apiKey: 'k', models: ['m1', 'm2'], fetch: f.fetch }), (e) => e instanceof ReadError && e.kind === 'busy');
  f = fakeFetch([reply(503, 'x'), reply(503, 'x')]);
  await assert.rejects(askGemini(PAGES, { apiKey: 'k', models: ['m1'], fetch: f.fetch }), (e) => e.kind === 'busy');
  f = fakeFetch([reply(400, 'bad'), answer({ recipes: [] })]);
  await assert.rejects(askGemini(PAGES, { apiKey: 'k', models: ['m1', 'm2'], fetch: f.fetch }), (e) => e.kind === 'error' && /400/.test(e.message));
  assert.equal(f.asked.length, 1, 'a bad request stops there');
  f = fakeFetch([reply(200, { candidates: [{ content: { parts: [{ text: 'not json' }] } }] })]);
  await assert.rejects(askGemini(PAGES, { apiKey: 'k', models: ['m1'], fetch: f.fetch }), (e) => e.kind === 'error');
});

test('running out of time is a "timeout"; a dropped connection tries again', async () => {
  const late = new AbortController();
  late.abort();
  let f = fakeFetch([new Error('aborted')]);
  await assert.rejects(askGemini(PAGES, { apiKey: 'k', models: ['m1', 'm2'], fetch: f.fetch, deadline: late.signal }), (e) => e.kind === 'timeout');
  assert.equal(f.asked.length, 1);
  f = fakeFetch([new Error('reset'), answer({ recipes: [{ title: 'A', page: 5 }] })]);
  assert.deepEqual(await askGemini(PAGES, { apiKey: 'k', models: ['m1'], fetch: f.fetch, deadline: new AbortController().signal }), [{ title: 'A', page: 5 }]);
});

// ── Reading one chunk ──

test('a chunk\'s pages are done once no other waiting chunk needs them', () => {
  assert.deepEqual(pagesDone({ from_page: 1, to_page: 5 }, [{ from_page: 5, to_page: 9 }]), [1, 2, 3, 4], 'the shared page stays');
  assert.deepEqual(pagesDone({ from_page: 5, to_page: 9 }, []), [5, 6, 7, 8, 9]);
  assert.deepEqual(pagesDone({ from_page: 5, to_page: 5 }, [{ from_page: 5, to_page: 9 }]), []);
});

/** A fake database holding a book, its waiting chunks, its page files and today's reads. */
function fakeDb({ chunks, book = { id: 'b-1', recipes: [], read_through: 0, skipped: [] }, reads = 0 } = {}) {
  const state = {
    book: book && { ...book }, chunks: chunks.map((c, i) => ({ id: i + 1, tries: 0, cookbook_id: 'b-1', claimed_at: null, ...c })),
    reads, paused: null, removed: [], asked: [],
  };
  let nextId = 100;
  const db = {
    claim: async () => {
      const c = [...state.chunks].sort((a, b) => a.from_page - b.from_page).find((x) => !x.claimed_at);
      if (c) c.claimed_at = 'now';
      return c ? { ...c } : null;
    },
    takeRead: async (cap) => {
      if (state.paused || state.reads >= cap) return false;
      state.reads += 1;
      return true;
    },
    pause: async (minutes) => { state.paused = minutes; },
    release: async (c, tries) => Object.assign(state.chunks.find((x) => x.id === c.id), { claimed_at: null, tries }),
    shorten: async (c, to) => Object.assign(state.chunks.find((x) => x.id === c.id), { claimed_at: null, to_page: to }),
    addChunk: async (row) => {
      if (!state.chunks.some((x) => x.from_page === row.from_page)) state.chunks.push({ id: nextId++, tries: 0, claimed_at: null, ...row });
    },
    removeChunk: async (c) => { state.chunks = state.chunks.filter((x) => x.id !== c.id); },
    chunksOf: async () => state.chunks.map(({ from_page, to_page }) => ({ from_page, to_page })),
    book: async () => state.book && { ...state.book },
    saveBook: async (id, change) => { Object.assign(state.book, change); },
    pages: async (bookId, from, to) => {
      const out = [];
      for (let page = from; page <= to; page++) out.push({ page, imageBase64: `${bookId}:${page}` });
      return out;
    },
    removePages: async (bookId, pages) => { state.removed.push(...pages); },
  };
  return { db, state };
}

const finds = (list) => async (pages) => list.filter((r) => pages.some((p) => p.page === r.page));

test('a chunk is read, its recipes added to the book, and it and its pages are tidied away', async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }, { from_page: 5, to_page: 9 }] });
  const ask = async (pages) => {
    state.asked.push(pages.map((p) => p.page));
    return [{ title: 'Egg Bites', page: 2 }, { title: 'Turkey Chili', page: 5 }];
  };
  assert.deepEqual(await readNext(db, ask), { status: 'read', book: 'b-1', from: 1, to: 5, found: 2 });
  assert.deepEqual(state.asked, [[1, 2, 3, 4, 5]]);
  assert.deepEqual(state.book.recipes, [{ title: 'Egg Bites', page: 2 }, { title: 'Turkey Chili', page: 5 }]);
  assert.equal(state.book.read_through, 5);
  assert.deepEqual(state.chunks.map((c) => c.from_page), [5]);
  assert.deepEqual(state.removed, [1, 2, 3, 4], 'page 5 is kept for the next chunk');
  assert.equal(state.reads, 1);

  // The next chunk shares page 5, so Turkey Chili is found again but listed once.
  await readNext(db, ask);
  assert.deepEqual(state.book.recipes.map((r) => r.title), ['Egg Bites', 'Turkey Chili']);
  assert.equal(state.book.read_through, 9);
  assert.deepEqual(state.removed, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(await readNext(db, ask), { status: 'idle' });
  assert.equal(state.reads, 2, 'nothing to read uses no read');
});

test('a whole book is read chunk by chunk to the end', async () => {
  const chunks = [{ from_page: 1, to_page: 5 }, { from_page: 5, to_page: 9 }, { from_page: 9, to_page: 12 }];
  const { db, state } = fakeDb({ chunks });
  const ask = finds([{ title: 'A', page: 1 }, { title: 'B', page: 5 }, { title: 'C', page: 9 }, { title: 'D', page: 12 }]);
  while ((await readNext(db, ask)).status !== 'idle');
  assert.deepEqual(state.book.recipes.map((r) => r.title), ['A', 'B', 'C', 'D']);
  assert.equal(state.book.read_through, 12);
  assert.deepEqual([...state.removed].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'every page file is gone, once each');
});

test(`no more than ${DAILY_READS} reads a day: past that the chunk waits`, async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }], reads: DAILY_READS });
  let asked = 0;
  assert.deepEqual(await readNext(db, async () => { asked++; return []; }), { status: 'waiting' });
  assert.equal(asked, 0, 'Gemini is not asked');
  assert.equal(state.reads, DAILY_READS);
  assert.deepEqual(state.chunks[0], { id: 1, tries: 0, cookbook_id: 'b-1', claimed_at: null, from_page: 1, to_page: 5 }, 'released, untouched');
  assert.equal(DAILY_READS, 200);
});

test('when Gemini is busy or out of quota the reader pauses, and the chunk waits without counting a try', async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }] });
  const res = await readNext(db, async () => { throw new ReadError('busy', 'quota'); });
  assert.equal(res.status, 'busy');
  assert.equal(state.paused, PAUSE_MINUTES);
  assert.equal(PAUSE_MINUTES, 60);
  assert.equal(state.chunks[0].tries, 0);
  assert.equal(state.chunks[0].claimed_at, null);
  assert.equal(state.book.read_through, 0);
  assert.deepEqual(state.removed, []);
});

test('a chunk that takes too long is split in two, still sharing a page', async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }, { from_page: 5, to_page: 9 }] });
  const slow = async () => { throw new ReadError('timeout', 'too long'); };
  assert.deepEqual(await readNext(db, slow), { status: 'split', book: 'b-1', from: 1, to: 5, mid: 3 });
  const spans = () => state.chunks.map((c) => [c.from_page, c.to_page]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(spans(), [[1, 3], [3, 5], [5, 9]]);
  assert.equal(state.chunks.find((c) => c.from_page === 1).tries, 0, 'not a failure');

  // Two pages split into one each; the second is already the next chunk's first page.
  const two = fakeDb({ chunks: [{ from_page: 4, to_page: 5 }, { from_page: 5, to_page: 9 }] });
  await readNext(two.db, slow);
  assert.deepEqual(two.state.chunks.map((c) => [c.from_page, c.to_page]).sort((a, b) => a[0] - b[0]), [[4, 4], [5, 9]]);

  // A single page that takes too long counts as a failed try.
  const one = fakeDb({ chunks: [{ from_page: 7, to_page: 7 }] });
  assert.equal((await readNext(one.db, slow)).status, 'failed');
  assert.equal(one.state.chunks[0].tries, 1);
});

test(`a chunk that fails ${MAX_TRIES} times is skipped and noted on the book, and the reader moves on`, async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }, { from_page: 5, to_page: 9 }] });
  const broken = async (pages) => {
    if (pages[0].page === 1) throw new ReadError('error', 'Gemini 400: bad');
    return [{ title: 'Later', page: 7 }];
  };
  for (let i = 1; i < MAX_TRIES; i++) {
    const res = await readNext(db, broken);
    assert.equal(res.status, 'failed');
    assert.match(res.error, /400/);
    assert.equal(state.chunks.find((c) => c.from_page === 1).tries, i);
  }
  assert.equal((await readNext(db, broken)).status, 'skipped');
  assert.deepEqual(state.book.skipped, [{ from: 1, to: 5 }]);
  assert.equal(state.book.read_through, 5);
  assert.deepEqual(state.removed, [1, 2, 3, 4]);
  assert.equal((await readNext(db, broken)).status, 'read');
  assert.deepEqual(state.book.recipes, [{ title: 'Later', page: 7 }]);
  assert.equal(MAX_TRIES, 3);
});

test('a page file that can\'t be downloaded counts as a failed try, not a crash', async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }] });
  db.pages = async () => { throw new Error('Object not found'); };
  const res = await readNext(db, async () => []);
  assert.equal(res.status, 'failed');
  assert.equal(state.chunks[0].tries, 1);
});

test('a book deleted while its chunk was being read is left alone', async () => {
  const { db, state } = fakeDb({ chunks: [{ from_page: 1, to_page: 5 }], book: null });
  assert.equal((await readNext(db, async () => [{ title: 'A', page: 1 }])).status, 'gone');
  assert.deepEqual(state.removed, []);
});
