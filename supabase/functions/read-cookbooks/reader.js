// reader.js — read-cookbooks' work, kept apart from the Deno wiring so the tests
// can run it: asking Gemini which recipes start on a chunk of a book's pages,
// and the steps of reading one chunk (the daily cap, retries, splitting a chunk
// that takes too long, and tidying up after it).

/** Reads allowed a day, well inside Gemini's free tier. */
export const DAILY_READS = 200;
/** How long to wait once Gemini says it's out of quota or busy. */
export const PAUSE_MINUTES = 60;
/** A chunk that fails this many times for other reasons is skipped. */
export const MAX_TRIES = 3;
/** Give up on Gemini before the function's 150-second limit. */
export const READ_DEADLINE_MS = 110_000;

export const CONTENTS_PROMPT =
  "You are looking through pages of a cookbook to list its recipes. Each page " +
  "is given as its own PDF, right after a label with its page number (\"Page " +
  "37\"). List every recipe that starts on one of these pages, with the page " +
  "number from that label, never the number printed on the page. A recipe " +
  "starts where its title is, usually followed by ingredients. Skip the cover, " +
  "contents, index, introductions, and anything without ingredients. Use the " +
  "recipe's title as printed, in normal capitalization, without page numbers " +
  "or decoration.\n\n" +
  "Return ONLY a JSON object: {\"recipes\": [{\"title\": string, \"page\": number}]}. " +
  "Use {\"recipes\": []} when none start on these pages.";

/** Where a page of a book is kept while it waits to be read. */
export const pagePath = (bookId, page) => `${bookId}/pages/${page}.pdf`;

/** The request parts for listing recipes: the prompt, then each page's label and PDF. */
export function contentsParts(pages) {
  return [
    { text: CONTENTS_PROMPT },
    ...pages.flatMap((p) => [
      { text: `Page ${p.page}:` },
      { inline_data: { mime_type: "application/pdf", data: p.imageBase64 } },
    ]),
  ];
}

/** The recipes Gemini listed, keeping only titled ones on the pages it was given. */
export function cleanContents(extracted, pages) {
  const given = new Set(pages.map((p) => p.page));
  const list = Array.isArray(extracted?.recipes) ? extracted.recipes : [];
  return list
    .map((r) => ({ title: String(r?.title ?? "").trim(), page: Number(r?.page) }))
    .filter((r) => r.title && given.has(r.page));
}

const sameRecipe = (a, b) => a.page === b.page && a.title.toLowerCase() === b.title.toLowerCase();

/**
 * The book's list with what was found on pages `from`–`to` added: in page
 * order, each recipe once. Anything said to be outside those pages is dropped.
 * Chunks share a page, so the same recipe is often found twice.
 */
export function addFound(recipes, found, from, to) {
  const all = [...(recipes ?? [])];
  for (const r of found ?? []) {
    const title = String(r?.title ?? "").trim();
    const page = Number(r?.page);
    if (!title || !Number.isInteger(page) || page < from || page > to) continue;
    const entry = { title, page };
    if (!all.some((x) => sameRecipe(x, entry))) all.push(entry);
  }
  return all.sort((a, b) => a.page - b.page);
}

/** Why a read failed: "busy" (quota or overload: wait), "timeout" (too much at once) or "error". */
export class ReadError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

const stripFences = (s) => s.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();

/**
 * Ask Gemini for the recipes on these pages, trying each model in turn: 503
 * retries the same model once, 404 and 429 move on to the next, anything else
 * stops. All of it has to finish before `deadline` (an AbortSignal).
 */
export async function askGemini(pages, { apiKey, models, fetch = globalThis.fetch, deadline }) {
  const body = JSON.stringify({
    contents: [{ parts: contentsParts(pages) }],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  });
  let last = { status: 0, detail: "" };
  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let r;
      try {
        r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: deadline },
        );
      } catch (e) {
        if (deadline?.aborted) throw new ReadError("timeout", "Gemini took too long");
        last = { status: 0, detail: String(e) };
        continue;
      }
      if (r.ok) {
        const data = await r.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
        try {
          return cleanContents(JSON.parse(stripFences(text)), pages);
        } catch (_) {
          throw new ReadError("error", `Gemini's answer wasn't a list (${data?.candidates?.[0]?.finishReason ?? "empty"})`);
        }
      }
      last = { status: r.status, detail: (await r.text()).slice(0, 300) };
      if (r.status === 503) continue;
      if (r.status === 404 || r.status === 429) break;
      throw new ReadError("error", `Gemini ${r.status}: ${last.detail}`);
    }
  }
  const busy = last.status === 429 || last.status === 503;
  throw new ReadError(busy ? "busy" : "error", `Gemini ${last.status}: ${last.detail}`);
}

/** The pages of `chunk` that no other waiting chunk of the book still needs. */
export function pagesDone(chunk, others) {
  const pages = [];
  for (let p = chunk.from_page; p <= chunk.to_page; p++) {
    if (!others.some((o) => o.from_page <= p && p <= o.to_page)) pages.push(p);
  }
  return pages;
}

/**
 * Read the next waiting chunk, if there is one and today's reads allow it.
 * `db` and `ask` do the talking to Supabase and Gemini (see index.ts):
 *   db.claim()                      → the next chunk, marked as being read, or null
 *   db.takeRead(cap)                → false once today's cap is reached or the reader is paused
 *   db.pause(minutes), db.release(chunk, tries), db.shorten(chunk, to), db.addChunk(row)
 *   db.book(id)                     → { id, recipes, read_through, skipped } or null
 *   db.saveBook(id, change), db.removeChunk(chunk), db.chunksOf(bookId)
 *   db.pages(bookId, from, to)      → [{ page, imageBase64 }]
 *   db.removePages(bookId, pages)
 *   ask(pages)                      → the recipes found; throws a ReadError
 * Returns what happened, for the log.
 */
export async function readNext(db, ask) {
  const chunk = await db.claim();
  if (!chunk) return { status: "idle" };
  if (!(await db.takeRead(DAILY_READS))) {
    await db.release(chunk, chunk.tries);
    return { status: "waiting" };
  }
  const where = { book: chunk.cookbook_id, from: chunk.from_page, to: chunk.to_page };
  let found;
  try {
    found = await ask(await db.pages(chunk.cookbook_id, chunk.from_page, chunk.to_page));
  } catch (e) {
    if (e?.kind === "busy") {
      await db.pause(PAUSE_MINUTES);
      await db.release(chunk, chunk.tries);
      return { status: "busy", ...where };
    }
    if (e?.kind === "timeout" && chunk.to_page > chunk.from_page) {
      // Too many pages at once: read them as two chunks, still sharing a page.
      const mid = Math.floor((chunk.from_page + chunk.to_page) / 2);
      await db.addChunk({ cookbook_id: chunk.cookbook_id, from_page: mid + 1 < chunk.to_page ? mid : mid + 1, to_page: chunk.to_page });
      await db.shorten(chunk, mid);
      return { status: "split", ...where, mid };
    }
    const tries = chunk.tries + 1;
    if (tries < MAX_TRIES) {
      await db.release(chunk, tries);
      return { status: "failed", ...where, error: String(e?.message ?? e) };
    }
    const book = await db.book(chunk.cookbook_id);
    if (book) {
      await db.saveBook(book.id, {
        read_through: Math.max(book.read_through, chunk.to_page),
        skipped: [...(book.skipped ?? []), { from: chunk.from_page, to: chunk.to_page }],
      });
    }
    await finish(db, chunk);
    return { status: "skipped", ...where, error: String(e?.message ?? e) };
  }
  const book = await db.book(chunk.cookbook_id);
  if (!book) return { status: "gone", ...where };
  await db.saveBook(book.id, {
    recipes: addFound(book.recipes, found, chunk.from_page, chunk.to_page),
    read_through: Math.max(book.read_through, chunk.to_page),
  });
  await finish(db, chunk);
  return { status: "read", ...where, found: found.length };
}

async function finish(db, chunk) {
  await db.removeChunk(chunk);
  const pages = pagesDone(chunk, await db.chunksOf(chunk.cookbook_id));
  if (pages.length) await db.removePages(chunk.cookbook_id, pages);
}
