/**
 * cookbooks.js — cookbook PDFs kept apart from the recipe list.
 *
 * A book is uploaded once to the private `cookbooks` bucket. Gemini then looks
 * through it a few pages at a time and lists the recipes it starts on each page,
 * and the list is kept with the book. Picking one cuts just its pages out of
 * the PDF and reads them like any other PDF import, so the edit form opens with
 * a draft to check and save.
 *
 * Pages are counted by their place in the PDF (1 is the first page of the
 * file), not the numbers printed on them, so they can be cut out again.
 */

export const BUCKET = 'cookbooks';

/** The bucket takes PDFs up to 50 MB, the largest a free Supabase project allows. */
export const MAX_BYTES = 50 * 1024 * 1024;

/** Pages sent per look through the book. */
export const PAGES_PER_READ = 10;

/** Gemini takes up to 20 MB in one request, and base64 adds a third. */
export const MAX_READ_BYTES = 12 * 1024 * 1024;

/** Pages read for a recipe, at most: one that runs longer is rare in a cookbook. */
export const MAX_RECIPE_PAGES = 3;

const pdfLib = () => import('./vendor/pdf-lib.esm.min.js');

/** The PDF, ready for its pages to be counted and cut. Throws when it isn't a PDF. */
export async function openPdf(bytes) {
  const { PDFDocument } = await pdfLib();
  return PDFDocument.load(bytes, { ignoreEncryption: true });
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
export async function nextPages(doc, from, { pages = PAGES_PER_READ, maxBytes = MAX_READ_BYTES } = {}) {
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

const sameRecipe = (a, b) => a.page === b.page && a.title.toLowerCase() === b.title.toLowerCase();

/**
 * The book's list with what was found on pages `from`–`to` added: in page
 * order, each recipe once. Anything said to be outside those pages is dropped.
 */
export function addFound(recipes, found, from, to) {
  const all = [...(recipes ?? [])];
  for (const r of found ?? []) {
    const title = String(r?.title ?? '').trim();
    const page = Number(r?.page);
    if (!title || !Number.isInteger(page) || page < from || page > to) continue;
    const entry = { title, page };
    if (!all.some((x) => sameRecipe(x, entry))) all.push(entry);
  }
  return all.sort((a, b) => a.page - b.page);
}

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
