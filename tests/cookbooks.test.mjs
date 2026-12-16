/**
 * Cookbooks: cutting pages out of a book, cutting it into chunks for the
 * server to read, which pages a recipe is read from, and import-photo's
 * cookbook prompt. The PDFs are real ones made with the same pdf-lib the page
 * uses. (Reading the chunks is in cookbook-reader.test.mjs.)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from '../docs/js/vendor/pdf-lib.esm.min.js';
import {
  openPdf, cutPages, nextPages, nextChunk, pagePath, recipePages, makeRecipeLink, pagesFromLink, titleFromFile,
  progressLabel, filterRecipes, MAX_RECIPE_PAGES, CHUNK_PAGES, findPhotos, photoPath, PHOTO_MIN_EDGE, PHOTO_MAX_PAGES,
} from '../docs/js/cookbooks.js';
import { pagePath as serverPagePath } from '../supabase/functions/read-cookbooks/reader.js';
import { cookbookNote } from '../supabase/functions/import-photo/cookbook.js';

/** A book whose page n says "Page n", each page a different width so they can be told apart. */
async function book(pages) {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= pages; n++) doc.addPage([200 + n, 300]).drawText(`Page ${n}`);
  return doc.save();
}
const widths = async (bytes) => (await PDFDocument.load(bytes)).getPages().map((p) => p.getWidth() - 200);

test('a book opens and gives back just the pages asked for, in order', async () => {
  const doc = await openPdf(await book(12));
  assert.equal(doc.getPageCount(), 12);
  assert.deepEqual(await widths(await cutPages(doc, [4, 5, 6])), [4, 5, 6]);
  assert.deepEqual(await widths(await cutPages(doc, [12])), [12]);
  await assert.rejects(openPdf(new TextEncoder().encode('not a pdf')));
});

/**
 * A book built like Fit Foodie: one bundle of photos (and fonts) that every
 * page points to, though each page shows only its own photo. Page 2 shows its
 * photo inside a drawing whose own resources are the whole bundle too. Every
 * photo is PHOTO_BYTES of raw pixels, so sizes show which photos came along.
 */
const PHOTO_BYTES = 256 * 256 * 3;
async function bundledBook(pages = 6) {
  const lib = await import('../docs/js/vendor/pdf-lib.esm.min.js');
  const { PDFName } = lib;
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const photos = {};
  for (let n = 1; n <= pages; n++) {
    const pixels = new Uint8Array(PHOTO_BYTES).map((_, i) => (i * 31 + n * 97) % 251);
    photos[`Im${n}`] = ctx.register(ctx.stream(pixels, { Type: 'XObject', Subtype: 'Image', Width: 256, Height: 256, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  }
  const bigFont = ctx.register(ctx.stream(new Uint8Array(PHOTO_BYTES), {}));
  const fonts = {
    F1: ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica' })),
    F2: ctx.register(ctx.obj({ Type: 'Font', Subtype: 'TrueType', BaseFont: 'Fancy', FontDescriptor: ctx.obj({ FontFile2: bigFont }) })),
  };
  const xobjects = ctx.obj(photos);
  const bundle = ctx.register(ctx.obj({ XObject: xobjects, Font: ctx.obj(fonts) }));
  const form = ctx.register(ctx.stream('q 100 0 0 100 0 0 cm /Im2 Do Q', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Resources: bundle }));
  xobjects.set(PDFName.of('Fm2'), form);
  for (let n = 1; n <= pages; n++) {
    const page = doc.addPage([200 + n, 300]);
    const draw = n === 2 ? '/Fm2 Do' : `/Im${n} Do`;
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`q 100 0 0 100 0 0 cm ${draw} Q BT /F1 12 Tf (Page ${n}) Tj ET`)));
    page.node.set(PDFName.of('Resources'), bundle);
  }
  return doc.save();
}

test('a page cut from a book whose pages share one bundle of photos keeps only its own', async () => {
  const doc = await openPdf(await bundledBook(6));
  const whole = (await doc.save()).length;
  assert.ok(whole > PHOTO_BYTES * 6 + PHOTO_BYTES, 'the book holds all six photos and the big font');

  const one = await cutPages(doc, [4]);
  assert.ok(one.length > PHOTO_BYTES && one.length < PHOTO_BYTES * 1.5, `page 4 holds one photo, not the bundle (${one.length} bytes)`);
  assert.deepEqual(await widths(one), [4]);
  const copy = (await PDFDocument.load(one)).getPage(0).node;
  const { PDFName, PDFDict } = await import('../docs/js/vendor/pdf-lib.esm.min.js');
  const res = copy.Resources();
  assert.deepEqual(res.lookup(PDFName.of('XObject'), PDFDict).keys().map(String), ['/Im4'], 'the photo it draws');
  assert.deepEqual(res.lookup(PDFName.of('Font'), PDFDict).keys().map(String), ['/F1'], 'the font it writes with, not the big one');

  // Through a drawing that itself points at the whole bundle.
  const two = await cutPages(doc, [2]);
  assert.ok(two.length > PHOTO_BYTES && two.length < PHOTO_BYTES * 1.5, `page 2 holds its one photo (${two.length} bytes)`);

  // Several pages at once (as "Make this one" cuts them) hold just their photos.
  const three = await cutPages(doc, [3, 4, 5]);
  assert.ok(three.length > PHOTO_BYTES * 3 && three.length < PHOTO_BYTES * 3.5, `three pages, three photos (${three.length} bytes)`);
  assert.deepEqual(await widths(three), [3, 4, 5]);

  // The book itself is left as it was.
  assert.equal((await doc.save()).length, whole);
  const after = doc.getPage(0).node.Resources();
  assert.equal(after.lookup(PDFName.of('XObject'), PDFDict).keys().length, 7);
});

/**
 * A book for finding photos. Each picture's bytes say which it is, so the
 * picked one can be told apart without decoding it. Pages are 300 points square.
 *   1: its own photo (400×300) and a small icon       → the photo
 *   2: the background, and its own photo in a drawing → the photo
 *   3: only the background                            → none
 *   4: its own picture, but not stored as a JPEG      → none
 *   5: the background and a photo too small to count  → none
 *   6, 7: one photo shared by a recipe's two pages    → that photo on both
 *   8: a big photo, then a smaller one                → the big one
 *   9: a spread's photo, cropped to show part of it   → that photo
 *   10–12: their own photos, and the spread's, bigger, cropped to a box off
 *          the page as books laid out in spreads do   → their own
 *   13: its own photo, and the next page's, bigger, on the page but cropped
 *       to a shape off it                              → its own
 *   14: the photo hidden on 13                         → that photo
 *   15: a photo placed beside the page, then everything shrunk to half,
 *       which brings it onto the page                  → that photo
 *   16: a photo in a drawing placed beside the page    → none
 *   17: a photo placed beside the page                 → none
 * The background shows on 3 pages: too many to be any recipe's. Pages 1 and
 * 2 also have text whose words look like drawing instructions.
 */
async function photoBook() {
  const { PDFName } = await import('../docs/js/vendor/pdf-lib.esm.min.js');
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const pic = (label, w, h, jpeg = true) => ctx.register(ctx.stream(new TextEncoder().encode(label),
    { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, ...(jpeg ? { Filter: 'DCTDecode' } : {}) }));
  const place = (name, x = 50, y = 50, w = 200, h = 150) => `q ${w} 0 0 ${h} ${x} ${y} cm /${name} Do Q`;
  // Text that, read as instructions, would crop everything after it to a speck.
  const fake = 'BT /F1 12 Tf (a \\) 5 5 1 1 re W n) Tj ET';
  const background = pic('background', 2000, 3000);
  const shared = pic('shared', 600, 400);
  const spread = pic('spread', 1067, 1600);
  const neighbour = pic('neighbour', 900, 900);
  const offPage = `q -400 50 200 100 re W n ${place('Spread', -500, -800, 1067, 1600)} Q`;
  const pages = [
    [{ Photo: pic('photo-1', 400, 300), Icon: pic('icon', 50, 50) }, `${fake} ${place('Photo')} ${place('Icon')}`],
    [{ Bg: background, Fm: ctx.register(ctx.stream(place('Photo'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Resources: { XObject: { Photo: pic('photo-2', 300, 200) } } })) },
      `q ${place('Bg', 0, 0, 300, 300)} ${fake} /Fm Do Q`],
    [{ Bg: background }, place('Bg', 0, 0, 300, 300)],
    [{ Photo: pic('flate-4', 800, 800, false) }, place('Photo')],
    [{ Bg: background, Photo: pic('tiny-5', 100, 100) }, `${place('Bg', 0, 0, 300, 300)} ${place('Photo')}`],
    [{ Photo: shared }, place('Photo')],
    [{ Photo: shared }, place('Photo')],
    [{ Big: pic('big-8', 900, 600), Small: pic('small-8', 300, 200) }, `${place('Big')} ${place('Small')}`],
    [{ Spread: spread }, `q 50 50 200 100 re W n ${place('Spread', -100, -800, 1067, 1600)} Q`],
    [{ Photo: pic('own-10', 400, 300), Spread: spread }, `${place('Photo')} ${offPage}`],
    [{ Photo: pic('own-11', 400, 300), Spread: spread }, `${place('Photo')} ${offPage}`],
    [{ Photo: pic('own-12', 400, 300), Spread: spread }, `${place('Photo')} ${offPage}`],
    [{ Photo: pic('own-13', 400, 300), Next: neighbour }, `${place('Photo')} q -100 0 m -50 0 l -50 50 l h W* n ${place('Next')} Q`],
    [{ Photo: neighbour }, place('Photo')],
    [{ Photo: pic('scaled-15', 400, 300) }, `q 0.5 0 0 0.5 0 0 cm ${place('Photo', 400, 50)} Q`],
    [{ Fm: ctx.register(ctx.stream(place('Photo'), { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 300], Matrix: [1, 0, 0, 1, 0, -400], Resources: { XObject: { Photo: pic('beside-16', 400, 300) } } })) },
      '/Fm Do'],
    [{ Photo: pic('beside-17', 400, 300) }, place('Photo', 320, 50)],
  ];
  for (const [xobjects, draw] of pages) {
    const page = doc.addPage([300, 300]);
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(draw)));
    page.node.set(PDFName.of('Resources'), ctx.obj({ XObject: xobjects }));
  }
  return doc.save();
}

test("each page's own photo is found, leaving out backgrounds, icons, hidden pictures and ones that aren't JPEGs", async () => {
  const doc = await openPdf(await photoBook());
  const found = await findPhotos(doc);
  const text = (b) => new TextDecoder().decode(b);
  assert.deepEqual(found.map((f) => [f.page, text(f.bytes)]), [
    [1, 'photo-1'], [2, 'photo-2'], [6, 'shared'], [7, 'shared'], [8, 'big-8'],
    [9, 'spread'], [10, 'own-10'], [11, 'own-11'], [12, 'own-12'], [13, 'own-13'], [14, 'neighbour'],
    [15, 'scaled-15'],
  ]);
  assert.equal(PHOTO_MIN_EDGE, 150);
  assert.equal(PHOTO_MAX_PAGES, 2);
});

test("a recipe's photo is kept at its own place", () => {
  assert.equal(photoPath('b-1', 7), 'b-1/t/7.jpg');
});

test('pages are taken three at a time, each page on its own, stopping at the end or the size cap', async () => {
  const doc = await openPdf(await book(23));
  const first = await nextPages(doc, 1);
  assert.equal(CHUNK_PAGES, 3);
  assert.deepEqual(first.map((p) => p.page), [1, 2, 3]);
  assert.deepEqual(await widths(first[2].bytes), [3], 'each page is its own PDF');
  assert.deepEqual((await nextPages(doc, 22)).map((p) => p.page), [22, 23], 'the end of the book');
  assert.deepEqual((await nextPages(doc, 5, { pages: 5 })).map((p) => p.page), [5, 6, 7, 8, 9]);

  const one = first[0].bytes.length;
  assert.deepEqual((await nextPages(doc, 1, { maxBytes: one * 2.5 })).map((p) => p.page), [1, 2], 'stops before going over');
  assert.deepEqual((await nextPages(doc, 1, { maxBytes: 1 })).map((p) => p.page), [1], 'always at least one page');
});

test('each chunk starts on the page the last one ended on', async () => {
  const doc = await openPdf(await book(12));
  const pages = async (last) => (await nextChunk(doc, last)).map((p) => p.page);
  assert.deepEqual(await pages(0), [1, 2, 3], 'the first chunk starts at the beginning');
  assert.deepEqual(await pages(3), [3, 4, 5]);
  assert.deepEqual(await pages(9), [9, 10, 11]);
  assert.deepEqual(await pages(11), [11, 12]);
  assert.deepEqual(await pages(12), [12], 'the last page alone');
});

test('when pages are too big to share a chunk, the next chunk moves on instead of reading the last page again', async () => {
  const doc = await openPdf(await book(6));
  const oneEach = { maxBytes: (await cutPages(doc, [1])).length * 1.5 };
  const pages = async (last) => (await nextChunk(doc, last, oneEach)).map((p) => p.page);
  assert.deepEqual(await pages(0), [1]);
  assert.deepEqual(await pages(1), [2]);
  assert.deepEqual(await pages(5), [6]);
  assert.deepEqual(await pages(6), [6], 'the end of the book');
});

test('a page is kept at the same place by the page and the server', () => {
  assert.equal(pagePath('b-1', 7), 'b-1/p/7.pdf');
  assert.equal(serverPagePath('b-1', 7), pagePath('b-1', 7));
});

test('a recipe is read from its page up to where the next one starts, three pages at most', () => {
  const recipes = [{ title: 'A', page: 10 }, { title: 'B', page: 10 }, { title: 'C', page: 12 }, { title: 'D', page: 30 }];
  assert.deepEqual(recipePages(recipes, 10, 40), { from: 10, to: 11 });
  assert.deepEqual(recipePages(recipes, 12, 40), { from: 12, to: 14 }, `${MAX_RECIPE_PAGES} pages at most`);
  assert.deepEqual(recipePages(recipes, 30, 31), { from: 30, to: 31 }, 'not past the end of the book');
  assert.deepEqual(recipePages(recipes, 40, 40), { from: 40, to: 40 });
  assert.deepEqual(recipePages(recipes, 11, 40), { from: 11, to: 11 }, 'a page the list missed, just before the next recipe');
  assert.deepEqual(recipePages([], 5, 40), { from: 5, to: 7 });
});

test('the edit page is sent the book, the pages and the recipe, and reads the pages back', () => {
  const b = { id: 'b-1', page_count: 40, recipes: [{ title: 'Mac & Cheese', page: 10 }, { title: 'Next', page: 11 }] };
  const link = makeRecipeLink(b, 10, 'Mac & Cheese');
  assert.equal(link, '/edit.html?cookbook=b-1&from=10&to=10&recipe=Mac+%26+Cheese');
  const params = new URL(link, 'https://x').searchParams;
  assert.equal(params.get('recipe'), 'Mac & Cheese');
  assert.deepEqual(pagesFromLink(params), [10]);
  assert.equal(makeRecipeLink(b, 20), '/edit.html?cookbook=b-1&from=20&to=22', 'no name for a page picked by hand');
  assert.deepEqual(pagesFromLink(new URLSearchParams('from=20&to=22')), [20, 21, 22]);
  assert.deepEqual(pagesFromLink(new URLSearchParams('from=5')), [5]);
  for (const bad of ['', 'from=0', 'from=x', 'from=5&to=4', 'from=5&to=8', 'from=2.5']) {
    assert.equal(pagesFromLink(new URLSearchParams(bad)), null, bad);
  }
});

test('a book is named from its file, and says how far finding its recipes has got', () => {
  assert.equal(titleFromFile('High_Protein-Meals.pdf'), 'High Protein Meals');
  assert.equal(titleFromFile('Anabolic Cookbook 2.PDF'), 'Anabolic Cookbook 2');
  assert.equal(titleFromFile('.pdf'), 'Cookbook');
  assert.equal(progressLabel({ page_count: 80, read_through: 20, recipes: [{}] }), '1 recipe so far · looked through 20 of 80 pages');
  assert.equal(progressLabel({ page_count: 80, read_through: 80, recipes: [{}, {}] }), '2 recipes');
  assert.equal(progressLabel({ page_count: 80, read_through: 0, recipes: [] }), '0 recipes so far · looked through 0 of 80 pages');
});

test('searching a book matches every word of the title', () => {
  const r = [{ title: 'Chicken Burrito Bowl', page: 1 }, { title: 'Chicken Alfredo', page: 2 }, { title: 'Beef Bowl', page: 3 }];
  assert.deepEqual(filterRecipes(r, 'bowl chicken').map((x) => x.page), [1]);
  assert.deepEqual(filterRecipes(r, '  ').map((x) => x.page), [1, 2, 3]);
  assert.deepEqual(filterRecipes(null, 'x'), []);
});

test('reading from a cookbook tells Gemini which recipe, or the first on the page', () => {
  assert.match(cookbookNote('Turkey Chili'), /only the recipe called "Turkey Chili"/);
  assert.match(cookbookNote(''), /first recipe that starts on the first page/);
  assert.match(cookbookNote(null), /first recipe that starts on the first page/);
});
