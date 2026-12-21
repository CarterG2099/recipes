// tiktok.js — a recipe from a TikTok link. TikTok pages carry no recipe data;
// the recipe, when there is one, is written out in the video's description.
// The description comes from TikTok's public oEmbed service (no login or key),
// or failing that from the data the video page embeds, and Gemini turns it
// into a draft. Kept apart from index.ts so the tests can run it.

import { BROWSER_HEADERS } from "./page.js";

const TIMEOUT_MS = 20_000;
const GEMINI_TIMEOUT_MS = 60_000;

/** A TikTok link, including the short ones the share button gives (vm., vt.). */
export function isTikTok(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "tiktok.com" || host.endsWith(".tiktok.com");
  } catch (_) {
    return false;
  }
}

/** Where a short link (vm.tiktok.com/…) leads; any other link as it is. */
async function fullLink(url, fetch) {
  const host = new URL(url).hostname.toLowerCase();
  if (host !== "vm.tiktok.com" && host !== "vt.tiktok.com" && !/\/t\//.test(new URL(url).pathname)) return url;
  try {
    const r = await fetch(url, { headers: BROWSER_HEADERS, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    return r.url || url;
  } catch (_) {
    return url;
  }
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
      if (caption) return { caption, author: data?.author_name || null, link };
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

export const CAPTION_PROMPT =
  "This is the description of a cooking video on TikTok. If it contains a recipe, " +
  "transcribe it faithfully: every ingredient line as written, in order, with any " +
  "sub-headings (\"For the sauce:\") as their own lines ending in a colon, and every " +
  "step in order. Leave out hashtags, calls to follow or like, and nutrition " +
  "estimates. Do not invent anything the description doesn't say. If it has no " +
  "ingredient list or steps (for example it says the recipe is in the bio, on a " +
  "blog, or only in the video), return empty lists.";

const SCHEMA = {
  type: "OBJECT",
  properties: {
    title: { type: "STRING" },
    ingredients: { type: "ARRAY", items: { type: "STRING" } },
    instructions: { type: "ARRAY", items: { type: "STRING" } },
    servings: { type: "STRING", nullable: true },
    prep_time_minutes: { type: "INTEGER", nullable: true },
    cook_time_minutes: { type: "INTEGER", nullable: true },
  },
  required: ["title", "ingredients", "instructions"],
};

const lines = (v) => (Array.isArray(v) ? v.map((s) => String(s ?? "").trim()).filter(Boolean) : []);
const minutes = (v) => (Number.isInteger(v) && v > 0 ? v : null);

/**
 * The recipe in a description, as Gemini reads it: a draft, or null when the
 * description has no recipe. Throws when Gemini can't be reached.
 */
export async function recipeFromCaption(caption, { apiKey, models, fetch = globalThis.fetch }) {
  const body = JSON.stringify({
    contents: [{ parts: [{ text: CAPTION_PROMPT }, { text: caption }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: SCHEMA, temperature: 0 },
  });
  let lastStatus = 0;
  for (const model of models) {
    let r;
    try {
      r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body,
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      });
    } catch (_) {
      continue;
    }
    if (!r.ok) {
      lastStatus = r.status;
      if ([404, 429, 503].includes(r.status)) continue;
      break;
    }
    const data = await r.json();
    let read;
    try {
      read = JSON.parse((data?.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join(""));
    } catch (_) {
      throw new Error("Couldn't read the recipe back from the reader.");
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
  throw new Error(lastStatus === 503 ? "The reader is busy right now." : `The reader failed (${lastStatus}).`);
}

/**
 * A TikTok link read into a reply for import-url: { status, body }. The body is
 * a draft with the link as its source and the creator credited, or an error
 * saying what went wrong in words the app shows as they are.
 */
export async function readTikTok(url, { apiKey, models, fetch = globalThis.fetch }) {
  const { caption, author, link } = await tiktokCaption(url, { fetch });
  if (!caption) return { status: 502, body: { error: "Could not fetch that URL" } };
  if (!apiKey) return { status: 503, body: { error: "The reader isn't set up yet." } };
  let draft;
  try {
    draft = await recipeFromCaption(caption, { apiKey, models, fetch });
  } catch (e) {
    return { status: 502, body: { error: String(e?.message ?? e) } };
  }
  if (!draft) {
    return { status: 422, body: { error: "No recipe in the TikTok description" } };
  }
  return {
    status: 200,
    body: {
      ...draft,
      tags: [],
      description: author ? `From ${author} on TikTok.` : "From TikTok.",
      source_url: link,
    },
  };
}
