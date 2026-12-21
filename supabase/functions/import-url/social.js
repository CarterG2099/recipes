// social.js — a recipe from an Instagram or Facebook post. Meta only gives a
// post's caption to registered apps, and usually wants a server to log in, so
// this reads the preview text the post's page carries for link previews
// (og:description), which often holds the caption, sometimes cut short. When
// Instagram sends its log-in page instead, the post's embed page (the one other
// sites show a post with) is tried, as it carries the caption without a login.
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
    try {
      const r = await fetch(embedUrl(code), { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (r.ok) ({ caption, author } = captionFromEmbed(await r.text()));
      console.error("import-url", site, `embed ${r.status}, caption ${caption ? "found" : "missing"}`);
    } catch (e) {
      console.error("import-url", site, `embed: no answer (${e?.name ?? "error"})`);
    }
    link = `https://www.instagram.com/p/${code}/`;
  }
  if (site === "Instagram" && !caption) {
    return { status: 422, body: { error: "Instagram didn't let us read that post" } };
  }
  return replyFromCaption({ caption, author, link, site }, { apiKey, models, fetch });
}
