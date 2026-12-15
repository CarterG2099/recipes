// cookbook.js — what import-photo adds to its prompt when reading one recipe
// from cookbook pages that may hold more than one. Plain JS so the tests can
// import it. (Listing a book's recipes is read-cookbooks' job.)

/** What import-photo adds to its prompt when reading a recipe from a cookbook. */
export function cookbookNote(recipe) {
  const name = String(recipe ?? "").trim();
  return name
    ? `\n\nThese are pages of a cookbook and may hold more than one recipe. Read only the recipe called "${name}", and ignore the others.`
    : "\n\nThese are pages of a cookbook and may hold more than one recipe. Read only the first recipe that starts on the first page, and ignore the others.";
}
