// What an AI can ask the recipe site, and what it can add or change, as MCP tools.
//
// Every query goes through `db`, a client carrying the signed-in person's own
// token, so the database's rules decide: anyone may read, editors may add
// (stamped as themselves), and editors may change only what can_edit() lets
// them. Nothing here uses the service role, and nothing deletes.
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
}

/** A refusal the AI should read out as is, not a crash. */
export class Refusal extends Error {}

const SUMMARY = "id, title, description, tags, is_favorite, prep_time_minutes, cook_time_minutes, servings, needs_review, updated_at";
const FULL = [
  "id", "title", "description", "ingredients", "instructions", "prep_time_minutes", "cook_time_minutes",
  "servings", "tags", "source_url", "notes", "is_favorite", "needs_review", "created_by", "updated_at",
  "servings_count", "calories", "protein_g", "carbs_g", "fat_g", "fiber_g", "sodium_mg",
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
    description: "Add a new recipe, as the signed-in person. Needs a title and normally ingredients and instructions. It is marked for review on the site. Only the site's editors can add recipes.",
    inputSchema: {
      type: "object",
      properties: recipeProps,
      required: ["title", "ingredients", "instructions"],
    },
    annotations: write,
    async run(args, { db, me }) {
      const row = {
        ingredients: [], instructions: [], tags: [],
        ...fields(args, { creating: true }),
        created_by: me,
        // Not read over by a person yet, like a bulk import; saving it on the
        // site also works out the ingredient list Plates shops from.
        needs_review: true,
        ingredient_items: null,
      };
      const { data, error } = await db.from("recipes").insert(row).select("id, title").single();
      if (error) {
        if (/row-level security/i.test(error.message)) throw new Refusal("Only the recipe site's editors can add recipes.");
        throw new Error(error.message);
      }
      return { added: data, link: link(data.id) };
    },
  },
  {
    name: "update_recipe",
    title: "Change a recipe",
    description: "Change a recipe's fields. Only the fields given change; lists (ingredients, instructions, tags) are replaced whole, so send the full new list. Changing ingredients marks it for review on the site. Editors can change their own household's recipes; admins any.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "integer" }, ...recipeProps },
      required: ["id"],
    },
    annotations: write,
    async run(args, { db }) {
      const id = recipeId(args.id);
      const patch = fields(args, { creating: false });
      if (!Object.keys(patch).length) throw new Refusal("Nothing to change: give at least one field.");
      if (patch.ingredients) {
        // The stored per-line readings and nutrition no longer match; the site
        // rebuilds them when the recipe is next saved there.
        patch.ingredient_items = null;
        patch.needs_review = true;
      }
      const changed = await rows(db.from("recipes").update(patch).eq("id", id).select("id, title"));
      if (!changed.length) {
        const [exists] = await rows(db.from("recipes").select("id").eq("id", id).limit(1));
        throw new Refusal(exists ? "You can't change that recipe: only editors can, and only their own household's." : `No recipe ${id}.`);
      }
      return { changed: Object.keys(patch).filter((k) => k !== "ingredient_items"), recipe: changed[0], link: link(id) };
    },
  },
];
