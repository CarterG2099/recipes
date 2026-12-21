// social.js — a recipe from an Instagram or Facebook post. Meta only gives a
// post's caption to registered apps, and usually wants a server to log in, so
// this reads the preview text the post's page carries for link previews
// (og:description), which often holds the caption, sometimes cut short.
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

/** An Instagram or Facebook link read into a reply for import-url (see replyFromCaption). */
export async function readMetaPost(url, { apiKey, models, fetch = globalThis.fetch }) {
  const site = metaSite(url);
  let caption = "", author = null, link = url;
  try {
    const r = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.ok) ({ caption, author } = captionFromPreview(await r.text()));
    else console.error("import-url", site, `the site answered ${r.status}`);
  } catch (e) {
    console.error("import-url", site, `no answer (${e?.name ?? "error"})`);
  }
  return replyFromCaption({ caption, author, link, site }, { apiKey, models, fetch });
}
