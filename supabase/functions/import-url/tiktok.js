// tiktok.js — a recipe from a TikTok link. TikTok pages carry no recipe data;
// the recipe, when there is one, is written out in the video's description.
// The description comes from TikTok's public oEmbed service (no login or key),
// or failing that from the data the video page embeds, and Gemini turns it
// into a draft (caption.js). Kept apart from index.ts so the tests can run it.

import { BROWSER_HEADERS } from "./page.js";
import { replyFromCaption } from "./caption.js";

const TIMEOUT_MS = 20_000;

/** A TikTok link, including the short ones the share button gives (vm., vt.). */
export function isTikTok(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "tiktok.com" || host.endsWith(".tiktok.com");
  } catch (_) {
    return false;
  }
}

/** A short share link (vm.tiktok.com/…, vt.tiktok.com/…, tiktok.com/t/…), which has no video number. */
export function isShortTikTok(url) {
  if (!isTikTok(url)) return false;
  const u = new URL(url);
  const host = u.hostname.toLowerCase();
  return host === "vm.tiktok.com" || host === "vt.tiktok.com" || /^\/t\/[A-Za-z0-9]+\/?$/.test(u.pathname);
}

/** Where a short link (vm.tiktok.com/…) leads; any other link as it is. */
async function fullLink(url, fetch) {
  if (!isShortTikTok(url)) return url;
  try {
    const r = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return r.url || url;
  } catch (_) {
    return url;
  }
}

/**
 * The video's full link (/@name/video/123…) from TikTok's oEmbed answer, which
 * the embedded player needs and short share links lack: the link its embed
 * code cites, else built from the author's page and the video's number.
 */
export function videoLink(data) {
  const cite = String(data?.html ?? "").match(/cite=["'](https:\/\/www\.tiktok\.com\/@[^"'\/]+\/video\/\d+)/)?.[1];
  if (cite) return cite;
  const id = String(data?.embed_product_id ?? "");
  const author = String(data?.author_url ?? "").replace(/\/+$/, "");
  return /^\d{6,}$/.test(id) && /^https:\/\/www\.tiktok\.com\/@[^/]+$/.test(author) ? `${author}/video/${id}` : null;
}

/**
 * The full video link (/@name/video/123…) a short share link stands for, so
 * its video can play; null when TikTok doesn't say. Where the link leads,
 * when that is the video itself, else what TikTok's oEmbed names for it.
 */
export async function videoFromShortLink(url, { fetch = globalThis.fetch } = {}) {
  if (!isShortTikTok(url)) return null;
  const link = await fullLink(url, fetch);
  const landed = link.match(/^https:\/\/(?:www|m)\.tiktok\.com\/(@[^/?#]+)\/video\/(\d{6,})/);
  if (landed) return `https://www.tiktok.com/${landed[1]}/video/${landed[2]}`;
  try {
    const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(link)}`, {
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (r.ok) return videoLink(await r.json());
  } catch (_) { /* TikTok didn't answer */ }
  return null;
}

/** The description in the JSON a video page embeds, or "". */
export function captionFromPage(html) {
  const m = String(html).match(/<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (m) {
    try {
      const data = JSON.parse(m[1]);
      const item = data?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
      if (item?.desc) return { caption: String(item.desc), author: item.author?.nickname || item.author?.uniqueId || null };
    } catch (_) { /* fall through to the meta tag */ }
  }
  const meta = String(html).match(/<meta[^>]+(?:property|name)=["']og:description["'][^>]+content=["']([^"']*)["']/i);
  return { caption: meta ? meta[1] : "", author: null };
}

/**
 * The video's description and creator: { caption, author, link }. The caption
 * is "" when neither oEmbed nor the page gave one.
 */
export async function tiktokCaption(url, { fetch = globalThis.fetch } = {}) {
  const link = await fullLink(url, fetch);
  try {
    const r = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(link)}`, {
      headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (r.ok) {
      const data = await r.json();
      const caption = String(data?.title ?? "").trim();
      if (caption) return { caption, author: data?.author_name || null, link: videoLink(data) || link };
    }
  } catch (_) { /* try the page */ }
  try {
    const r = await fetch(link, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (r.ok) {
      const { caption, author } = captionFromPage(await r.text());
      return { caption: caption.trim(), author, link };
    }
  } catch (_) { /* nothing to read */ }
  return { caption: "", author: null, link };
}

/** A TikTok link read into a reply for import-url (see replyFromCaption). */
export async function readTikTok(url, { apiKey, models, fetch = globalThis.fetch }) {
  const { caption, author, link } = await tiktokCaption(url, { fetch });
  return replyFromCaption({ caption, author, link, site: "TikTok" }, { apiKey, models, fetch });
}
