// read-receipt — reads grocery receipt screenshots, photos or order PDFs
// (usually Walmart) with Gemini, matches each item to the household's price
// list, and saves the result as a receipts row for the person to approve on
// the Prices page. It never changes a price itself.
//
// Editor-only: everything runs with the caller's JWT, so RLS keeps it to their
// own price book. The images are not stored.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { tidyReceipt } from "./receipt.js";

const MODEL = Deno.env.get("GEMINI_MODEL") || "gemini-flash-latest";
const MODELS = [...new Set([MODEL, "gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-3.5-flash", "gemini-3.5-flash-lite"])];

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

function prompt(priceList: { id: number; name: string; size: string | null }[]): string {
  return [
    "You are reading a grocery receipt: screenshots or photos of a store receipt, or an online order's invoice",
    "(usually Walmart). It may span several images or pages; treat them as one receipt.",
    "",
    "List every item bought. For each item give:",
    "- name: the product's full name without its package size, e.g. 'Great Value Black Beans'. Expand",
    "  receipt abbreviations ('GV BLK BNS' -> 'Great Value Black Beans').",
    "- size: the package size or unit, e.g. '15 oz can', '10 oz bag (frozen)', '64 fl oz', 'per lb' for",
    "  items sold by weight, 'each' for single produce. null if not shown.",
    "- qty: how many were bought (default 1).",
    "- price: the price of ONE unit. Receipts usually show the line total for the quantity, so divide it",
    "  by qty (Qty 2 at $3.64 -> 1.82). For weighed items give the price per lb when it is shown.",
    "- match_id: the id of the same product and size in the household's price list below, or null if it",
    "  is not there. Only match the same product, not a similar one.",
    "Skip subtotals, taxes, fees, delivery, tips, discounts, bag charges and payment lines.",
    "Also give the store name and the purchase date as YYYY-MM-DD if shown.",
    "",
    "Household price list (id, name, size):",
    priceList.length ? priceList.map((p) => `${p.id} | ${p.name} | ${p.size ?? ""}`).join("\n") : "(empty)",
    "",
    "Return ONLY a JSON object:",
    '{"store": string|null, "purchased_on": string|null, "items": [{"name": string, "size": string|null,',
    ' "qty": number, "price": number, "match_id": number|null}]}',
  ].join("\n");
}

function stripFences(s: string): string {
  return s.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
  );
  const { data: isEditor } = await supabase.rpc("is_editor");
  if (!isEditor) return json({ error: "Not authorized to read receipts" }, 403);

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "Receipt reading isn't configured yet (missing GEMINI_API_KEY)." }, 503);

  let images: { imageBase64: string; mimeType: string }[] = [];
  try {
    const body = await req.json();
    images = (Array.isArray(body?.images) ? body.images : [])
      .filter((i: { imageBase64?: string }) => i?.imageBase64)
      .map((i: { imageBase64: string; mimeType?: string }) => ({ imageBase64: i.imageBase64, mimeType: i.mimeType ?? "image/jpeg" }));
  } catch (_) { /* falls through to the empty check */ }
  if (!images.length) return json({ error: "No receipt provided" }, 400);

  const { data: prices, error: pricesError } = await supabase.from("prices").select("id, name, size").order("name");
  if (pricesError) return json({ error: "Couldn't load your price list: " + pricesError.message }, 500);

  const payload = {
    contents: [{
      parts: [
        { text: prompt(prices ?? []) },
        ...images.map((i) => ({ inline_data: { mime_type: i.mimeType, data: i.imageBase64 } })),
      ],
    }],
    generationConfig: { responseMimeType: "application/json", temperature: 0 },
  };

  // Same fallback as import-photo: retry a busy model, then try lighter ones.
  let resp: Response | null = null;
  let lastStatus = 0;
  let lastDetail = "";
  for (const model of MODELS) {
    let hardError = false;
    for (let attempt = 0; attempt < 2 && !resp; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 500 * attempt));
      let r: Response;
      try {
        r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
        );
      } catch (_) {
        lastStatus = 0; lastDetail = "network error"; continue;
      }
      if (r.ok) { resp = r; break; }
      lastStatus = r.status;
      lastDetail = (await r.text()).slice(0, 300);
      if (r.status === 503) continue;
      if (r.status === 404 || r.status === 429) break;
      hardError = true; break;
    }
    if (resp || hardError) break;
  }
  if (!resp) {
    console.error("Gemini HTTP", lastStatus, lastDetail);
    return json({
      error: lastStatus === 503 ? "The reader is busy right now — please try again in a moment." : `Receipt reader error (${lastStatus}).`,
    }, 502);
  }

  let raw: unknown;
  try {
    const data = await resp.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    raw = JSON.parse(stripFences(text));
  } catch (e) {
    console.error("Gemini parse error", String(e));
    return json({ error: "Couldn't read that receipt." }, 502);
  }

  const receipt = tidyReceipt(raw, prices ?? []);
  if (!receipt.items.length) return json({ error: "Couldn't find any items on that receipt." }, 422);

  const { data: saved, error: saveError } = await supabase
    .from("receipts")
    .insert({ store: receipt.store, purchased_on: receipt.purchased_on, items: receipt.items })
    .select("id, store, purchased_on, items, status, created_at")
    .single();
  if (saveError) return json({ error: "Couldn't save the receipt: " + saveError.message }, 500);
  return json(saved);
});
