/**
 * recent.js — the recipes opened most recently on this phone or computer, so
 * the one being cooked or worked on is at the top of the list. Kept in
 * localStorage: it is per device, and nothing about it is sent anywhere.
 */

const KEY = 'recentRecipes';
/** Kept a few more than are shown, so a deleted one doesn't leave a gap. */
const KEEP = 10;

const read = (store) => {
  try {
    const v = JSON.parse(store.getItem(KEY));
    return Array.isArray(v) ? v.filter((id) => id != null) : [];
  } catch (_) {
    return [];
  }
};

/** Note that recipe `id` was just opened: it moves to the front. */
export function rememberView(id, store = globalThis.localStorage) {
  if (id == null || !store) return;
  const ids = [id, ...read(store).filter((x) => String(x) !== String(id))].slice(0, KEEP);
  try { store.setItem(KEY, JSON.stringify(ids)); } catch (_) { /* full or unavailable */ }
}

/** The `n` most recently opened of `recipes`, newest first. */
export function recentRecipes(recipes, n = 3, store = globalThis.localStorage) {
  if (!store) return [];
  const byId = new Map((recipes || []).map((r) => [String(r.id), r]));
  return read(store).map((id) => byId.get(String(id))).filter(Boolean).slice(0, n);
}
