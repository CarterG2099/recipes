/**
 * importing.js — decisions about imports that don't need the browser.
 */

/**
 * Should saving this recipe fetch its Source URL first instead of saving?
 *
 * People paste a link into Source URL expecting it to fill the recipe in, then
 * save a title and nothing else. So: when there's a link but no ingredients and
 * no instructions, import it once for review. `alreadyTriedUrl` is the link we
 * last auto-imported; saving again with the same link saves as-is, so a page
 * with no readable recipe can't trap the form in a loop.
 */
export function shouldImportOnSave(payload, alreadyTriedUrl) {
  const url = payload.source_url;
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (url === alreadyTriedUrl) return false;
  return !payload.ingredients.length && !payload.instructions.length;
}

/**
 * Pull a recipe link out of whatever was pasted, or null if there isn't one.
 *
 * Phones paste more than the link: a share sheet's Copy often gives
 * "Meringue Cookies — Sugar Spun Run https://…", and people type addresses
 * without "https://". Take the first http(s) link in the text; failing that,
 * treat a lone "example.com/…" as https.
 */
export function findRecipeUrl(text) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const linked = s.match(/https?:\/\/[^\s<>"']+/i);
  let candidate = linked ? linked[0].replace(/[).,!?]+$/, '') : null;
  if (!candidate) {
    if (/\s/.test(s) || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/|$)/i.test(s)) return null;
    candidate = `https://${s}`;
  }
  try {
    const u = new URL(candidate);
    if (!u.hostname.includes('.')) return null;
    return u.href;
  } catch {
    return null;
  }
}

/** A draft with neither ingredients nor steps didn't find a recipe. */
export function isEmptyDraft(draft) {
  return !(draft?.ingredients || []).length && !(draft?.instructions || []).length;
}

/**
 * The embedded player for a recipe's source video: { site, src }, or null when
 * the link isn't to a TikTok video or an Instagram post. TikTok's player needs
 * the video's number, which only full links carry (/@name/video/123…); the
 * share button's short links (/t/…, vm.tiktok.com) don't, so for those src is
 * null and `short` is the link, for the tiktok-video function to look up.
 */
export const tiktokPlayer = (id) => `https://www.tiktok.com/player/v1/${id}`;

export function videoEmbed(sourceUrl) {
  let u;
  try {
    u = new URL(String(sourceUrl ?? ''));
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  const on = (d) => host === d || host.endsWith(`.${d}`);
  if (on('tiktok.com')) {
    const id = u.pathname.match(/\/video\/(\d{6,})/)?.[1];
    if (id) return { site: 'TikTok', src: tiktokPlayer(id) };
    const short = host === 'vm.tiktok.com' || host === 'vt.tiktok.com' || /^\/t\/[A-Za-z0-9]+\/?$/.test(u.pathname);
    return short ? { site: 'TikTok', src: null, short: u.href } : null;
  }
  if (on('instagram.com')) {
    // A share link names no post (/share/reel/X's X isn't the post's code); its
    // post is looked up like a TikTok short link.
    if (/^\/share\/(?:(?:p|reels?)\/)?[A-Za-z0-9_-]+\/?$/.test(u.pathname)) return { site: 'Instagram', src: null, short: u.href };
    const code = u.pathname.match(/^\/(?:(?!share\/)[^/]+\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]+)/)?.[1];
    return code ? { site: 'Instagram', src: `https://www.instagram.com/p/${code}/embed/` } : null;
  }
  return null;
}

/**
 * The link handed to the app by a share (Android's share menu fills url, text
 * or title depending on the app sharing; the iPhone Shortcut fills url), or null.
 */
export function sharedLink(params) {
  for (const key of ['url', 'text', 'title']) {
    const link = findRecipeUrl(params.get(key));
    if (link) return link;
  }
  return null;
}

/**
 * What to tell a person when a link import fails, from the function's error.
 * The import-url function says "Could not fetch that URL" when the site can't
 * be reached or refuses us; anything else is our side.
 */
export function linkErrorMessage(detail) {
  if (/instagram didn't let us read/i.test(detail || '')) {
    return "Instagram didn't let us read that post. Take screenshots of the recipe and add those instead.";
  }
  if (/no recipe in the (tiktok|instagram|facebook)/i.test(detail || '')) {
    return "That post's description doesn't have the recipe written out. Try screenshots of the recipe instead.";
  }
  if (/could not fetch/i.test(detail || '')) {
    return "We couldn't open that page. Check the link is complete, or try a screenshot instead.";
  }
  return 'Something went wrong reading that link. Please try again in a moment.';
}

/**
 * The player address for a recipe's source video (see videoEmbed), or null
 * when a short link's video can't be found. A TikTok short link's or Instagram
 * share link's full link is looked up first (lookUp: the tiktok-video
 * function); the answer must itself be a full video link of the same site, so
 * nothing else can end up in the player.
 */
export async function playerFor(video, lookUp) {
  if (!video) return null;
  if (video.src) return video.src;
  const found = videoEmbed((await lookUp(video.short))?.video);
  return found?.site === video.site ? found.src : null;
}
