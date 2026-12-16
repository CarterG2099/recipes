/**
 * The Cookbooks page: uploading a book, queueing it in chunks for the server
 * to read (and carrying on after a stop), showing what the server has found,
 * opening the PDF, and making one of its recipes on the edit page from just
 * its pages. Supabase, Storage and the server are faked (see fakes.mjs); the
 * PDFs are real ones.
 */
import { test, expect } from '@playwright/test';
import { PDFDocument, PDFName, pushGraphicsState, popGraphicsState, drawObject } from '../docs/js/vendor/pdf-lib.esm.min.js';
import { setUp, ORIGIN, SUPABASE, DRAFT } from './fakes.mjs';

/** A book whose page n is 200 + n points wide, so a cut-out page can be told apart. */
async function bookPdf(pages) {
  const doc = await PDFDocument.create();
  for (let n = 1; n <= pages; n++) doc.addPage([200 + n, 300]).drawText(`Page ${n}`);
  return Buffer.from(await doc.save());
}
/** Which pages of the book a base64 PDF the page sent holds. */
const pagesIn = async (base64) => (await PDFDocument.load(Buffer.from(base64, 'base64'))).getPages().map((p) => p.getWidth() - 200);

const BOOK = {
  id: 'b-1', title: 'High Protein Meals', file_path: 'b-1.pdf', page_count: 23, read_through: 23,
  recipes: [
    { title: 'Protein Pancakes', page: 3 },
    { title: 'Chicken Burrito Bowl', page: 8 },
    { title: 'Turkey Chili', page: 9 },
    { title: 'Egg Bites', page: 20 },
  ],
  photo_pages: [],
  created_at: '2026-12-01T00:00:00Z',
};
const SIGNED = `${SUPABASE}/storage/v1/object/sign/cookbooks/b-1.pdf?token=t`;

test('cookbooks: the main page links to Cookbooks for editors', async ({ page }) => {
  await setUp(page);
  await page.goto(`${ORIGIN}/`);
  await page.getByRole('link', { name: /Cookbooks/ }).click();
  await expect(page.getByRole('heading', { name: /Cookbooks/ }).first()).toBeVisible();
  await expect(page.getByText('No cookbooks yet.')).toBeVisible();
});

/** Which pages the page files stored for book `id` hold, in upload order. */
const pageUploads = (calls, id) => calls.bookUploads.filter((u) => u.name.startsWith(`${id}/p/`)).map((u) => Number(u.name.match(/(\d+)\.pdf$/)[1]));

test('cookbooks: an uploaded book is stored a page at a time and queued in chunks that share a page', async ({ page }) => {
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  await page.locator('input[x-ref="bookPick"]').setInputFiles({ name: 'High_Protein-Meals.pdf', mimeType: 'application/pdf', buffer: await bookPdf(12) });

  await expect(page.getByRole('heading', { name: '📖 High Protein Meals' })).toBeVisible();
  await expect(page.locator('.book-progress > span:visible')).toContainText('looked through 0 of 12 pages so far. You can close this page; it keeps going.');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeHidden();

  // Stored privately under its id, then saved as a row with its page count.
  const [{ insert }] = calls.cookbookWrites;
  expect(insert).toEqual({ id: expect.any(String), title: 'High Protein Meals', file_path: `${insert.id}.pdf`, page_count: 12 });
  expect(calls.bookUploads[0].name).toBe(`${insert.id}.pdf`);
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html?book=${insert.id}`);

  // Three pages a chunk, each starting on the last one's final page.
  expect(calls.chunkInserts).toEqual([
    { cookbook_id: insert.id, from_page: 1, to_page: 3 },
    { cookbook_id: insert.id, from_page: 3, to_page: 5 },
    { cookbook_id: insert.id, from_page: 5, to_page: 7 },
    { cookbook_id: insert.id, from_page: 7, to_page: 9 },
    { cookbook_id: insert.id, from_page: 9, to_page: 11 },
    { cookbook_id: insert.id, from_page: 11, to_page: 12 },
  ]);
  expect(pageUploads(calls, insert.id)).toEqual([1, 2, 3, 3, 4, 5, 5, 6, 7, 7, 8, 9, 9, 10, 11, 11, 12]);
  const pageFile = calls.db.bookFiles[`${insert.id}/p/7.pdf`];
  expect(await pagesIn(Buffer.from(pageFile).toString('base64')), 'each page is its own PDF').toEqual([7]);
  expect(calls.bookUploads.slice(1).every((u) => u.upsert), 'a page cut short can be stored again').toBe(true);
  expect(calls.bookDownloads, 'the copy already in the browser is used').toEqual([]);
  // The page saves no recipes itself; it only notes the book has no photos.
  await expect.poll(() => calls.cookbookWrites.slice(1)).toEqual([{ update: insert.id, photo_pages: [] }]);

  await expect(page.getByRole('link', { name: 'Open the PDF' })).toHaveAttribute('href', `${SUPABASE}/storage/v1/object/sign/cookbooks/${insert.id}.pdf?token=t`);
});

test('cookbooks: an open book shows what the server has found as it goes', async ({ page }) => {
  await page.clock.install();
  const reading = { ...BOOK, read_through: 0, recipes: [] };
  const calls = await setUp(page, {
    cookbooks: [reading],
    chunks: [{ cookbook_id: 'b-1', from_page: 1, to_page: 5 }, { cookbook_id: 'b-1', from_page: 20, to_page: 23 }],
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.locator('.book-progress > span:visible')).toContainText('looked through 0 of 23 pages so far');
  expect(calls.chunkInserts, 'already queued to the end').toEqual([]);
  expect(calls.bookDownloads, 'so the book is not even downloaded').toEqual([]);

  // The server reads a chunk; the page picks it up on its next look.
  Object.assign(calls.db.cookbooks[0], { read_through: 5, recipes: [{ title: 'Protein Pancakes', page: 3 }] });
  await page.clock.fastForward(30_000);
  await expect(page.locator('.book-progress > span:visible')).toContainText('looked through 5 of 23 pages so far');
  await expect(page.locator('.cookbook-recipe')).toHaveCount(1);

  // Done: the progress goes, and so does the looking.
  Object.assign(calls.db.cookbooks[0], { read_through: 23, recipes: BOOK.recipes, skipped: [{ from: 9, to: 12 }, { from: 15, to: 15 }] });
  await page.clock.fastForward(30_000);
  await expect(page.locator('.cookbook-recipe')).toHaveCount(4);
  await expect(page.locator('.book-progress')).toBeHidden();
  await expect(page.locator('.book-skipped')).toContainText("Couldn't read pages 9–12, page 15. A recipe there can still be made from its page below.");
  const looks = calls.bookReads.length;
  await page.clock.runFor(120_000);
  await page.waitForTimeout(300);   // time for any look the clock set off to reach the fake
  expect(calls.bookReads.length, 'stops looking once done').toBe(looks);
});

/**
 * A book whose pages all point at one bundle holding every page's photo, as
 * some cookbooks are made; page n shows only photo n. `sizes` gives each
 * photo's size in bytes (raw pixels, 1 pixel high).
 */
async function bundledBook(sizes) {
  const { PDFName } = await import('../docs/js/vendor/pdf-lib.esm.min.js');
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const photos = {};
  sizes.forEach((bytes, i) => {
    const pixels = new Uint8Array(bytes - (bytes % 3)).map((_, j) => (j * 7 + i * 13) % 253);
    photos[`Im${i + 1}`] = ctx.register(ctx.stream(pixels, { Type: 'XObject', Subtype: 'Image', Width: pixels.length / 3, Height: 1, ColorSpace: 'DeviceRGB', BitsPerComponent: 8 }));
  });
  const bundle = ctx.register(ctx.obj({ XObject: ctx.obj(photos) }));
  sizes.forEach((_, i) => {
    const page = doc.addPage([201 + i, 300]);
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.stream(`q 100 0 0 100 0 0 cm /Im${i + 1} Do Q`)));
    page.node.set(PDFName.of('Resources'), bundle);
  });
  return Buffer.from(await doc.save());
}

test('cookbooks: each page of a book whose pages share one bundle of photos is stored with just its own photo', async ({ page }) => {
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  const book = await bundledBook(Array(8).fill(200_000));
  expect(book.length).toBeGreaterThan(8 * 200_000);
  await page.locator('input[x-ref="bookPick"]').setInputFiles({ name: 'Fit Foodie.pdf', mimeType: 'application/pdf', buffer: book });
  await expect(page.locator('.book-progress > span:visible')).toContainText('in the background');
  const pages = calls.bookUploads.slice(1);
  expect(pages).toHaveLength(11);   // 8 pages, and pages 3, 5 and 7 again (each starts the next chunk)
  for (const p of pages) expect(p.size, p.name).toBeLessThan(300_000);
  expect(calls.chunkInserts.map((c) => [c.from_page, c.to_page])).toEqual([[1, 3], [3, 5], [5, 7], [7, 8]]);
});

test('cookbooks: a page still too big on its own is skipped and noted, and the chunks go around it', async ({ page }) => {
  const MB = 1024 * 1024;
  const book = await bundledBook([100_000, 100_000, 9 * MB, 100_000, 100_000, 9 * MB]);
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, page_count: 6, read_through: 0, recipes: [], skipped: [] }], bookFiles: { 'b-1.pdf': book } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.locator('.book-skipped')).toContainText("Couldn't read page 3, page 6.");
  await expect(page.locator('.book-progress > span:visible')).toContainText('in the background');
  expect(calls.chunkInserts.map((c) => [c.from_page, c.to_page])).toEqual([[1, 2], [4, 5]]);
  expect([...new Set(pageUploads(calls, 'b-1'))]).toEqual([1, 2, 4, 5]);
  const skips = calls.cookbookWrites.filter((w) => w.skipped);
  expect(skips.map((w) => w.skipped)).toEqual([[{ from: 3, to: 3 }], [{ from: 3, to: 3 }, { from: 6, to: 6 }]]);
  expect(skips[1].read_through, 'pages 1–5 are still waiting to be read').toBeUndefined();
});

test('cookbooks: a page already noted as too big is not noted again', async ({ page }) => {
  const book = await bundledBook([100_000, 100_000, 9 * 1024 * 1024, 100_000]);
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, page_count: 4, read_through: 2, recipes: [], skipped: [{ from: 3, to: 3 }] }], bookFiles: { 'b-1.pdf': book } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect.poll(() => calls.chunkInserts.length).toBe(1);
  expect(calls.chunkInserts[0]).toMatchObject({ from_page: 4, to_page: 4 });
  expect(calls.cookbookWrites).toEqual([]);
  await expect(page.locator('.book-skipped')).toContainText("Couldn't read page 3.");
});

test('cookbooks: a big last page that is all that is left finishes the book', async ({ page }) => {
  const MB = 1024 * 1024;
  const book = await bundledBook([100_000, 100_000, 9 * MB]);
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, page_count: 3, read_through: 2, recipes: [BOOK.recipes[0]], skipped: [] }], bookFiles: { 'b-1.pdf': book } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.locator('.book-progress')).toBeHidden();
  expect(calls.cookbookWrites).toEqual([{ update: 'b-1', skipped: [{ from: 3, to: 3 }], read_through: 3 }]);
  expect(calls.chunkInserts).toEqual([]);
});

test('cookbooks: a book with nothing queued clears page files left in the old folder first', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, page_count: 4, read_through: 2, recipes: [] }], bookFiles: { 'b-1.pdf': await bookPdf(4) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect.poll(() => calls.chunkInserts.length).toBe(1);
  expect(calls.bookRemovals).toEqual(['b-1/pages/1.pdf', 'b-1/pages/2.pdf', 'b-1/pages/3.pdf', 'b-1/pages/4.pdf']);
});

test('cookbooks: a book part queued before leaves the old folder alone', async ({ page }) => {
  const calls = await setUp(page, {
    cookbooks: [{ ...BOOK, page_count: 12, read_through: 0, recipes: [] }], bookFiles: { 'b-1.pdf': await bookPdf(12) },
    chunks: [{ cookbook_id: 'b-1', from_page: 1, to_page: 5 }],
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect.poll(() => calls.chunkInserts.length).toBe(4);
  expect(calls.bookRemovals).toEqual([]);
});

/** A real JPEG of `w`×`h`, drawn in the browser. */
async function jpeg(page, w, h) {
  const bytes = await page.evaluate(async ([w, h]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#c84'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#5a7'; ctx.fillRect(w / 4, h / 4, w / 2, h / 2);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, [w, h]);
  return new Uint8Array(bytes);
}

/**
 * Six pages; pages 2 and 4 have a photo of their own (1200×800), page 6 a
 * picture marked as a JPEG that the browser can't open, the rest only text.
 */
async function photoBook(page) {
  const photo = await jpeg(page, 1200, 800);
  const doc = await PDFDocument.create();
  for (let n = 1; n <= 6; n++) {
    const p = doc.addPage([200 + n, 300]);
    p.drawText(`Page ${n}`);
    if (n === 2 || n === 4) p.drawImage(await doc.embedJpg(photo), { x: 0, y: 100, width: 150, height: 100 });
  }
  const ctx = doc.context;
  const broken = ctx.register(ctx.stream(new Uint8Array(5000).fill(7),
    { Type: 'XObject', Subtype: 'Image', Width: 800, Height: 600, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' }));
  const last = doc.getPage(5);
  last.node.setXObject(PDFName.of('Broken'), broken);
  last.pushOperators(pushGraphicsState(), drawObject('Broken'), popGraphicsState());
  return Buffer.from(await doc.save());
}
const PHOTO_RECIPES = [{ title: 'Egg Bites', page: 2 }, { title: 'Turkey Chili', page: 3 }, { title: 'Protein Oats', page: 5 }];

test('cookbooks: a book\'s photos are found once, kept small, and shown beside its recipes', async ({ page }) => {
  await page.goto('about:blank');
  const book = await photoBook(page);
  const calls = await setUp(page, {
    cookbooks: [{ ...BOOK, page_count: 6, read_through: 6, recipes: PHOTO_RECIPES, photo_pages: null }], bookFiles: { 'b-1.pdf': book },
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);

  await expect.poll(() => calls.cookbookWrites).toEqual([{ update: 'b-1', photo_pages: [2, 4] }]);
  const photos = calls.bookUploads.filter((u) => u.name.startsWith('b-1/t/'));
  expect(photos.map((u) => u.name)).toEqual(['b-1/t/2.jpg', 'b-1/t/4.jpg']);
  for (const p of photos) expect(p.size, 'a small copy, not the 1200×800 photo').toBeLessThan(30_000);
  const thumb = calls.db.bookFiles['b-1/t/2.jpg'];
  const size = await page.evaluate(async (bytes) => {
    const b = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
    return [b.width, b.height];
  }, [...thumb.subarray(thumb.indexOf(Buffer.from([0xff, 0xd8])))]);
  expect(size).toEqual([400, 267]);

  const rows = page.locator('.cookbook-recipe');
  await expect(rows.nth(0).locator('.book-photo img')).toHaveAttribute('src', `${SUPABASE}/storage/v1/object/sign/cookbooks/b-1/t/2.jpg?token=t`);
  await expect(rows.nth(1).locator('.book-photo img'), 'its photo is on the next page').toHaveAttribute('src', /b-1\/t\/4\.jpg/);
  await expect(rows.nth(2).locator('.book-photo')).toBeHidden();
  await expect(rows.nth(0).locator('.book-photo')).toHaveAttribute('href', /#page=2$/);
  await expect(page.locator('.book-photos')).toBeHidden();
  expect(calls.bookDownloads).toEqual(['b-1.pdf']);

  // Next time, the saved photos are shown straight away and the book isn't downloaded.
  await page.reload();
  await expect(rows.nth(0).locator('.book-photo img')).toHaveAttribute('src', /b-1\/t\/2\.jpg/);
  expect(calls.bookDownloads).toEqual(['b-1.pdf']);
  expect(calls.cookbookWrites).toHaveLength(1);
});

test('cookbooks: photos that fail to save say so and are looked for again next time', async ({ page }) => {
  await page.goto('about:blank');
  const book = await photoBook(page);
  const calls = await setUp(page, {
    cookbooks: [{ ...BOOK, page_count: 6, read_through: 6, recipes: PHOTO_RECIPES, photo_pages: null }], bookFiles: { 'b-1.pdf': book },
    uploadFails: (name) => name === 'b-1/t/4.jpg',
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.getByRole('alert')).toContainText("Couldn't save the photos: storage is down. They'll be tried again next time you open this book.");
  expect(calls.cookbookWrites).toEqual([]);
  await expect(page.locator('.book-photo:visible')).toHaveCount(0);
});

test('cookbooks: a book with no photos of its own shows none and isn\'t looked through again', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, photo_pages: null }], bookFiles: { 'b-1.pdf': await bookPdf(23) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect.poll(() => calls.cookbookWrites).toEqual([{ update: 'b-1', photo_pages: [] }]);
  await expect(page.locator('.book-photo:visible')).toHaveCount(0);
  expect(calls.bookUploads).toEqual([]);
});

test('cookbooks: a book part read before carries on from where it got to', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, read_through: 4, recipes: [] }], bookFiles: { 'b-1.pdf': await bookPdf(23) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect.poll(() => calls.chunkInserts.length).toBe(10);
  expect(calls.chunkInserts.map((c) => [c.from_page, c.to_page])).toEqual([[4, 6], [6, 8], [8, 10], [10, 12], [12, 14], [14, 16], [16, 18], [18, 20], [20, 22], [22, 23]]);
  expect(pageUploads(calls, 'b-1')[0], 'its last page read is read again with the next').toBe(4);
  expect(calls.bookDownloads).toEqual(['b-1.pdf']);
});

test('cookbooks: queueing that stops says so, and "Try again" carries on from the same page', async ({ page }) => {
  const calls = await setUp(page, {
    cookbooks: [{ ...BOOK, page_count: 12, read_through: 0, recipes: [] }], bookFiles: { 'b-1.pdf': await bookPdf(12) },
    chunks: [{ cookbook_id: 'b-1', from_page: 1, to_page: 5 }], chunkError: 'network down',
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.getByRole('alert')).toContainText('Couldn\'t get the book ready to read: network down. Tap "Try again" to carry on.');
  await expect(page.locator('.book-progress > span:visible')).toContainText('Looked through 0 of 12 pages so far.');
  expect(calls.chunkInserts).toEqual([]);

  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('alert')).toBeHidden();
  await expect(page.locator('.book-progress > span:visible')).toContainText('in the background');
  expect(calls.chunkInserts.map((c) => [c.from_page, c.to_page])).toEqual([[5, 7], [7, 9], [9, 11], [11, 12]]);
  expect(calls.bookDownloads, 'downloaded once').toEqual(['b-1.pdf']);
});

test('cookbooks: the list shows each book and how far it has got', async ({ page }) => {
  await setUp(page, { cookbooks: [BOOK, { ...BOOK, id: 'b-2', title: 'Anabolic Kitchen', page_count: 80, read_through: 20, recipes: [BOOK.recipes[0]] }] });
  await page.goto(`${ORIGIN}/cookbooks.html`);
  const books = page.locator('.book-row');
  await expect(books).toHaveCount(2);
  await expect(books.nth(0)).toContainText('Anabolic Kitchen');
  await expect(books.nth(0)).toContainText('80 pages · 1 recipe so far · looked through 20 of 80 pages');
  await expect(books.nth(1)).toContainText('23 pages · 4 recipes');
  await books.nth(1).click();
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.locator('.cookbook-recipe')).toHaveCount(4);
});

test('cookbooks: a file that is not a PDF is turned away before uploading', async ({ page }) => {
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  const pick = page.locator('input[x-ref="bookPick"]');
  await pick.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hi') });
  await expect(page.getByRole('alert')).toHaveText('Please pick a PDF file.');
  await pick.setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not really a pdf') });
  await expect(page.getByRole('alert')).toHaveText("That file couldn't be opened as a PDF.");
  expect(calls.bookUploads).toEqual([]);
  expect(calls.cookbookWrites).toEqual([]);
});

test('cookbooks: searching a book narrows its recipes', async ({ page }) => {
  await setUp(page, { cookbooks: [BOOK] });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await page.getByPlaceholder('Search this book…').fill('chili');
  await expect(page.locator('.cookbook-recipe')).toHaveCount(1);
  await expect(page.locator('.cookbook-recipe')).toContainText('Turkey Chili');
  await expect(page.getByRole('link', { name: 'Open the PDF' })).toHaveAttribute('href', SIGNED);
});

test('cookbooks: "Make this one" reads just that recipe\'s pages into the edit form', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [BOOK], bookFiles: { 'b-1.pdf': await bookPdf(23) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await page.locator('.cookbook-recipe').filter({ hasText: 'Chicken Burrito Bowl' }).getByRole('link', { name: 'Make this one' }).click();

  await expect(page.locator('input[x-model="form.title"]')).toHaveValue(DRAFT.title);
  await expect(page.locator('textarea[x-model="form.notes"]')).toHaveValue('From High Protein Meals, page 8.');
  const [read] = calls.photoReads;
  expect({ ...read, images: undefined }).toEqual({ cookbook: true, recipe: 'Chicken Burrito Bowl' });
  expect(read.images.map((i) => i.mimeType)).toEqual(['application/pdf']);
  expect(await pagesIn(read.images[0].imageBase64), 'only its page: Turkey Chili starts on the next').toEqual([8]);
  expect(calls.inserts, 'nothing saved until it is checked').toEqual([]);
});

test('cookbooks: "Make this one" sends just that page\'s photo from a book whose pages share one bundle', async ({ page }) => {
  const book = await bundledBook(Array(10).fill(300_000));
  const calls = await setUp(page, { cookbooks: [{ ...BOOK, page_count: 10, recipes: [{ title: 'Turkey Chili', page: 4 }, { title: 'Next', page: 5 }] }], bookFiles: { 'b-1.pdf': book } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await page.getByRole('link', { name: 'Make this one' }).first().click();
  await expect(page.locator('input[x-model="form.title"]')).toHaveValue(DRAFT.title);
  const sent = Buffer.from(calls.photoReads[0].images[0].imageBase64, 'base64');
  expect(await pagesIn(sent.toString('base64'))).toEqual([4]);
  expect(sent.length, 'one photo, not all ten').toBeLessThan(400_000);
});

test('cookbooks: a recipe the list missed is made from a page typed in', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [BOOK], bookFiles: { 'b-1.pdf': await bookPdf(23) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  const box = page.getByRole('spinbutton', { name: 'Page' });
  await box.fill('30');
  await page.getByRole('button', { name: 'Go' }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a page from 1 to 23.');

  await box.fill('7');
  await page.getByRole('button', { name: 'Go' }).click();
  await expect(page.locator('textarea[x-model="form.notes"]')).toHaveValue('From High Protein Meals, page 7.');
  expect(calls.photoReads[0].recipe).toBeNull();
  expect(await pagesIn(calls.photoReads[0].images[0].imageBase64), 'stops before the next recipe').toEqual([7]);
});

test('cookbooks: the edit page says so when a book\'s pages can\'t be found', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [BOOK], bookFiles: { 'b-1.pdf': await bookPdf(23) } });
  await page.goto(`${ORIGIN}/edit.html?cookbook=b-1&from=40&to=40`);
  await expect(page.getByRole('alert')).toContainText("We couldn't find those pages. Go back to the cookbook and pick the recipe again.");
  await page.goto(`${ORIGIN}/edit.html?cookbook=nope&from=3&to=3`);
  await expect(page.getByRole('alert')).toContainText("We couldn't find those pages.");
  expect(calls.photoReads).toEqual([]);
});

test('cookbooks: a read that fails sends you back to the book to try again', async ({ page }) => {
  await setUp(page, { cookbooks: [BOOK], bookFiles: { 'b-1.pdf': await bookPdf(23) }, photoError: 'Image reader error (500): boom' });
  await page.goto(`${ORIGIN}/edit.html?cookbook=b-1&from=3&to=5&recipe=Protein+Pancakes`);
  await expect(page.getByRole('alert')).toContainText("We couldn't read that recipe just now. Go back to the cookbook and try again, or type it in.");
});

test('cookbooks: deleting a book removes its PDF, its row, the pages still waiting to be read and its photos', async ({ page }) => {
  const calls = await setUp(page, {
    cookbooks: [{ ...BOOK, read_through: 19, photo_pages: [3, 8] }], bookFiles: { 'b-1.pdf': await bookPdf(3) },
    chunks: [{ cookbook_id: 'b-1', from_page: 19, to_page: 23 }],
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete this cookbook' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html`);
  await expect(page.getByText('No cookbooks yet.')).toBeVisible();
  expect(calls.cookbookWrites).toEqual([{ delete: 'b-1' }]);
  expect(calls.bookRemovals).toEqual(['b-1.pdf', 'b-1/p/19.pdf', 'b-1/p/20.pdf', 'b-1/p/21.pdf', 'b-1/p/22.pdf', 'b-1/p/23.pdf', 'b-1/t/3.jpg', 'b-1/t/8.jpg']);
});

test('cookbooks: a book can be renamed, and the new name is kept', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [BOOK] });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  const box = page.getByRole('textbox', { name: 'Cookbook name' });

  // Cancel leaves it as it was.
  await page.getByRole('button', { name: 'Rename this cookbook' }).click();
  await expect(box).toHaveValue('High Protein Meals');
  await box.fill('Something else');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: '📖 High Protein Meals' })).toBeVisible();

  // An empty name is refused.
  await page.getByRole('button', { name: 'Rename this cookbook' }).click();
  await box.fill('   ');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toHaveText('Give the cookbook a name.');
  expect(calls.cookbookWrites).toEqual([]);

  await box.fill('  Anabolic Cookbook Vol. 2 ');
  await box.press('Enter');
  await expect(page.getByRole('heading', { name: '📖 Anabolic Cookbook Vol. 2' })).toBeVisible();
  await expect(page.getByRole('alert')).toBeHidden();
  await expect(page).toHaveTitle("Anabolic Cookbook Vol. 2 — Mom's Kitchen");
  expect(calls.cookbookWrites).toEqual([{ update: 'b-1', title: 'Anabolic Cookbook Vol. 2' }]);

  await page.goto(`${ORIGIN}/cookbooks.html`);
  await expect(page.locator('.book-row')).toContainText('Anabolic Cookbook Vol. 2');
});
