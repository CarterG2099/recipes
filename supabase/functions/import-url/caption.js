// caption.js — turning a social media post's description into a recipe draft
// with Gemini. Shared by TikTok (tiktok.js) and Instagram/Facebook (social.js).

const GEMINI_TIMEOUT_MS = 60_000;

export const CAPTION_PROMPT =
  "This is the description of a cooking video or post on social media. If it contains a recipe, " +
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
 * A post's description read into a reply for import-url: { status, body }. The
 * body is a draft with the link as its source and the creator credited, or an
 * error in words the app turns into advice (see linkErrorMessage).
 */
export async function replyFromCaption({ caption, author, link, site }, { apiKey, models, fetch = globalThis.fetch }) {
  if (!caption) return { status: 502, body: { error: "Could not fetch that URL" } };
  if (!apiKey) return { status: 503, body: { error: "The reader isn't set up yet." } };
  let draft;
  try {
    draft = await recipeFromCaption(caption, { apiKey, models, fetch });
  } catch (e) {
    return { status: 502, body: { error: String(e?.message ?? e) } };
  }
  if (!draft) return { status: 422, body: { error: `No recipe in the ${site} description` } };
  return {
    status: 200,
    body: {
      ...draft,
      tags: [],
      description: author ? `From ${author} on ${site}.` : `From ${site}.`,
      source_url: link,
    },
  };
}
