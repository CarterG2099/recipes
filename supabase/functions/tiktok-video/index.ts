// tiktok-video — the full video link a short share link stands for, so the
// recipe page can play the video: TikTok's and Instagram's players need the
// video's number or code, their share links don't carry it, and a browser
// can't follow them to the site itself. TikTok short links give
// /@name/video/123…, Instagram /share/… links give /p/CODE/. Callable with the
// public anon key because anyone can view a recipe; it answers only for those
// share links and returns only the link, so it can't be used to fetch anything else.
import { isShortTikTok, videoFromShortLink } from "../import-url/tiktok.js";
import { isInstagramShare, postFromShareLink } from "../import-url/social.js";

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
  const video = isShortTikTok(url) ? await videoFromShortLink(url)
    : isInstagramShare(url) ? await postFromShareLink(url)
    : undefined;
  if (video === undefined) return json({ error: "Only TikTok short links and Instagram share links" }, 400);
  console.error("tiktok-video", url, video ?? "not found");
  return json({ video });
});
