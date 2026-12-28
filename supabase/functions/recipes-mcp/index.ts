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
      return { db, me: email, walmart, photos, readItems: itemsForSave };
    },
  })
);
