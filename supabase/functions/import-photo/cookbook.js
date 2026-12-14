// cookbook.js — import-photo's two cookbook jobs: listing the recipes on a
// run of a book's pages, and reading one recipe from pages that may hold more
// than one. Plain JS so the tests can import it.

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

/** What import-photo adds to its prompt when reading a recipe from a cookbook. */
export function cookbookNote(recipe) {
  const name = String(recipe ?? "").trim();
  return name
    ? `\n\nThese are pages of a cookbook and may hold more than one recipe. Read only the recipe called "${name}", and ignore the others.`
    : "\n\nThese are pages of a cookbook and may hold more than one recipe. Read only the first recipe that starts on the first page, and ignore the others.";
}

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
