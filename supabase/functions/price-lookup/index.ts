// price-lookup — finds Walmart prices (SerpApi) and, for a book with a Smith's
// picked, Smith's prices (Kroger's API) for recipe ingredients that haven't had
// one looked up there, and refreshes ones over 30 days old. pg_cron calls it every
// minute while any are waiting (see schema.sql); each call does up to 5, Walmart
// at most one every other minute. The steps are in lookup.js.
//
// Only pg_cron calls it: it checks the x-reader-token header against the token
// kept in the database, then works with the service role, as there is no
// signed-in editor behind the call.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { searchesLeft, searchWalmart } from "../recipes-mcp/walmart.js";
import { askPick, lookMany, PICK_DEADLINE_MS, savingLeft } from "./lookup.js";
import { krogerStores, krogerToken, searchKroger } from "./kroger.js";

const MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
const MODELS = [...new Set([MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.5-flash", "gemini-3.5-flash-lite"])];

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function check<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

Deno.serve(async (req) => {
  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const { data: ok } = await supabase.rpc("reader_token_ok", { t: req.headers.get("x-reader-token") ?? "" });
  if (!ok) return json({ error: "Not allowed" }, 403);

  const serpKey = Deno.env.get("SERPAPI_KEY");
  const geminiKey = Deno.env.get("GEMINI_API_KEY");
  if (!serpKey || !geminiKey) return json({ error: "missing SERPAPI_KEY or GEMINI_API_KEY" }, 503);
  const krogerId = Deno.env.get("KROGER_CLIENT_ID");
  const krogerSecret = Deno.env.get("KROGER_CLIENT_SECRET");
  let token: string | null = null;
  const kroger = async () => (token ??= await krogerToken({ clientId: krogerId!, clientSecret: krogerSecret! }));
  const body = await req.json().catch(() => ({}));

  // Finding the Smith's to use: { mode: "kroger-stores", zip }.
  if (body?.mode === "kroger-stores") {
    if (!krogerId || !krogerSecret) return json({ error: "missing KROGER_CLIENT_ID or KROGER_CLIENT_SECRET" }, 503);
    try {
      return json(await krogerStores(body.zip, { token: await kroger() }));
    } catch (e) {
      return json({ error: String(e) }, 502);
    }
  }

  const settle = async (f: Row, change: Row) =>
    check(await supabase.from("price_lookups").update(change).eq("book", f.book).eq("store", f.store).eq("ingredient_key", f.ingredient_key));
  const until = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const everyBook = async (change: Row) => check(await supabase.from("price_lookup_books").update(change).neq("book", ""));
  // Each store's pause has its own column: Walmart's plain, Smith's with smiths_.
  const pauseAt = (column: string, minutes: number, stores: string[]) =>
    everyBook(Object.fromEntries(stores.map((s) => [s === "Smith's" ? `smiths_${column}` : column, until(minutes)])));
  const db = {
    // With the book's own shopping notes, for the picker to follow.
    claim: async (stores: string[]) => {
      const food = check(await supabase.rpc("price_lookup_claim", { p_stores: stores }))?.[0] ?? null;
      if (!food) return null;
      const book = check(await supabase.from("price_lookup_books").select("shop_notes").eq("book", food.book).maybeSingle());
      return { ...food, shop_notes: book?.shop_notes ?? null };
    },
    save: async (f: Row, p: Row) =>
      check(await supabase.rpc("price_lookup_save", { p_book: f.book, p_store: f.store, p_food: f.ingredient_key, p_name: p.name, p_size: p.size, p_price: p.price })),
    none: (f: Row, note: string) => settle(f, { status: "none", note }),
    giveBack: (f: Row) => settle(f, { tries: 0 }),
    pause: (minutes: number, stores: string[]) => pauseAt("paused_until", minutes, stores),
    claimRefresh: async (stores: string[]) => check(await supabase.rpc("price_refresh_claim", { p_stores: stores }))?.[0] ?? null,
    saveRefresh: async (p: Row, price: number) =>
      check(await supabase.rpc("price_refresh_save", { p_store: p.store, p_store_id: p.store_id, p_name: p.name, p_size: p.size, p_price: price })),
    pauseRefresh: (minutes: number, stores: string[]) => pauseAt("refresh_paused_until", minutes, stores),
  };

  try {
    const result = await lookMany(db, {
      left: savingLeft(() => searchesLeft({ apiKey: serpKey }), async (n: number) =>
        check(await supabase.from("price_lookup_status")
          .upsert({ id: true, searches_left: n, checked_at: new Date().toISOString() }, { onConflict: "id" }))),
      stores: krogerId && krogerSecret ? ["Walmart", "Smith's"] : ["Walmart"],
      search: async (query: string, store: string, storeId: string) =>
        store === "Smith's" ? searchKroger(query, storeId, { token: await kroger() }) : searchWalmart(query, storeId, { apiKey: serpKey }),
      pick: (food: Row, products: Row[]) =>
        askPick(food, products, { apiKey: geminiKey, models: MODELS, deadline: AbortSignal.timeout(PICK_DEADLINE_MS) }),
    }, { serpTurn: new Date().getMinutes() % 2 === 0 });
    console.log("price-lookup", JSON.stringify(result));
    return json(result);
  } catch (e) {
    console.error("price-lookup", String(e));
    return json({ error: String(e) }, 500);
  }
});
