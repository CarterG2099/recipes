// page.js — fetching a recipe page the way a browser would. Many recipe blogs
// sit behind bot blockers that turn away a request naming itself an importer,
// so it asks as an ordinary browser does. Kept apart from index.ts so the tests
// can run it.

export const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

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
    resp = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow" });
  } catch (e) {
    throw new PageError(0, `no answer (${e?.name ?? "error"})`);
  }
  if (!resp.ok) throw new PageError(resp.status, `the site answered ${resp.status}`);
  return await resp.text();
}
