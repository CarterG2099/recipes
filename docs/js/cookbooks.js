/**
 * cookbooks.js — cookbook PDFs kept apart from the recipe list.
 *
 * A book is uploaded once to the private `cookbooks` bucket, and the browser
 * also stores it a page at a time and queues the pages in chunks. The
 * read-cookbooks function then has Gemini look through one chunk every couple
 * of minutes, even with the page closed, and keeps the list of recipes it
 * finds with the book. Picking one cuts just its pages out of
 * the PDF and reads them like any other PDF import, so the edit form opens with
 * a draft to check and save.
 *
 * Pages are counted by their place in the PDF (1 is the first page of the
 * file), not the numbers printed on them, so they can be cut out again.
 */

export const BUCKET = 'cookbooks';

/** The bucket takes PDFs up to 50 MB, the largest a free Supabase project allows. */
export const MAX_BYTES = 50 * 1024 * 1024;

/**
 * Pages per chunk the server reads at once. Gemini can take up to 20 MB in a
 * request, but a big one can run past the function's 150-second limit, so
 * chunks are kept small.
 */
export const CHUNK_PAGES = 5;
export const CHUNK_BYTES = 8 * 1024 * 1024;

/** Pages read for a recipe, at most: one that runs longer is rare in a cookbook. */
export const MAX_RECIPE_PAGES = 3;

const pdfLib = () => import('./vendor/pdf-lib.esm.min.js');

/** The PDF, ready for its pages to be counted and cut. Throws when it isn't a PDF. */
export async function openPdf(bytes) {
  const { PDFDocument } = await pdfLib();
  return PDFDocument.load(bytes, { ignoreEncryption: true });
}

/** Photos are shrunk to this many pixels on their longest side: plenty for a phone screen. */
export const SHRINK_EDGE = 1600;
export const SHRINK_QUALITY = 0.7;
/** Photos smaller than this are left alone; shrinking them saves next to nothing. */
export const SHRINK_MIN_BYTES = 100 * 1024;

const isJpegFilter = (filter, PDFName, PDFArray) => {
  if (filter === PDFName.of('DCTDecode')) return true;
  return filter instanceof PDFArray && filter.size() === 1 && filter.get(0) === PDFName.of('DCTDecode');
};

/**
 * Shrink the photos in a book so it fits in storage: each JPEG photo is scaled
 * down to SHRINK_EDGE pixels on its longest side and saved again at
 * SHRINK_QUALITY. Text and drawings are left exactly as they are. Photos stored
 * any other way, and ones a browser can't open, are left alone too. Changes
 * `doc` in place; save it afterwards. Returns how many photos were shrunk.
 * Browser only (it draws on a canvas).
 */
export async function shrinkPdf(doc, { edge = SHRINK_EDGE, quality = SHRINK_QUALITY, minBytes = SHRINK_MIN_BYTES, onProgress } = {}) {
  const { PDFName, PDFArray, PDFRawStream, PDFNumber } = await pdfLib();
  const name = (s) => PDFName.of(s);
  const photos = doc.context.enumerateIndirectObjects().filter(([, obj]) => obj instanceof PDFRawStream
    && obj.dict.get(name('Subtype')) === name('Image')
    && isJpegFilter(obj.dict.get(name('Filter')), PDFName, PDFArray)
    && obj.contents.length >= minBytes);
  let shrunk = 0;
  for (const [i, [ref, obj]] of photos.entries()) {
    onProgress?.(i + 1, photos.length);
    let bitmap;
    try {
      bitmap = await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' }));
    } catch (_) {
      continue;   // a JPEG this browser can't open stays as it is
    }
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h);
    bitmap.close();
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (bytes.length >= obj.contents.length) continue;
    // The browser hands back RGB whatever the photo was (CMYK, grey, a colour
    // profile), so the old colour settings go with the old pixels. A soft mask
    // is its own image and still lines up, as PDF stretches it to fit.
    const dict = { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' };
    const smask = obj.dict.get(name('SMask'));
    if (smask) dict.SMask = smask;
    const replacement = doc.context.stream(bytes, dict);
    replacement.dict.set(name('Length'), PDFNumber.of(bytes.length));
    doc.context.assign(ref, replacement);
    shrunk += 1;
  }
  return shrunk;
}

/** A size in MB, to one decimal place. */
export function megabytes(bytes) {
  return (Math.round(bytes / 1024 / 1024 * 10) / 10).toString();
}

/** A new PDF of just these pages (1-based), in order. */
export async function cutPages(doc, pages) {
  const { PDFDocument } = await pdfLib();
  const out = await PDFDocument.create();
  const copied = await out.copyPages(doc, pages.map((p) => p - 1));
  for (const page of copied) out.addPage(page);
  return out.save();
}

/**
 * The next pages to look through from `from`, each as its own one-page PDF so
 * Gemini can be told which page is which: up to `pages` of them, stopping
 * early once they come to `maxBytes`. Always at least one page.
 */
export async function nextPages(doc, from, { pages = CHUNK_PAGES, maxBytes = CHUNK_BYTES } = {}) {
  const last = doc.getPageCount();
  const out = [];
  let size = 0;
  for (let page = from; page <= last && out.length < pages; page++) {
    const bytes = await cutPages(doc, [page]);
    if (out.length && size + bytes.length > maxBytes) break;
    out.push({ page, bytes });
    size += bytes.length;
  }
  return out;
}

/**
 * The pages of the chunk after one ending on page `last` (0 for none yet). It
 * starts on that same page, so a recipe whose title ends one chunk is read
 * with the rest of it, unless that page is too big to share a chunk.
 */
export async function nextChunk(doc, last, sizes) {
  if (!last) return nextPages(doc, 1, sizes);
  const pages = await nextPages(doc, last, sizes);
  return pages.length > 1 || last >= doc.getPageCount() ? pages : nextPages(doc, last + 1, sizes);
}

/** Where a page of a book is kept while it waits to be read (read-cookbooks has the same). */
export const pagePath = (bookId, page) => `${bookId}/pages/${page}.pdf`;

/**
 * The pages to read for the recipe starting on `page`: up to the page before
 * the next recipe starts, and no more than MAX_RECIPE_PAGES or the book's end.
 */
export function recipePages(recipes, page, pageCount) {
  const next = (recipes ?? []).map((r) => r.page).filter((p) => p > page).sort((a, b) => a - b)[0];
  const to = Math.min(next ? next - 1 : Infinity, page + MAX_RECIPE_PAGES - 1, pageCount);
  return { from: page, to: Math.max(page, to) };
}

/** Where the edit page reads a recipe from a book. */
export function makeRecipeLink(book, page, title = '') {
  const { from, to } = recipePages(book.recipes, page, book.page_count);
  const q = new URLSearchParams({ cookbook: book.id, from: String(from), to: String(to) });
  if (title) q.set('recipe', title);
  return `/edit.html?${q}`;
}

/** The pages the edit page was sent to read, or null when they don't make sense. */
export function pagesFromLink(params) {
  const from = Number(params.get('from'));
  const to = Number(params.get('to') || from);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from >= MAX_RECIPE_PAGES) return null;
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

/** A title from the file's name: "High_Protein-Meals.pdf" is "High Protein Meals". */
export function titleFromFile(name) {
  return String(name ?? '').replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Cookbook';
}

/** How far finding the recipes has got, for the book's row. */
export function progressLabel(book) {
  const n = (book.recipes ?? []).length;
  const found = `${n} ${n === 1 ? 'recipe' : 'recipes'}`;
  if (book.read_through >= book.page_count) return found;
  return `${found} so far · looked through ${book.read_through} of ${book.page_count} pages`;
}

/** Recipes whose title has every word searched for. */
export function filterRecipes(recipes, search) {
  const words = String(search ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return (recipes ?? []).filter((r) => words.every((w) => r.title.toLowerCase().includes(w)));
}
