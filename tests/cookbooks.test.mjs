/**
 * Cookbooks: cutting pages out of a book, keeping the list of recipes found in
 * it, which pages a recipe is read from, and import-photo's cookbook prompts.
 * The PDFs are real ones made with the same pdf-lib the page uses.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from '../docs/js/vendor/pdf-lib.esm.min.js';
import {
  openPdf, cutPages, nextPages, addFound, recipePages, makeRecipeLink, pagesFromLink, titleFromFile,
  progressLabel, filterRecipes, MAX_RECIPE_PAGES,
} from '../docs/js/cookbooks.js';
import { CONTENTS_PROMPT, cookbookNote, contentsParts, cleanContents } from '../supabase/functions/import-photo/cookbook.js';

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

test('a book is looked through ten pages at a time, each page on its own, stopping at the end or the size cap', async () => {
  const doc = await openPdf(await book(23));
  const first = await nextPages(doc, 1);
  assert.deepEqual(first.map((p) => p.page), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(await widths(first[3].bytes), [4], 'each page is its own PDF');
  assert.deepEqual((await nextPages(doc, 21)).map((p) => p.page), [21, 22, 23], 'the end of the book');
  assert.deepEqual((await nextPages(doc, 5, { pages: 3 })).map((p) => p.page), [5, 6, 7]);

  const one = first[0].bytes.length;
  assert.deepEqual((await nextPages(doc, 1, { maxBytes: one * 2.5 })).map((p) => p.page), [1, 2], 'stops before going over');
  assert.deepEqual((await nextPages(doc, 1, { maxBytes: 1 })).map((p) => p.page), [1], 'always at least one page');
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

test('import-photo labels each page with its number and keeps only recipes on those pages', () => {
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

test('reading from a cookbook tells Gemini which recipe, or the first on the page', () => {
  assert.match(cookbookNote('Turkey Chili'), /only the recipe called "Turkey Chili"/);
  assert.match(cookbookNote(''), /first recipe that starts on the first page/);
  assert.match(cookbookNote(null), /first recipe that starts on the first page/);
});
