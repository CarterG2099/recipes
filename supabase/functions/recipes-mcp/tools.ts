// What an AI can ask the recipe site, and what it can add or change, as MCP tools.
//
// Every query goes through `db`, a client carrying the signed-in person's own
// token, so the database's rules decide: anyone may read, editors may add
// (stamped as themselves), and editors may change only what can_edit() lets
// them. Nothing here uses the service role, and nothing deletes (a photo taken
// off a recipe keeps its stored file, as on the site).
//
// Kept apart from index.ts so tests import the same source Deno runs (see
// tests/recipes-mcp.test.mjs).

export const SITE = "https://recipes.cartergividen.com";

// deno-lint-ignore no-explicit-any
type Db = any;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

export interface Ctx {
  db: Db;
  me: string;
  /** Where a recipe's photos are kept: stores one and gives its public address. */
  photos?: { store: (bytes: Uint8Array, type: string) => Promise<string> };
  /** Reads ingredient lines the way the site does (docs/js/ingredients.js itemsForSave). */
  readLines?: (lines: string[]) => unknown[];
  /**
   * Works out a recipe's nutrition and saves it, as the site's Calculate does
   * (the estimate-nutrition function, as this person). Resolves with what it
   * saved, { pending: true } when it is still going, or { error }.
   */
  calculate?: (recipe: Row) => Promise<Row>;
  /** For downloading photos; the global fetch unless a test gives one. */
  fetch?: typeof fetch;
  /** Walmart searches (walmart.js), when the function has a SerpApi key. */
  walmart?: {
    left: () => Promise<number>;
    search: (query: string, store: string) => Promise<Row[]>;
  };
}

/** A refusal the AI should read out as is, not a crash. */
export class Refusal extends Error {}

const SUMMARY = "id, title, description, tags, is_favorite, prep_time_minutes, cook_time_minutes, servings, needs_review, updated_at";
const FULL = [
  "id", "title", "description", "ingredients", "instructions", "prep_time_minutes", "cook_time_minutes",
  "servings", "tags", "source_url", "notes", "is_favorite", "needs_review", "created_by", "updated_at",
  "image_urls", "servings_count", "calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg",
].join(", ");
const MAX_TEXT = 20_000;
const MAX_LINES = 300;

async function rows(query: Promise<{ data: unknown; error: { message: string } | null }>): Promise<Row[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as Row[];
}

const link = (id: unknown) => `${SITE}/recipe.html?id=${id}`;

// ---- checking what the AI sent --------------------------------------------------

function text(v: unknown, what: string, { required = false } = {}): string | null | undefined {
  if (v === undefined) {
    if (required) throw new Refusal(`${what} is required.`);
    return undefined;
  }
  if (v === null || v === "") {
    if (required) throw new Refusal(`${what} is required.`);
    return null;
  }
  if (typeof v !== "string") throw new Refusal(`${what} must be text.`);
  const s = v.trim();
  if (required && !s) throw new Refusal(`${what} is required.`);
  if (s.length > MAX_TEXT) throw new Refusal(`${what} is too long.`);
  return s || null;
}

function lines(v: unknown, what: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((s) => typeof s !== "string")) throw new Refusal(`${what} must be a list of lines.`);
  const out = v.map((s: string) => s.trim()).filter(Boolean);
  if (out.length > MAX_LINES) throw new Refusal(`${what} has too many lines.`);
  if (out.some((s) => s.length > MAX_TEXT)) throw new Refusal(`A line in ${what} is too long.`);
  return out;
}

function minutes(v: unknown, what: string): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (!Number.isInteger(v) || (v as number) < 0 || (v as number) > 100_000) {
    throw new Refusal(`${what} must be a whole number of minutes.`);
  }
  return v as number;
}

function url(v: unknown): string | null | undefined {
  const s = text(v, "source_url");
  if (s && !/^https?:\/\//i.test(s)) throw new Refusal("source_url must start with http:// or https://.");
  return s;
}

/** The columns a create or update may set, from what was sent. Absent stays absent. */
function fields(args: Row, { creating }: { creating: boolean }): Row {
  const out: Row = {
    title: text(args.title, "title", { required: creating || args.title !== undefined }),
    description: text(args.description, "description"),
    ingredients: lines(args.ingredients, "ingredients"),
    instructions: lines(args.instructions, "instructions"),
    prep_time_minutes: minutes(args.prep_time_minutes, "prep_time_minutes"),
    cook_time_minutes: minutes(args.cook_time_minutes, "cook_time_minutes"),
    servings: text(args.servings, "servings"),
    tags: lines(args.tags, "tags"),
    source_url: url(args.source_url),
    notes: text(args.notes, "notes"),
  };
  if (args.is_favorite !== undefined) {
    if (typeof args.is_favorite !== "boolean") throw new Refusal("is_favorite must be true or false.");
    out.is_favorite = args.is_favorite;
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  if (out.tags) out.tags = [...new Set(out.tags.map((t: string) => t.toLowerCase()))];
  return out;
}

// ---- prices -------------------------------------------------------------------

const PRICE = "id, name, size, price, store, seen_on, ingredient_key";
/** What a price is marked as when no real one was found. Plates keeps these apart. */
export const ESTIMATE = "Estimate";
const MAX_PRICE = 100_000;

/** A food's name as Plates keys it (its measures.js ingredientKey), so a linked price feeds its costs. */
export const ingredientKey = (name: string) => name.toLowerCase().trim().replace(/\s+/g, " ");

/** Today as the database's current_date sees it. */
const today = () => new Date().toISOString().slice(0, 10);

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

function money(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_PRICE) {
    throw new Refusal("price must be a number of dollars, e.g. 2.48.");
  }
  return Math.round(v * 100) / 100;
}

function day(v: unknown): string {
  if (v === undefined || v === null || v === "") return today();
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw new Refusal("seen_on must be a date like 2026-12-16.");
  }
  if (v > today()) throw new Refusal("seen_on can't be in the future.");
  return v;
}

/** The text for an exact, any-case ilike match: its wildcards and escapes taken literally. */
const literally = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Save one price to the signed-in person's price book. The same item at the
 * same size (any case, as the book's unique index sees it) is one row: a newer
 * price replaces it, the way a receipt does. An older one, or an estimate over
 * a real price, leaves it as it is. Linking a food moves the link from any
 * other price, as choosing a price on a recipe page does. A product already
 * linked to another food keeps that link and gets a row for this one too.
 */
async function savePrice(args: Row, { db, me }: Ctx) {
  const name = text(args.name, "name", { required: true }) as string;
  const size = text(args.size, "size") ?? null;
  const price = money(args.price);
  const store = text(args.store, "store") ?? "Walmart";
  const seenOn = day(args.seen_on);
  const food = text(args.ingredient_key, "ingredient_key");
  const key = food ? ingredientKey(food) : null;

  const same = (await rows(db.from("prices").select(PRICE).ilike("name", literally(name))))
    .filter((p) => (p.size ?? "").toLowerCase() === (size ?? "").toLowerCase());
  const old = same.find((p) => key && p.ingredient_key === key) ?? same.find((p) => !p.ingredient_key) ?? same[0];
  let saved: Row;
  let outcome: string;
  if (old && old.seen_on > seenOn) {
    saved = old;
    outcome = `kept: the price on record is from ${old.seen_on}, newer than ${seenOn}`;
  } else if (old && store === ESTIMATE && old.store !== ESTIMATE) {
    saved = old;
    outcome = `kept: the price on record is a real ${old.store} price, not replaced by an estimate`;
  } else if (old) {
    const changed = await rows(db.from("prices").update({ name, size, price, store, seen_on: seenOn, created_by: me }).eq("id", old.id).select(PRICE));
    if (!changed.length) throw new Refusal("Only the recipe site's editors can save prices.");
    saved = changed[0];
    outcome = old.price === price ? "updated: same price, newer date" : `updated: was $${Number(old.price).toFixed(2)} on ${old.seen_on}`;
  } else {
    const { data, error } = await db.from("prices").insert({ name, size, price, store, seen_on: seenOn, created_by: me }).select(PRICE).single();
    if (error) {
      if (/row-level security/i.test(error.message)) throw new Refusal("Only the recipe site's editors can save prices.");
      throw new Error(error.message);
    }
    saved = data;
    outcome = "added";
  }

  if (key && saved.ingredient_key !== key) {
    await rows(db.from("prices").update({ ingredient_key: null }).eq("ingredient_key", key).neq("id", saved.id).select("id"));
    const { id, ...product } = saved;
    const [linked] = await rows(
      saved.ingredient_key
        ? db.from("prices").insert({ ...product, ingredient_key: key, created_by: me }).select(PRICE)
        : db.from("prices").update({ ingredient_key: key }).eq("id", id).select(PRICE),
    );
    if (linked) saved = linked;
  }
  return { outcome, price: saved };
}

/** Searches kept in hand each month; the automatic lookups stop well before this. */
export const SEARCH_RESERVE = 10;
const MAX_PRODUCTS = 10;

async function findWalmartPrice(args: Row, { db, walmart }: Ctx) {
  const query = text(args.query, "query", { required: true }) as string;
  const { data: store, error } = await db.rpc("my_walmart_store");
  if (error) throw new Error(error.message);
  if (!store) throw new Refusal("Walmart prices aren't set up for this person's price book.");
  if (!walmart) throw new Refusal("Walmart searches aren't set up.");
  const left = await walmart.left();
  if (left <= SEARCH_RESERVE) {
    throw new Refusal(`Only ${left} Walmart searches are left this month, so no more are made until it resets.`);
  }
  const products = (await walmart.search(query, store)).slice(0, MAX_PRODUCTS);
  return { store: `Walmart #${store}`, products, searches_left: left - 1 };
}

// ---- photos -------------------------------------------------------------------

export const MAX_PHOTOS = 20;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const PHOTO_TIMEOUT_MS = 20_000;
/** Pictures a browser shows as they are. Not SVG, which can carry script. */
export const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** A picture from the web, checked to be one and not too big. */
export async function downloadPhoto(address: string, fetcher: typeof fetch = globalThis.fetch) {
  let u: URL;
  try {
    u = new URL(address);
  } catch {
    throw new Refusal(`${address} isn't a web address.`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Refusal("A new photo must be an http(s) web address.");
  let res: Response;
  try {
    res = await fetcher(u.href, { redirect: "follow", signal: AbortSignal.timeout(PHOTO_TIMEOUT_MS) });
  } catch (e) {
    throw new Refusal(`Couldn't download ${address} (${(e as Error)?.name ?? "error"}).`);
  }
  if (!res.ok) throw new Refusal(`Couldn't download ${address}: the site answered ${res.status}.`);
  const type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!PHOTO_TYPES[type]) throw new Refusal(`${address} isn't a JPEG, PNG, WebP or GIF picture.`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_PHOTO_BYTES) throw new Refusal(`${address} is over 10 MB.`);
  // Read in pieces, so a picture with no size given still can't be endless.
  const parts: Uint8Array[] = [];
  let size = 0;
  const reader = res.body!.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_PHOTO_BYTES) {
      await reader.cancel();
      throw new Refusal(`${address} is over 10 MB.`);
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return { bytes, type };
}

/**
 * Set a recipe's photos to the list given, in order: its own photos kept by
 * their address, new ones downloaded from the web and stored with the rest.
 * One left out is taken off the recipe (the stored file stays, as on the site).
 */
async function setPhotos(args: Row, ctx: Ctx) {
  const { db } = ctx;
  const id = recipeId(args.id);
  if (!Array.isArray(args.photos) || args.photos.some((p: unknown) => typeof p !== "string")) {
    throw new Refusal("photos must be a list of web addresses.");
  }
  const wanted = [...new Set((args.photos as string[]).map((p) => p.trim()).filter(Boolean))];
  if (wanted.length > MAX_PHOTOS) throw new Refusal(`A recipe can have at most ${MAX_PHOTOS} photos.`);
  const [r] = await rows(db.from("recipes").select("id, created_by, image_urls").eq("id", id).limit(1));
  if (!r) throw new Refusal(`No recipe ${id}.`);
  const had: string[] = r.image_urls ?? [];
  const fresh = wanted.filter((p) => !had.includes(p));
  // Asked before downloading anything, so this can't fetch for someone who can't edit.
  const [editor, mine] = await Promise.all([db.rpc("is_editor"), db.rpc("can_edit", { owner: r.created_by })]);
  if (editor.error || mine.error) throw new Error((editor.error ?? mine.error).message);
  if (!editor.data || !mine.data) throw new Refusal("You can't change that recipe: only editors can, and only their own household's.");
  if (fresh.length && !ctx.photos) throw new Refusal("Adding photos isn't set up.");

  const stored = new Map<string, string>();
  for (const address of fresh) {
    const { bytes, type } = await downloadPhoto(address, ctx.fetch);
    stored.set(address, await ctx.photos!.store(bytes, type));
  }
  const image_urls = wanted.map((p) => stored.get(p) ?? p);
  const changed = await rows(db.from("recipes").update({ image_urls }).eq("id", id).select("id, title, image_urls"));
  if (!changed.length) throw new Refusal("You can't change that recipe: only editors can, and only their own household's.");
  return {
    photos: changed[0].image_urls,
    added: fresh.length,
    removed: had.filter((p) => !wanted.includes(p)).length,
    recipe: { id, title: changed[0].title },
    link: link(id),
  };
}

// ---- servings and nutrition ------------------------------------------------------

export const MACROS = ["calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg"];
/** Kept to the same places as the site (docs/js/nutrition.js) and Plates. */
const PLACES: Row = { calories: 0, sodium_mg: 0, protein_g: 1, carbs_g: 1, fat_g: 1, fiber_g: 1 };

/**
 * How many servings free text like "4", "6-8" or "1 1/2" makes, as the site
 * reads it (servingsCountFrom): the leading number, so a range takes the lower
 * end. Null when it doesn't start with one ("a loaf").
 */
export function servingsCount(text: unknown): number | null {
  if (text == null) return null;
  const m = String(text).trim().match(/^(\d+)\s+(\d+)\s*\/\s*(\d+)|^(\d+)\s*\/\s*(\d+)|^(\d+(?:[.,]\d+)?)/);
  if (!m) return null;
  const n = m[1] ? Number(m[1]) + Number(m[2]) / Number(m[3])
    : m[4] ? Number(m[4]) / Number(m[5])
    : Number(m[6].replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * The nutrition columns to change when a recipe's servings change and its
 * ingredients don't: the whole recipe adds up the same, shared out over the
 * new count. Empty when there is nothing to change.
 */
export function rescaled(row: Row, servings: unknown): Row {
  const to = servingsCount(servings);
  if (!to) return {};
  const from = Number(row.servings_count) > 0 ? Number(row.servings_count) : servingsCount(row.servings);
  if (from === to) return {};
  const out: Row = { servings_count: to };
  if (!from) return out;
  for (const m of MACROS) {
    if (row[m] == null) continue;
    const scale = 10 ** PLACES[m];
    out[m] = Math.round((Number(row[m]) * from / to) * scale) / scale;
  }
  return out;
}

/**
 * After the ingredients are saved: work the nutrition out if the recipe has
 * none now (a new recipe, or new lines, which clear the old numbers). What
 * happened, for the result, or undefined when there was nothing to do.
 */
async function calculateAfterSave(ctx: Ctx, id: number): Promise<Row | undefined> {
  if (!ctx.calculate) return undefined;
  const [r] = await rows(ctx.db.from("recipes").select("id, title, ingredients, servings, servings_count, calories").eq("id", id).limit(1));
  if (!r || r.calories != null || !(r.ingredients ?? []).length) return undefined;
  const out = await ctx.calculate({
    id: r.id, title: r.title, ingredients: r.ingredients,
    servings_count: Number(r.servings_count) > 0 ? Number(r.servings_count) : servingsCount(r.servings),
  });
  if (out.pending) return { status: "being worked out; it will be on the recipe in a minute or two" };
  if (out.error) return { status: `couldn't be worked out: ${out.error}` };
  return { status: "worked out", ...out };
}

function recipeId(v: unknown): number {
  if (!Number.isInteger(v) || (v as number) <= 0) throw new Refusal("id must be a recipe's number, from search_recipes.");
  return v as number;
}

// ---- the tools ------------------------------------------------------------------

export interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Row;
  annotations: Row;
  run: (args: Row, ctx: Ctx) => Promise<unknown>;
}

const read = { readOnlyHint: true, openWorldHint: false };
const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const recipeProps = {
  title: { type: "string", description: "The recipe's name." },
  description: { type: "string", description: "A sentence or two about it." },
  ingredients: { type: "array", items: { type: "string" }, description: "One ingredient per line, in order, e.g. \"2 cups flour\". A line ending in a colon is a section heading." },
  instructions: { type: "array", items: { type: "string" }, description: "One step per line, in order." },
  prep_time_minutes: { type: "integer", minimum: 0 },
  cook_time_minutes: { type: "integer", minimum: 0 },
  servings: { type: "string", description: "As written, e.g. \"4\" or \"6-8\"." },
  tags: { type: "array", items: { type: "string" }, description: "Lower-case tags, e.g. \"dinner\", \"chicken\". Use list_tags to reuse existing ones." },
  source_url: { type: "string", description: "Where the recipe came from, if online." },
  notes: { type: "string", description: "Family notes and tweaks." },
  is_favorite: { type: "boolean", description: "A family favorite." },
};

export const TOOLS: Tool[] = [
  {
    name: "search_recipes",
    title: "Search recipes",
    description: "Find recipes by words in the title, description or notes, and/or by tag. Returns a short summary of each, with its id for get_recipe.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for. Leave out to list by tag, or everything." },
        tag: { type: "string", description: "Only recipes with this tag." },
        favorites_only: { type: "boolean" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "At most this many (default 25)." },
      },
    },
    annotations: read,
    async run(args, { db }) {
      let q = db.from("recipes").select(SUMMARY);
      const words = typeof args.query === "string" ? args.query.trim().replace(/[,()%*\\]/g, " ").trim() : "";
      if (words) {
        const p = `%${words}%`;
        q = q.or(`title.ilike.${p},description.ilike.${p},notes.ilike.${p}`);
      }
      if (typeof args.tag === "string" && args.tag.trim()) q = q.contains("tags", [args.tag.trim().toLowerCase()]);
      if (args.favorites_only === true) q = q.eq("is_favorite", true);
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 100) : 25;
      const found = await rows(q.order("title", { ascending: true }).limit(limit));
      return { recipes: found.map((r) => ({ ...r, link: link(r.id) })), count: found.length };
    },
  },
  {
    name: "list_tags",
    title: "Tags in use",
    description: "Every tag on the site with how many recipes have it.",
    inputSchema: { type: "object", properties: {} },
    annotations: read,
    async run(_args, { db }) {
      const counts = new Map<string, number>();
      for (const r of await rows(db.from("recipes").select("tags"))) {
        for (const t of r.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
      }
      return { tags: [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, recipes]) => ({ tag, recipes })) };
    },
  },
  {
    name: "get_recipe",
    title: "A recipe in full",
    description: "One recipe: ingredients, steps, times, servings, tags, notes, and nutrition per serving when it has been worked out.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    annotations: read,
    async run(args, { db }) {
      const id = recipeId(args.id);
      const [r] = await rows(db.from("recipes").select(FULL).eq("id", id).limit(1));
      if (!r) throw new Refusal(`No recipe ${id}.`);
      return { ...r, link: link(r.id) };
    },
  },
  {
    name: "create_recipe",
    title: "Add a recipe",
    description: "Add a new recipe, as the signed-in person. Needs a title and normally ingredients and instructions. It is marked for review on the site. Its nutrition is worked out from the ingredients, as the site's Calculate does, and its ingredients are priced over the next few minutes; the result says how the nutrition went. Only the site's editors can add recipes.",
    inputSchema: {
      type: "object",
      properties: recipeProps,
      required: ["title", "ingredients", "instructions"],
    },
    annotations: write,
    async run(args, ctx) {
      const { db, me } = ctx;
      const given = fields(args, { creating: true });
      const row = {
        ingredients: [], instructions: [], tags: [],
        ...given,
        created_by: me,
        // Not read over by a person yet, like a bulk import.
        needs_review: true,
        // Read here as the site reads them, for prices, costs and Plates.
        ingredient_items: ctx.readLines ? ctx.readLines(given.ingredients ?? []) : null,
      };
      const { data, error } = await db.from("recipes").insert(row).select("id, title").single();
      if (error) {
        if (/row-level security/i.test(error.message)) throw new Refusal("Only the recipe site's editors can add recipes.");
        throw new Error(error.message);
      }
      const nutrition = await calculateAfterSave(ctx, data.id);
      return { added: data, ...(nutrition ? { nutrition } : {}), link: link(data.id) };
    },
  },
  {
    name: "update_recipe",
    title: "Change a recipe",
    description: "Change a recipe's fields. Only the fields given change; lists (ingredients, instructions, tags) are replaced whole, so send the full new list. Changing ingredients marks it for review on the site and works its nutrition out again from the new lines; the result says how that went. Changing servings (and not ingredients) shares the recipe's nutrition out over the new number of servings, so the per-serving numbers stay right; the result gives the new ones. Editors can change their own household's recipes; admins any.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, ...recipeProps },
      required: ["id"],
    },
    annotations: write,
    async run(args, ctx) {
      const { db } = ctx;
      const id = recipeId(args.id);
      const patch = fields(args, { creating: false });
      if (!Object.keys(patch).length) throw new Refusal("Nothing to change: give at least one field.");
      if (patch.ingredients) {
        // Read again for the new lines; hand fixes made on the site were for
        // the old ones. The database clears the old nutrition, worked out
        // again below.
        patch.ingredient_items = ctx.readLines ? ctx.readLines(patch.ingredients) : null;
        patch.needs_review = true;
      } else if (patch.servings !== undefined) {
        // Same food, cut into a different number of servings.
        const [now] = await rows(db.from("recipes").select(["servings", "servings_count", ...MACROS].join(", ")).eq("id", id).limit(1));
        if (now) Object.assign(patch, rescaled(now, patch.servings));
      }
      const changed = await rows(db.from("recipes").update(patch).eq("id", id).select("id, title"));
      if (!changed.length) {
        const [exists] = await rows(db.from("recipes").select("id").eq("id", id).limit(1));
        throw new Refusal(exists ? "You can't change that recipe: only editors can, and only their own household's." : `No recipe ${id}.`);
      }
      const nutrition = MACROS.some((m) => m in patch)
        ? { per_serving: Object.fromEntries(MACROS.filter((m) => m in patch).map((m) => [m, patch[m]])), servings_count: patch.servings_count }
        : patch.ingredients ? await calculateAfterSave(ctx, id) : undefined;
      return { changed: Object.keys(patch).filter((k) => k !== "ingredient_items"), recipe: changed[0], ...(nutrition ? { nutrition } : {}), link: link(id) };
    },
  },
  {
    name: "set_recipe_photos",
    title: "Change a recipe's photos",
    description: "Set a recipe's photos, in order; the first is shown first. Give the full new list: its current photos (from get_recipe's image_urls) to keep, by their address, and web addresses of new pictures (JPEG, PNG, WebP or GIF, up to 10 MB), which are downloaded and stored with the recipe. A current photo left out is taken off. So: to add, send the current list plus the new address; to remove, send it without that one; to reorder, send it in the new order. Photos attached in a chat can't be sent here, only web addresses. Editors can change their own household's recipes; admins any.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        photos: { type: "array", items: { type: "string" }, maxItems: MAX_PHOTOS, description: "Every photo the recipe should have, in order: current ones by address, new ones by web address." },
      },
      required: ["id", "photos"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    run: setPhotos,
  },
  {
    name: "list_prices",
    title: "Prices on record",
    description: "The grocery prices in the signed-in person's price book, which recipe costs and Plates' plans are worked out from. Oldest first, with how many days old each is, so you can see what is out of date before looking up current prices. Store \"Estimate\" marks a guessed price, not a real one.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Only items whose name has these words." },
        older_than_days: { type: "integer", minimum: 0, description: "Only prices seen more than this many days ago." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "At most this many (default 100)." },
      },
    },
    annotations: read,
    async run(args, { db }) {
      let q = db.from("prices").select(PRICE);
      const words = typeof args.query === "string" ? args.query.trim() : "";
      if (words) q = q.ilike("name", `%${literally(words)}%`);
      if (args.older_than_days !== undefined) {
        if (!Number.isInteger(args.older_than_days) || args.older_than_days < 0) throw new Refusal("older_than_days must be a whole number of days.");
        q = q.lt("seen_on", new Date(Date.now() - args.older_than_days * 86_400_000).toISOString().slice(0, 10));
      }
      const limit = Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), 500) : 100;
      const now = today();
      const found = await rows(q.order("seen_on", { ascending: true }).order("name", { ascending: true }).limit(limit));
      return { prices: found.map((p) => ({ ...p, days_old: daysBetween(p.seen_on, now) })), count: found.length };
    },
  },
  {
    name: "find_walmart_price",
    title: "Find a Walmart price",
    description: "Current prices at the signed-in person's own Walmart store: the closest products to what you search for, each with its name (which includes the size), price, price per unit, whether it's in stock and whether it's Great Value. Pick the one that is the same food and, if replacing a price, the same size. Prefer Great Value unless they buy another brand, watch for other varieties (chocolate or organic milk for plain milk), and ask when it isn't clear. Then save it with save_price. Each call uses one of a small number of monthly searches, so search once per item, only for what's needed.",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", description: "The product, with its size if known, e.g. \"great value 1% milk gallon\"." } },
      required: ["query"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: findWalmartPrice,
  },
  {
    name: "save_price",
    title: "Save a price",
    description: "Save a grocery price to the signed-in person's price book, e.g. one you just found on walmart.com. The same item at the same size replaces the price on record if this one is as new or newer; an older one, or an estimate over a real price, leaves it alone. Use store \"Estimate\" when you couldn't find a real price and are guessing. Give ingredient_key (the food, e.g. \"black beans\") to make this the price recipes and Plates use for that food. Only the site's editors can save prices.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The product as the store names it, e.g. \"Great Value Black Beans\"." },
        size: { type: "string", description: "The package, e.g. \"15 oz can\", \"5 lb bag\", \"per lb\"." },
        price: { type: "number", minimum: 0, description: "In dollars, e.g. 0.98." },
        store: { type: "string", description: "Where the price is from (default Walmart). \"Estimate\" for a guess." },
        seen_on: { type: "string", description: "The date the price was seen, YYYY-MM-DD (default today)." },
        ingredient_key: { type: "string", description: "The food this is the price for, e.g. \"chicken breast\"." },
      },
      required: ["name", "price"],
    },
    annotations: write,
    run: savePrice,
  },
];
