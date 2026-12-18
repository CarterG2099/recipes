// page.js — getting a recipe page. Many recipe blogs sit behind bot blockers:
// some turn away a request naming itself an importer, so it asks as an ordinary
// browser does, and some turn away anything from a server, so when the site
// refuses there are two more ways in: the Internet Archive's copy of the page,
// and Gemini opening the page itself. Kept apart from index.ts so the tests can
// run it.

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};
const PAGE_TIMEOUT_MS = 25_000;
const GEMINI_TIMEOUT_MS = 60_000;

/** Why a page couldn't be had: the site's answer (403 and the like), or 0 when it never answered. */
export class PageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** The page's HTML; throws a PageError saying what the site did. */
export async function fetchPage(url, { fetch = globalThis.fetch } = {}) {
  let resp;
  try {
    resp = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
  } catch (e) {
    throw new PageError(0, `no answer (${e?.name ?? "error"})`);
  }
  if (!resp.ok) throw new PageError(resp.status, `the site answered ${resp.status}`);
  return await resp.text();
}

/**
 * Where the Internet Archive keeps its latest copy of `url`, exactly as the site
 * sent it ("id_": without the archive's own bar and rewritten links), so its
 * recipe data reads the same.
 */
export const archiveUrl = (url) => `https://web.archive.org/web/2id_/${url}`;

/** The archived copy's HTML; throws a PageError when there isn't one. */
export const archivedPage = (url, options) => fetchPage(archiveUrl(url), options);

export const GEMINI_PROMPT = (url) =>
  `Open this recipe page and read the recipe on it: ${url}\n\n` +
  "Transcribe it faithfully: every ingredient line as written, in order, with " +
  "any sub-headings (\"For the sauce:\") as their own lines ending in a colon, " +
  "and every step in order. Do not invent anything the page doesn't say.\n\n" +
  "Return ONLY a JSON object with exactly these keys:\n" +
  '{"title": string, "ingredients": [string], "instructions": [string], ' +
  '"prep_time_minutes": number|null, "cook_time_minutes": number|null, "servings": string|null}\n' +
  'If you could not open the page or it has no recipe, return {"title": "", "ingredients": [], "instructions": []}.';

const stripFences = (s) => s.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
const lines = (v) => (Array.isArray(v) ? v.map((s) => String(s ?? "").trim()).filter(Boolean) : []);
const minutes = (v) => (Number.isInteger(v) && v > 0 ? v : null);

/** Did Gemini really open the page? Its answer says, for each address it tried. */
function opened(candidate) {
  const meta = candidate?.urlContextMetadata ?? candidate?.url_context_metadata;
  const urls = meta?.urlMetadata ?? meta?.url_metadata ?? [];
  return urls.some((u) => /SUCCESS$/.test(u?.urlRetrievalStatus ?? u?.url_retrieval_status ?? ""));
}

/**
 * The recipe at `url` as Gemini reads it from the page itself, or null when it
 * couldn't open the page or found no recipe there. An answer from a page it
 * didn't open could only be made up, so it is never used.
 */
export async function geminiReadsPage(url, { apiKey, models, fetch = globalThis.fetch }) {
  const body = JSON.stringify({
    contents: [{ parts: [{ text: GEMINI_PROMPT(url) }] }],
    tools: [{ url_context: {} }],
    generationConfig: { temperature: 0 },
  });
  for (const model of models) {
    let r, data;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body,
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      });
      if (r.ok) data = await r.json();
    } catch (_) {
      continue;
    }
    if (!r.ok) {
      if ([404, 429, 503].includes(r.status)) continue;
      return null;
    }
    const candidate = data?.candidates?.[0];
    if (!opened(candidate)) return null;
    let read;
    try {
      read = JSON.parse(stripFences((candidate.content?.parts ?? []).map((p) => p.text ?? "").join("")));
    } catch (_) {
      return null;
    }
    const draft = {
      title: String(read?.title ?? "").trim(),
      ingredients: lines(read?.ingredients),
      instructions: lines(read?.instructions),
      prep_time_minutes: minutes(read?.prep_time_minutes),
      cook_time_minutes: minutes(read?.cook_time_minutes),
      servings: read?.servings == null || read.servings === "" ? null : String(read.servings),
    };
    return draft.ingredients.length || draft.instructions.length ? draft : null;
  }
  return null;
}
