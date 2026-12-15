/**
 * The Cookbooks page: uploading a book, finding the recipes in it a batch of
 * pages at a time (and carrying on after a stop), opening the PDF, and making
 * one of its recipes on the edit page from just its pages. Supabase, Storage
 * and the reader are faked (see fakes.mjs); the PDFs are real ones.
 */
import { test, expect } from '@playwright/test';
import { PDFDocument } from '../docs/js/vendor/pdf-lib.esm.min.js';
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

test('cookbooks: an uploaded book is looked through ten pages at a time, saving after each, and lists its recipes', async ({ page }) => {
  const calls = await setUp(page);
  await page.goto(`${ORIGIN}/cookbooks.html`);
  await page.locator('input[x-ref="bookPick"]').setInputFiles({ name: 'High_Protein-Meals.pdf', mimeType: 'application/pdf', buffer: await bookPdf(23) });

  await expect(page.getByRole('heading', { name: '📖 High Protein Meals' })).toBeVisible();
  const rows = page.locator('.cookbook-recipe');
  await expect(rows).toHaveCount(5);
  await expect(page.locator('.card-title-note')).toHaveText('5 found');
  await expect(rows.nth(0)).toContainText('Recipe on page 1');
  await expect(rows.nth(4)).toContainText('Recipe on page 21');
  await expect(page.getByRole('button', { name: /Keep looking|Find the recipes/ })).toHaveCount(0);

  // Stored privately under its id, then saved as a row with its page count.
  expect(calls.bookUploads).toHaveLength(1);
  const [{ insert }] = calls.cookbookWrites;
  expect(insert).toEqual({ id: expect.any(String), title: 'High Protein Meals', file_path: `${insert.id}.pdf`, page_count: 23 });
  expect(calls.bookUploads[0].name).toBe(`${insert.id}.pdf`);
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html?book=${insert.id}`);

  // Ten pages, ten pages, then the last three; each page its own one-page PDF.
  expect(calls.contentsReads.map((b) => b.pages.map((p) => p.page))).toEqual([
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [11, 12, 13, 14, 15, 16, 17, 18, 19, 20], [21, 22, 23],
  ]);
  expect(await pagesIn(calls.contentsReads[1].pages[3].imageBase64)).toEqual([14]);
  expect(calls.bookDownloads, 'the copy already in the browser is used').toEqual([]);
  expect(calls.cookbookWrites.slice(1).map((w) => [w.read_through, w.recipes.length])).toEqual([[10, 2], [20, 4], [23, 5]]);

  // The PDF opens from a link, at a recipe's page too.
  await expect(page.getByRole('link', { name: 'Open the PDF' })).toHaveAttribute('href', `${SUPABASE}/storage/v1/object/sign/cookbooks/${insert.id}.pdf?token=t`);
  await expect(rows.nth(1).getByRole('link', { name: 'page 6' })).toHaveAttribute('href', /#page=6$/);
});

test('cookbooks: a look that stops says so and carries on from the same page', async ({ page }) => {
  const half = { ...BOOK, read_through: 0, recipes: [] };
  let busy = true;
  const calls = await setUp(page, {
    cookbooks: [half], bookFiles: { 'b-1.pdf': await bookPdf(23) },
    contents: (body) => (body.pages[0].page === 11 && busy
      ? { error: 'The reader is busy right now — please try again in a moment.' }
      : { recipes: [{ title: `Found on ${body.pages[0].page}`, page: body.pages[0].page }] }),
  });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  await expect(page.getByText('Looked through 0 of 23 pages so far.')).toBeVisible();
  await page.getByRole('button', { name: 'Find the recipes' }).click();

  await expect(page.getByRole('alert')).toContainText('The reader is busy right now. Tap "Keep looking" in a minute');
  await expect(page.getByText('Looked through 10 of 23 pages so far.')).toBeVisible();
  await expect(page.locator('.cookbook-recipe')).toHaveCount(1);
  expect(calls.bookDownloads).toEqual(['b-1.pdf']);

  busy = false;
  await page.getByRole('button', { name: 'Keep looking' }).click();
  await expect(page.locator('.cookbook-recipe')).toHaveCount(3);
  await expect(page.getByRole('alert')).toBeHidden();
  expect(calls.contentsReads.map((b) => b.pages[0].page)).toEqual([1, 11, 11, 21]);
  expect(calls.bookDownloads, 'downloaded once').toEqual(['b-1.pdf']);
  expect(calls.cookbookWrites.at(-1)).toMatchObject({ update: 'b-1', read_through: 23 });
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

test('cookbooks: deleting a book removes its PDF and its row', async ({ page }) => {
  const calls = await setUp(page, { cookbooks: [BOOK], bookFiles: { 'b-1.pdf': await bookPdf(3) } });
  await page.goto(`${ORIGIN}/cookbooks.html?book=b-1`);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete this cookbook' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/cookbooks.html`);
  await expect(page.getByText('No cookbooks yet.')).toBeVisible();
  expect(calls.cookbookWrites).toEqual([{ delete: 'b-1' }]);
  expect(calls.bookRemovals).toEqual(['b-1.pdf']);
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
