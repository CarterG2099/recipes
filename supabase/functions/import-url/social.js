// social.js — a recipe from an Instagram or Facebook post. Meta only gives a
// post's caption to registered apps, and usually wants a server to log in, so
// this reads the preview text the post's page carries for link previews
// (og:description), which often holds the caption, sometimes cut short. When
// Instagram sends its web app's shell instead (as it does for /share/ links),
// the post is found (see askAsImporter) and its caption looked for on its own
// page and its embed page (see postCaption).
// Gemini turns it into a draft (caption.js). Kept apart from index.ts so the
// tests can run it.

import { BROWSER_HEADERS } from "./page.js";
import { decodeEntities } from "./entities.js";
import { replyFromCaption } from "./caption.js";

const TIMEOUT_MS = 20_000;

/** "Instagram" or "Facebook" for a link to either, else null. */
export function metaSite(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch (_) {
    return null;
  }
  const on = (d) => host === d || host.endsWith(`.${d}`);
  if (on("instagram.com")) return "Instagram";
  if (on("facebook.com") || on("fb.watch") || on("fb.com")) return "Facebook";
  return null;
}

/** A <meta property|name="key" content="…"> value, attributes in either order. */
function metaContent(html, key) {
  const k = key.replace(/[.:]/g, "\\$&");
  const m = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${k}["'][^>]+content=["']([^"']*)["']`, "i")) ||
    html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${k}["']`, "i"));
  return m ? decodeEntities(m[1]) : "";
}

/**
 * The caption and creator from a post page's preview text. Instagram's reads
 * `12 likes, 3 comments - raecooks on December 1, 2026: "the caption"`, so
 * the caption and name are taken out of that; anything else is used whole.
 */
export function captionFromPreview(html) {
  const text = metaContent(String(html), "og:description");
  const ig = text.match(/^[\s\S]*? - ([^\s]+) on [^:]+: ["“]([\s\S]*?)["”]?\.?$/);
  if (ig) return { caption: ig[2].trim(), author: ig[1] };
  return { caption: text.trim(), author: null };
}

/**
 * The post's code in an Instagram link (/p/CODE, /reel/CODE, /tv/CODE), or
 * null. The log-in page names the post it was sent from (?next=/reel/CODE/).
 */
export function instagramCode(url) {
  const m = String(url ?? "").match(/instagram\.com\/(?:[^/?#]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/i);
  if (m) return m[1];
  const next = String(url ?? "").match(/[?&]next=([^&#]+)/);
  if (!next) return null;
  let path;
  try {
    path = decodeURIComponent(next[1]);
  } catch (_) {
    return null;
  }
  const n = path.match(/^\/(?:[^/?#]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/i);
  return n ? n[1] : null;
}

/**
 * The post's code from inside an Instagram page that names it, and where it was
 * found: { code, from }, or null. A share link (/share/…) answers with the web
 * app's shell rather than redirecting, so the address has no code but the page
 * usually does: its canonical link or og:url, else the shortcode in its data.
 */
export function instagramCodeInPage(html) {
  const page = String(html);
  for (const key of ["canonical", "og:url"]) {
    const tag = key === "canonical"
      ? page.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i) ||
        page.match(/<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i)
      : page.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i) ||
        page.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i);
    const code = tag ? instagramCode(decodeEntities(tag[1])) : null;
    if (code) return { code, from: key };
  }
  const data = page.match(/\\?"(?:shortcode|code)\\?"\s*:\s*\\?"([A-Za-z0-9_-]{6,})\\?"/);
  if (data) return { code: data[1], from: "data" };
  return null;
}

/**
 * A share link (/share/…) asked again as what we are, a recipe importer, and
 * without following redirects: link previews in messaging apps show these
 * posts, so Instagram answers some non-browser requests with a redirect to the
 * post or with its preview text. { code, caption, author } from whichever it gave.
 */
export const IMPORTER_HEADERS = {
  "User-Agent": "MomsKitchenRecipeImporter/1.0 (+https://recipes.cartergividen.com)",
  "Accept": "text/html,application/xhtml+xml",
};

export async function askAsImporter(url, fetch) {
  let r;
  try {
    r = await fetch(url, { headers: IMPORTER_HEADERS, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    console.error("import-url Instagram", `as importer: no answer (${e?.name ?? "error"})`);
    return { code: null, caption: "", author: null };
  }
  const location = r.headers?.get?.("location") ?? "";
  let html = "";
  if (r.ok) html = await r.text();
  const { caption, author } = html ? captionFromPreview(html) : { caption: "", author: null };
  const code = instagramCode(location) || (html ? instagramCodeInPage(html)?.code ?? null : null);
  console.error("import-url Instagram", `as importer: ${r.status}${location ? ` to ${location}` : ""}, ${html.length} chars, preview ${caption ? "found" : "missing"}, code ${code ?? "none"}`);
  return { code, caption, author };
}

/** An Instagram share link (/share/…, /share/reel/…), which doesn't name its post. */
export function isInstagramShare(url) {
  let u;
  try {
    u = new URL(url);
  } catch (_) {
    return false;
  }
  return u.protocol === "https:" && /^(?:www\.|m\.)?instagram\.com$/i.test(u.hostname) &&
    /^\/share\/(?:(?:p|reels?)\/)?[A-Za-z0-9_-]+\/?$/.test(u.pathname);
}

/**
 * The post a share link stands for, as https://www.instagram.com/p/CODE/, or
 * null: where it forwards a browser, else the post its page names, else what
 * it tells a link previewer (askAsImporter). For playing its video on the
 * recipe page (the tiktok-video function), since Instagram's player needs the code.
 */
export async function postFromShareLink(url, { fetch = globalThis.fetch } = {}) {
  if (!isInstagramShare(url)) return null;
  let code = null;
  try {
    const r = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    // Still at a share link isn't a post (/share/reel/X's X is the share's own code).
    const landed = isInstagramShare(r.url) ? "" : r.url;
    code = instagramCode(landed) || (r.ok ? instagramCodeInPage(await r.text())?.code ?? null : null);
  } catch (_) { /* Instagram didn't answer; ask as a previewer instead */ }
  if (!code) code = (await askAsImporter(url, fetch)).code;
  return code ? `https://www.instagram.com/p/${code}/` : null;
}

export const embedUrl = (code) => `https://www.instagram.com/p/${code}/embed/captioned/`;

/** The caption and account from an Instagram embed page, or an empty caption. */
export function captionFromEmbed(html) {
  const block = String(html).match(/<div class=["']Caption["'][^>]*>([\s\S]*?)<div class=["']CaptionComments["']/i);
  if (!block) return { caption: "", author: null };
  const user = block[1].match(/<a[^>]+class=["']CaptionUsername["'][^>]*>([\s\S]*?)<\/a>/i);
  const text = block[1]
    .replace(/<a[^>]+class=["']CaptionUsername["'][^>]*>[\s\S]*?<\/a>/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  const caption = text.split("\n").map((l) => decodeEntities(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { caption, author: user ? decodeEntities(user[1].replace(/<[^>]+>/g, "")) || null : null };
}

/** A JSON string's raw contents (between the quotes) turned back into text. */
function jsonText(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch (_) {
    return "";
  }
}

/**
 * Every caption in the data Instagram puts in its pages, in order, each once:
 * posts' edge_media_to_caption first, then caption objects' text. A post page
 * carries other posts' captions too (suggested reels and the like), so which
 * is this post's is for the caller to tell (see sameCaption). The data is
 * sometimes itself inside a JavaScript string, so its quotes come escaped;
 * that is undone first.
 */
export function captionsFromData(html) {
  const pages = [String(html)];
  if (pages[0].includes('\\"')) pages.push(pages[0].replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  const text = '"text"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"';
  // The un-escaped copy only when the page as it is has none: un-escaping
  // plain data would cut captions short at their own quotes.
  for (const page of pages) {
    const found = [];
    for (const re of [
      new RegExp(`"edge_media_to_caption"\\s*:\\s*\\{\\s*"edges"\\s*:\\s*\\[\\s*\\{\\s*"node"\\s*:\\s*\\{[^{}]*?${text}`, "g"),
      new RegExp(`"caption"\\s*:\\s*\\{[^{}]*?${text}`, "g"),
    ]) {
      for (const m of page.matchAll(re)) {
        const caption = jsonText(m[1]).trim();
        if (caption && !found.includes(caption)) found.push(caption);
      }
    }
    if (found.length) return found;
  }
  return [];
}

/** The first caption in the page data, or "" (see captionsFromData). */
export const captionFromData = (html) => captionsFromData(html)[0] ?? "";

const plain = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Is `full` the caption the preview text is a shortened copy of? Its opening
 * words (up to 40 letters and digits' worth) have to be the same.
 */
export function sameCaption(full, preview) {
  const start = plain(preview).slice(0, 40).trim();
  return start.length > 0 && plain(full).startsWith(start);
}

/** What a post page held, for the log: its size and which kinds of caption it had. */
function described(html) {
  const page = String(html);
  return `${page.length} chars, preview ${captionFromPreview(page).caption ? "yes" : "no"}, Caption block ${/class=["']Caption["']/.test(page) ? "yes" : "no"}, caption data ${captionFromData(page) ? "yes" : "no"}`;
}

/**
 * The caption of the post with this code: its own page asked for as an
 * importer, then as a browser, then its embed page; from each, the full
 * caption in its data, else its caption block, else its preview text.
 * { caption, author }, the caption "" when none had it.
 */
export async function postCaption(code, fetch) {
  const post = `https://www.instagram.com/p/${code}/`;
  const tries = [
    ["post as importer", post, IMPORTER_HEADERS],
    ["post as browser", post, BROWSER_HEADERS],
    ["embed", embedUrl(code), BROWSER_HEADERS],
  ];
  for (const [name, address, headers] of tries) {
    let r;
    try {
      r = await fetch(address, { headers, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      console.error("import-url Instagram", `${name}: no answer (${e?.name ?? "error"})`);
      continue;
    }
    if (!r.ok) {
      console.error("import-url Instagram", `${name}: ${r.status}`);
      continue;
    }
    const html = await r.text();
    console.error("import-url Instagram", `${name}: ${r.status} at ${r.url || address}, ${described(html)}`);
    // The full caption in the page data first: the preview text is a copy
    // made for link previews, sometimes cut short. The data holds other
    // posts' captions too, so with a preview to go by, only the one it is a
    // copy of is used; with none matching, the preview is.
    const preview = captionFromPreview(html);
    const embedded = captionFromEmbed(html);
    const all = captionsFromData(html);
    const data = preview.caption ? all.find((c) => sameCaption(c, preview.caption)) : all[0];
    if (preview.caption && all.length && !data) {
      console.error("import-url Instagram", `${name}: none of the ${all.length} captions in the data match the preview; using the preview`);
    }
    const used = data ? { caption: data, author: preview.author || embedded.author }
      : embedded.caption ? embedded : preview.caption ? preview : null;
    if (used) {
      console.error("import-url Instagram", `${name}: caption from ${data ? "data" : embedded.caption ? "Caption block" : "preview"}: "${used.caption.slice(0, 60).replace(/\s+/g, " ")}"`);
      return used;
    }
  }
  return { caption: "", author: null };
}

/** An Instagram or Facebook link read into a reply for import-url (see replyFromCaption). */
export async function readMetaPost(url, { apiKey, models, fetch = globalThis.fetch }) {
  const site = metaSite(url);
  let caption = "", author = null, link = url, landed = url, found = null;
  try {
    const r = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    landed = r.url || url;
    if (r.ok) {
      const html = await r.text();
      ({ caption, author } = captionFromPreview(html));
      const title = (html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "").trim();
      console.error("import-url", site, `page ${r.status} at ${landed}, ${html.length} chars, title "${title}", preview ${caption ? "found" : "missing"}`);
      if (site === "Instagram" && !caption && !instagramCode(landed)) {
        found = instagramCodeInPage(html);
        const paths = [...new Set([...html.matchAll(/\/(?:p|reels?|tv)\/([A-Za-z0-9_-]{6,})/g)].map((m) => m[1]))].slice(0, 5);
        console.error("import-url", site, `code in page: ${found ? `${found.code} (${found.from})` : "none"}; post paths seen: ${paths.join(", ") || "none"}`);
      }
    } else console.error("import-url", site, `the site answered ${r.status} at ${landed}`);
  } catch (e) {
    console.error("import-url", site, `no answer (${e?.name ?? "error"})`);
  }
  let code = site === "Instagram" && !caption ? instagramCode(landed) || instagramCode(url) || found?.code : null;
  if (site === "Instagram" && !caption && !code) {
    const asked = await askAsImporter(url, fetch);
    ({ caption, author } = asked);
    code = caption ? null : asked.code;
  }
  if (code) {
    ({ caption, author } = await postCaption(code, fetch));
    link = `https://www.instagram.com/p/${code}/`;
  }
  if (site === "Instagram" && !caption) {
    return { status: 422, body: { error: "Instagram didn't let us read that post" } };
  }
  return replyFromCaption({ caption, author, link, site }, { apiKey, models, fetch });
}
