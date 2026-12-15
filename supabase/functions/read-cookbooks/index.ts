// read-cookbooks — finds the recipes in cookbooks on the server, so it carries
// on after the Cookbooks page is closed. pg_cron calls it every 2 minutes while
// chunks are waiting (see schema.sql); each call reads one chunk of a book's
// pages with Gemini (free tier) and adds what it found to the book. The steps
// are in reader.js.
//
// Only pg_cron calls it: it checks the x-reader-token header against the token
// kept in the database, then works with the service role, as there is no
// signed-in editor behind the call.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";
import { askGemini, pagePath, readNext, READ_DEADLINE_MS } from "./reader.js";

const MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
const MODELS = [...new Set([MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.5-flash", "gemini-3.5-flash-lite"])];
const BUCKET = "cookbooks";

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

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "missing GEMINI_API_KEY" }, 503);

  const chunks = () => supabase.from("cookbook_chunks");
  const db = {
    claim: async () => check(await supabase.rpc("reader_claim"))?.[0] ?? null,
    takeRead: async (cap: number) => check(await supabase.rpc("reader_take_read", { cap })),
    pause: async (minutes: number) => check(await supabase.rpc("reader_pause", { minutes })),
    release: async (c: { id: number }, tries: number) =>
      check(await chunks().update({ claimed_at: null, tries }).eq("id", c.id)),
    shorten: async (c: { id: number }, to: number) =>
      check(await chunks().update({ claimed_at: null, to_page: to }).eq("id", c.id)),
    // A page the next chunk already starts on needs no chunk of its own.
    addChunk: async (row: Record<string, unknown>) =>
      check(await chunks().upsert(row, { onConflict: "cookbook_id,from_page", ignoreDuplicates: true })),
    removeChunk: async (c: { id: number }) => check(await chunks().delete().eq("id", c.id)),
    chunksOf: async (bookId: string) =>
      check(await chunks().select("from_page, to_page").eq("cookbook_id", bookId)) ?? [],
    book: async (id: string) =>
      check(await supabase.from("cookbooks").select("id, recipes, read_through, skipped").eq("id", id).maybeSingle()),
    saveBook: async (id: string, change: Record<string, unknown>) =>
      check(await supabase.from("cookbooks").update(change).eq("id", id)),
    pages: async (bookId: string, from: number, to: number) => {
      const out = [];
      for (let page = from; page <= to; page++) {
        const file = check(await supabase.storage.from(BUCKET).download(pagePath(bookId, page)));
        out.push({ page, imageBase64: encodeBase64(new Uint8Array(await file.arrayBuffer())) });
      }
      return out;
    },
    removePages: async (bookId: string, pages: number[]) =>
      check(await supabase.storage.from(BUCKET).remove(pages.map((p) => pagePath(bookId, p)))),
  };
  const ask = (pages: { page: number; imageBase64: string }[]) =>
    askGemini(pages, { apiKey, models: MODELS, deadline: AbortSignal.timeout(READ_DEADLINE_MS) });

  try {
    const result = await readNext(db, ask);
    console.log("read-cookbooks", JSON.stringify(result));
    return json(result);
  } catch (e) {
    console.error("read-cookbooks", String(e));
    return json({ error: String(e) }, 500);
  }
});
