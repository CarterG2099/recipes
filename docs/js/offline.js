/**
 * offline.js — the recipes kept on this phone, so the list and every recipe
 * open at once and work with no signal.
 *
 * The whole table is small (a few dozen rows), so the browse page saves every
 * row it loads, and the recipe page shows the saved copy first and the
 * network's copy when it arrives. Saved in localStorage: it can be cleared or
 * unavailable (private browsing), and then the pages simply wait for the
 * network as before.
 */

const KEY = 'recipes:all';

function read(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; }
}

function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* full or unavailable */ }
}

/** Every saved recipe, or null when none has been saved. */
export function savedRecipes() {
  const all = read(KEY);
  return Array.isArray(all) ? all : null;
}

export function saveRecipes(rows) {
  write(KEY, rows ?? []);
}

/** One saved recipe by id, or null. */
export function savedRecipe(id) {
  return (savedRecipes() ?? []).find((r) => String(r.id) === String(id)) ?? null;
}

/** Keep one recipe's latest copy, in place or added. */
export function saveRecipe(row) {
  const all = savedRecipes() ?? [];
  const at = all.findIndex((r) => String(r.id) === String(row.id));
  if (at >= 0) all[at] = row; else all.push(row);
  write(KEY, all);
}

/** Drop a deleted recipe. */
export function forgetRecipe(id) {
  write(KEY, (savedRecipes() ?? []).filter((r) => String(r.id) !== String(id)));
}

// ---- an edit that couldn't be saved yet ---------------------------------------

const draftKey = (id) => `recipes:draft:${id ?? 'new'}`;

/** The form of an edit that couldn't reach the server, kept until it does. */
export function savedDraft(id) { return read(draftKey(id)); }
export function saveDraft(id, form) { write(draftKey(id), form); }
export function forgetDraft(id) {
  try { localStorage.removeItem(draftKey(id)); } catch (_) { /* unavailable */ }
}

/** Whether an error means the network, not the server, said no. */
export function isOffline(error) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = String(error?.message ?? error ?? '');
  return /Failed to fetch|NetworkError|Load failed|network/i.test(msg);
}

// ---- nutrition being calculated on the server ---------------------------------

const CALC_KEY = 'recipes:calculating';

/** How long a Calculate is waited on before it counts as failed. */
export const CALC_WAIT_MS = 3 * 60 * 1000;

/**
 * Recipes whose Calculate was pressed on this phone, by id, with when. The
 * server saves the numbers even if the page closes, so a page opened while one
 * is running shows it as running and waits for the saved numbers.
 */
export const calculating = {
  mark(id, now = Date.now()) { write(CALC_KEY, { ...(read(CALC_KEY) ?? {}), [id]: now }); },
  /** When it was pressed, or null when it wasn't or it has been too long. */
  since(id, now = Date.now()) {
    const at = (read(CALC_KEY) ?? {})[id];
    return typeof at === 'number' && now - at < CALC_WAIT_MS ? at : null;
  },
  forget(id) {
    const all = read(CALC_KEY) ?? {};
    delete all[id];
    write(CALC_KEY, all);
  },
};

// ---- the shopping list ------------------------------------------------------------

const LIST_KEY = 'recipes:list';
const PENDING_KEY = 'recipes:list:pending';

/** The list as it last loaded (and was changed here since), or null. */
export function savedList() {
  const list = read(LIST_KEY);
  return list && typeof list === 'object' && Array.isArray(list.onList) ? list : null;
}
export function saveList(list) { write(LIST_KEY, list); }

/**
 * Changes to the list's lines made with no signal, by item, the last one for
 * each winning: { [item]: { upsert: row } or { remove: true } }.
 */
export function pendingItems() {
  const all = read(PENDING_KEY);
  return all && typeof all === 'object' ? all : {};
}
export function queueItem(item, change) { write(PENDING_KEY, { ...pendingItems(), [item]: change }); }
export function forgetPending(items) {
  const all = pendingItems();
  for (const item of items) delete all[item];
  write(PENDING_KEY, all);
}
