// tiktok-video — the full video link (/@name/video/123…) a TikTok short share
// link stands for, so the recipe page can play the video: TikTok's player needs
// the video's number, short links don't carry it, and a browser can't follow
// them to TikTok itself. Callable with the public anon key because anyone can view a
// recipe; it answers only for TikTok short links and returns only the link,
// so it can't be used to fetch anything else.
import { isShortTikTok, videoFromShortLink } from "../import-url/tiktok.js";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  let url = "";
  try {
    url = String((await req.json()).url ?? "");
  } catch (_) { /* falls through to the check */ }
  if (!isShortTikTok(url)) return json({ error: "Only TikTok short links" }, 400);
  const video = await videoFromShortLink(url);
  console.error("tiktok-video", url, video ?? "not found");
  return json({ video });
});
