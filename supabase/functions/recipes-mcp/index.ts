// recipes-mcp — the recipe site as an AI connector (MCP over HTTP).
//
// Reached through the budget app's combined connector, or added on its own at
//   https://<ref>.supabase.co/functions/v1/recipes-mcp
// Tokens are a person's own sign-in to this project, issued by Supabase Auth's
// OAuth server, so the database's rules decide every answer exactly as on the
// site: anyone can read, editors add, and editors change what they may edit.
//
// verify_jwt is off: the first request has no token by design (the 401 is how
// a client learns where to sign in), and the token is checked here instead.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { handle } from "./http.ts";
import { PHOTO_TYPES } from "./tools.ts";
import { searchesLeft, searchWalmart } from "./walmart.js";
// The edit page's own line reader (docs/js/ingredients.js), so both read lines
// the same. The bundler can't import from outside the functions folder or from
// the site itself, so it comes from jsDelivr's copy of the repo at a commit:
// after changing ingredients.js, point this at the new commit and redeploy.
import { itemsForSave } from "https://cdn.jsdelivr.net/gh/CarterG2099/recipes@beac92c202a60067b857b113207db2017922411b/docs/js/ingredients.js";

/** How long to wait for Calculate before saying it's still going; it finishes either way. */
const CALCULATE_WAIT_MS = 25_000;

const BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

const apiKey = Deno.env.get("SERPAPI_KEY");
const walmart = apiKey
  ? {
    left: () => searchesLeft({ apiKey }),
    search: (query: string, store: string) => searchWalmart(query, store, { apiKey }),
  }
  : undefined;

Deno.serve((req) =>
  handle(req, {
    resource: `${BASE}/functions/v1/recipes-mcp`,
    issuer: `${BASE}/auth/v1`,
    async connect(token) {
      const db = createClient(BASE, KEY, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await db.auth.getUser(token);
      const email = data?.user?.email?.toLowerCase();
      if (error || !email) return null;
      // Stored as the person, so the bucket's own rule (editors only) applies too.
      const photos = {
        async store(bytes: Uint8Array, type: string) {
          const path = `${crypto.randomUUID()}.${PHOTO_TYPES[type]}`;
          const { error } = await db.storage.from("recipe-images").upload(path, bytes, { contentType: type });
          if (error) throw new Error(error.message);
          return db.storage.from("recipe-images").getPublicUrl(path).data.publicUrl;
        },
      };
      // The site's Calculate, as this person: estimate-nutrition saves the
      // numbers itself and keeps going if this stops waiting.
      async function calculate(recipe: Record<string, unknown>) {
        let res: Response;
        try {
          res = await fetch(`${BASE}/functions/v1/estimate-nutrition`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`, apikey: KEY, "Content-Type": "application/json" },
            body: JSON.stringify({
              recipe_id: recipe.id, save: true, title: recipe.title,
              ingredients: recipe.ingredients, servings_count: recipe.servings_count ?? null,
            }),
            signal: AbortSignal.timeout(CALCULATE_WAIT_MS),
          });
        } catch (e) {
          if ((e as Error)?.name === "TimeoutError") return { pending: true };
          return { error: `no answer (${(e as Error)?.name ?? "error"})` };
        }
        const body = await res.json().catch(() => ({}));
        if (!res.ok) return { error: body.error ?? `it answered ${res.status}` };
        if (body.saved) return { per_serving: body.per_serving, servings_count: body.servings_count, source: body.update?.nutrition_source };
        const why: Record<string, string> = {
          servings: "it doesn't say how many servings it makes",
          has_nutrition: "it already had numbers",
          not_allowed: "you can't change this recipe",
        };
        return { error: why[body.reason] ?? "it wasn't saved" };
      }
      return { db, me: email, walmart, photos, readItems: itemsForSave, calculate };
    },
  })
);
