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
// The site's own ingredient reader, so a recipe added here is read exactly as
// the site reads it. Supabase won't bundle files from outside this folder, so
// it comes from this repo through jsDelivr, pinned to a commit of main. Move
// the pin, and redeploy, when docs/js/ingredients.js changes.
import { itemsForSave } from "https://cdn.jsdelivr.net/gh/CarterG2099/recipes@470e8aa6b6b1f58967842c8b1e2c852711b41872/docs/js/ingredients.js";

const BASE = Deno.env.get("SUPABASE_URL")!;
const KEY = Deno.env.get("SUPABASE_ANON_KEY")!;

/** How long to wait for Calculate before saying it's still going; it finishes either way. */
const CALCULATE_WAIT_MS = 25_000;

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
        if (body.saved) return { per_serving: body.per_serving, servings_count: body.servings_count, source: body.source };
        return { error: body.reason === "servings" ? "it doesn't say how many servings it makes" : (body.reason ?? "not saved") };
      }
      return { db, me: email, walmart, photos, readLines: itemsForSave, calculate };
    },
  })
);
