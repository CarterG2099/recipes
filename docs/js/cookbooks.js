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
 * request, but it is slow on PDFs: five cookbook pages ran past the reader's
 * 110 seconds, while three took about 20.
 */
export const CHUNK_PAGES = 3;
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

/**
 * A new PDF of just these pages (1-based), in order, with only what they show.
 * Some books keep every photo in one bundle that all their pages point to, so a
 * page copied as it is carries the whole book with it (a 27 MB book gave 27 MB
 * pages). The book itself is left as it was.
 */
export async function cutPages(doc, pages) {
  const lib = await pdfLib();
  const undo = [];
  const seen = new Set();
  try {
    for (const p of pages) {
      const { node } = doc.getPage(p - 1);
      // Resources() also finds resources the page takes from the book's page tree.
      trimResources(lib, doc.context, node, node.Resources(), instructions(lib, doc.context, node.Contents()), undo, seen);
    }
    const out = await lib.PDFDocument.create();
    const copied = await out.copyPages(doc, pages.map((p) => p - 1));
    for (const page of copied) out.addPage(page);
    return await out.save();
  } finally {
    for (const step of undo.reverse()) step();
  }
}

const NAME = String.raw`([^\s/\[\]()<>{}%]+)`;
/** How a page's drawing instructions use photos and drawings (/Im3 Do) and fonts (/F1 12 Tf). */
const USES = { XObject: new RegExp(String.raw`/${NAME}\s+Do\b`, 'g'), Font: new RegExp(String.raw`/${NAME}\s+[-+\d.]+\s+Tf\b`, 'g') };
const unescapeName = (s) => s.replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

/** A page's or drawing's instructions as text, or null when they can't be read. */
function instructions(lib, context, contents) {
  const streams = [];
  const add = (obj) => {
    const o = context.lookup(obj);
    if (o instanceof lib.PDFArray) o.asArray().forEach(add);
    else if (o) streams.push(o);
  };
  add(contents);
  let text = '';
  for (const s of streams) {
    let bytes;
    try {
      bytes = s instanceof lib.PDFRawStream ? lib.decodePDFRawStream(s).decode() : s.getContents();
    } catch (_) {
      return null;
    }
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    text += '\n';
  }
  return text;
}

/**
 * Point `owner` (a page, or a drawing on it) at a copy of its resources with
 * only the photos, drawings and fonts its instructions use, looking inside the
 * drawings it uses too. `undo` collects how to put each one back.
 */
function trimResources(lib, context, owner, resources, text, undo, seen) {
  const { PDFName, PDFDict, PDFStream } = lib;
  const key = PDFName.of('Resources');
  if (!resources || text === null) return;
  const trimmed = resources.clone(context);
  for (const [kind, uses] of Object.entries(USES)) {
    const all = resources.lookupMaybe(PDFName.of(kind), PDFDict);
    if (!all) continue;
    const kept = context.obj({});
    for (const [, raw] of text.matchAll(uses)) {
      const name = PDFName.of(unescapeName(raw));
      const ref = all.get(name);
      if (!ref) continue;
      kept.set(name, ref);
      const form = context.lookup(ref);
      if (kind === 'XObject' && form instanceof PDFStream && !seen.has(form)
          && form.dict.get(PDFName.of('Subtype')) === PDFName.of('Form')) {
        seen.add(form);
        const own = context.lookupMaybe(form.dict.get(key), PDFDict);
        trimResources(lib, context, form.dict, own, instructions(lib, context, ref), undo, seen);
      }
    }
    trimmed.set(PDFName.of(kind), kept);
  }
  const before = owner.get(key);
  owner.set(key, trimmed);
  undo.push(() => (before ? owner.set(key, before) : owner.delete(key)));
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
export const pagePath = (bookId, page) => `${bookId}/p/${page}.pdf`;

/** Where the small copy of a page's photo is kept, shown beside its recipes. */
export const photoPath = (bookId, page) => `${bookId}/t/${page}.jpg`;

/** A picture narrower or shorter than this is an icon or a divider, not a dish. */
export const PHOTO_MIN_EDGE = 150;
/** A picture on more pages than this is background art or a border, not a recipe's photo. */
export const PHOTO_MAX_PAGES = 2;
/** The small copies: this many pixels on the longest side. */
export const THUMB_EDGE = 400;
export const THUMB_QUALITY = 0.7;

/** The words, numbers and names in a page's instructions, skipping text and inline pictures. */
function* tokens(s) {
  const DELIM = /[\s/[\]()<>{}%]/;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '%') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i++; continue; }
    if (ch === '(') {
      let depth = 1;
      for (i++; i < s.length && depth; i++) {
        if (s[i] === '\\') i++;
        else if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
      }
      continue;
    }
    // Text written as <hex> needs no skipping: its digits can't spell an instruction this follows.
    if (ch === '/') {
      let j = i + 1;
      while (j < s.length && !DELIM.test(s[j])) j++;
      yield { name: unescapeName(s.slice(i + 1, j)) };
      i = j;
      continue;
    }
    if (DELIM.test(ch)) { i++; continue; }
    let j = i;
    while (j < s.length && !DELIM.test(s[j])) j++;
    const word = s.slice(i, j);
    i = j;
    if (word === 'ID') {
      // An inline picture's data runs to EI, and may hold anything.
      const end = /\sEI(?=\s|$)/g;
      end.lastIndex = i;
      i = end.exec(s) ? end.lastIndex : s.length;
    } else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) yield { num: Number(word) };
    else yield { op: word };
  }
}

const times = (m, n) => [
  m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
  m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
  m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
/** The box around some points: [left, bottom, right, top]. */
const around = (points) => [
  Math.min(...points.map((p) => p[0])), Math.min(...points.map((p) => p[1])),
  Math.max(...points.map((p) => p[0])), Math.max(...points.map((p) => p[1])),
];
const overlap = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const corners = (m, [x0, y0, x1, y1]) => [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
/** Narrower or shorter than this on the page, in points, and a picture can't be seen. */
const MIN_SHOWN = 1;
const shows = (box) => box[2] - box[0] >= MIN_SHOWN && box[3] - box[1] >= MIN_SHOWN;

/**
 * Every picture a page or drawing shows, looking inside the drawings it uses.
 * A picture counts only where some of it is on the page: books laid out as
 * spreads draw a photo on its neighbouring pages too, cropped to a box off
 * their edge, where it can't be seen. Follows where each drawing is placed
 * and what it is cropped to; any cropping shape counts as the box around it.
 */
function picturesOn(lib, context, resources, text, out, start, depth = 0) {
  const { PDFName, PDFDict, PDFStream, PDFArray } = lib;
  const all = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  if (!all || text === null || depth > 8) return;
  const nums = (obj) => (obj instanceof PDFArray ? obj.asArray().map((n) => context.lookup(n)?.asNumber?.() ?? 0) : null);
  let state = start;
  const saved = [];
  let path = [];
  let clipNext = false;
  let args = [];
  for (const t of tokens(text)) {
    if (!('op' in t)) { args.push(t); continue; }
    const n = args.map((a) => a.num ?? 0);
    switch (t.op) {
      case 'q': saved.push(state); break;
      case 'Q': state = saved.pop() ?? state; break;
      case 'cm': if (n.length >= 6) state = { ...state, ctm: times(n.slice(-6), state.ctm) }; break;
      case 'm': case 'l': path.push(apply(state.ctm, n[0], n[1])); break;
      case 'c': path.push(apply(state.ctm, n[0], n[1]), apply(state.ctm, n[2], n[3]), apply(state.ctm, n[4], n[5])); break;
      case 'v': case 'y': path.push(apply(state.ctm, n[0], n[1]), apply(state.ctm, n[2], n[3])); break;
      case 're': path.push(...corners(state.ctm, [n[0], n[1], n[0] + n[2], n[1] + n[3]])); break;
      case 'W': case 'W*': clipNext = true; break;
      case 'n': case 'f': case 'F': case 'f*': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*':
        if (clipNext && path.length) state = { ...state, clip: overlap(state.clip, around(path)) };
        path = [];
        clipNext = false;
        break;
      case 'Do': {
        const name = args.at(-1)?.name;
        const ref = name && all.get(PDFName.of(name));
        const obj = ref && context.lookup(ref);
        if (!(obj instanceof PDFStream)) break;
        const subtype = obj.dict.get(PDFName.of('Subtype'));
        if (subtype === PDFName.of('Image')) {
          if (shows(overlap(state.clip, around(corners(state.ctm, [0, 0, 1, 1]))))) out.add(obj);
        } else if (subtype === PDFName.of('Form')) {
          const ctm = times(nums(context.lookup(obj.dict.get(PDFName.of('Matrix')))) ?? [1, 0, 0, 1, 0, 0], state.ctm);
          const bbox = nums(context.lookup(obj.dict.get(PDFName.of('BBox'))));
          const clip = bbox ? overlap(state.clip, around(corners(ctm, bbox))) : state.clip;
          picturesOn(lib, context, context.lookupMaybe(obj.dict.get(PDFName.of('Resources')), PDFDict) ?? resources,
            instructions(lib, context, ref), out, { ctm, clip }, depth + 1);
        }
        break;
      }
      default: break;
    }
    args = [];
  }
}

/**
 * Each page's own photo, as the JPEG it is stored as: the biggest JPEG picture
 * that shows on the page, is at least PHOTO_MIN_EDGE on both sides, and shows
 * on no more than PHOTO_MAX_PAGES pages. Pages without one are left out.
 * Returns [{ page, bytes }].
 */
export async function findPhotos(doc) {
  const lib = await pdfLib();
  const { PDFName, PDFArray, PDFRawStream } = lib;
  const context = doc.context;
  const perPage = doc.getPages().map((page) => {
    const out = new Set();
    const { x, y, width, height } = page.getCropBox();
    const start = { ctm: [1, 0, 0, 1, 0, 0], clip: [x, y, x + width, y + height] };
    picturesOn(lib, context, page.node.Resources(), instructions(lib, context, page.node.Contents()), out, start);
    return out;
  });
  const pagesUsing = new Map();
  for (const pictures of perPage) for (const p of pictures) pagesUsing.set(p, (pagesUsing.get(p) ?? 0) + 1);
  const size = (pic, key) => context.lookup(pic.dict.get(PDFName.of(key)))?.asNumber?.() ?? 0;
  const found = [];
  perPage.forEach((pictures, i) => {
    let best = null;
    let bestArea = 0;
    for (const pic of pictures) {
      const w = size(pic, 'Width');
      const h = size(pic, 'Height');
      if (!(pic instanceof PDFRawStream) || !isJpegFilter(pic.dict.get(PDFName.of('Filter')), PDFName, PDFArray)) continue;
      if (w < PHOTO_MIN_EDGE || h < PHOTO_MIN_EDGE || pagesUsing.get(pic) > PHOTO_MAX_PAGES) continue;
      if (w * h > bestArea) { best = pic; bestArea = w * h; }
    }
    if (best) found.push({ page: i + 1, bytes: best.contents });
  });
  return found;
}

/** A small JPEG of a photo, or null when this browser can't open it. Browser only. */
export async function makeThumb(bytes, { edge = THUMB_EDGE, quality = THUMB_QUALITY } = {}) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  } catch (_) {
    return null;
  }
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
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
