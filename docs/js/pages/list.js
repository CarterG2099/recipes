/**
 * list.js (page) — the household's shopping list. Recipes are put on it from
 * their page ("Add to list") or here, each at a number of batches; the lines
 * are worked out from them (shopping.js) and ticked off as you shop. Ticks,
 * things added by hand and staples you're out of are kept in
 * shopping_list_items, so everyone in the household sees the same list; it is
 * read again whenever the page comes back into view.
 */

import { supabase } from '../supabase.js';
import { invokeFunction } from '../reading.js';
import { MEASURES_URL } from '../costs.js';
import { fmtMoney } from '../prices.js';
import { buildList, byAisle, listTotal, stepTimes, OTHER } from '../shopping.js';

const batchText = (n) => {
  const t = { 0.5: '½', 1.5: '1½', 2.5: '2½', 3.5: '3½' }[n] ?? String(n);
  return `${t}×`;
};

// Plates' measures.js, once loaded. Kept out of the component: Alpine would wrap
// the module in a proxy, which a module's fixed exports don't allow.
let measures = null;

window.listPage = function listPage() {
  return {
    loading: true,
    error: '',
    onList: [],         // [{ id, recipe_id, times, recipe }]
    items: [],          // shopping_list_items rows
    prices: [],
    measuresReady: false,
    learned: [],
    pantryOpen: false,
    extra: '',
    allRecipes: [],     // for "Add a recipe"
    picking: false,
    pick: '',

    async init() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { window.location.href = '/'; return; }
      const { data: editor } = await supabase.rpc('is_editor');
      if (!editor) { window.location.href = '/'; return; }
      // Plates' measures turn amounts into packages to buy; the list still works without them.
      const [m, reference] = await Promise.all([
        import(MEASURES_URL).catch((e) => { console.warn("Couldn't load Plates' measures.js, so no counts:", e); return null; }),
        invokeFunction('lookup-usda', { mode: 'reference' }).catch(() => null),
        this.load(),
      ]);
      measures = m;
      this.measuresReady = Boolean(m);
      this.learned = reference?.measures || [];
      this.loading = false;
      // Someone else in the household may have ticked things off meanwhile.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.load(); });
    },

    async load() {
      const [r, i, p] = await Promise.all([
        supabase.from('shopping_list_recipes').select('id, recipe_id, times').order('id'),
        supabase.from('shopping_list_items').select('id, item, name, checked').order('id'),
        supabase.from('prices').select('id, name, size, price, seen_on, ingredient_key'),
      ]);
      const failed = r.error || i.error || p.error;
      if (failed) { this.error = "Couldn't load the list: " + failed.message; return; }
      const ids = (r.data || []).map((x) => x.recipe_id);
      let recipes = [];
      if (ids.length) {
        const res = await supabase.from('recipes').select('id, title, ingredient_items').in('id', ids);
        if (res.error) { this.error = "Couldn't load the list: " + res.error.message; return; }
        recipes = res.data || [];
      }
      const byId = new Map(recipes.map((x) => [x.id, x]));
      this.onList = (r.data || []).filter((x) => byId.has(x.recipe_id)).map((x) => ({ ...x, recipe: byId.get(x.recipe_id) }));
      this.items = i.data || [];
      this.prices = p.data || [];
      this.error = '';
    },

    // ── what's shown ──
    get built() {
      const checked = new Set(this.items.filter((x) => x.checked).map((x) => x.item));
      const out = new Set(this.items.filter((x) => x.item.startsWith('pantry:')).map((x) => x.item.slice(7)));
      void this.measuresReady;   // worked out again once the measures arrive
      const list = buildList(this.onList.map((x) => ({ recipe: x.recipe, times: x.times })), this.prices, measures, { checked, out }, this.learned);
      const extras = this.items.filter((x) => x.item.startsWith('extra:')).map((x) => ({
        id: x.item, key: x.item, name: x.name || x.item.slice(6), aisle: OTHER, amount: '', recipes: ['Added by hand'],
        checked: x.checked, buy: '', cost: null, extra: true,
      }));
      return { lines: [...list.lines, ...extras], pantry: list.pantry };
    },
    get groups() { return byAisle(this.built.lines); },
    get pantry() { return this.built.pantry; },
    get totals() { return listTotal(this.built.lines); },
    get empty() { return !this.onList.length && !this.built.lines.length; },
    get headline() { return this.totals.total > 0 ? `About ${fmtMoney(this.totals.total)}` : 'Shopping list'; },
    get subline() {
      const t = this.totals;
      if (!t.all) return 'Add recipes to make one list for the store.';
      const parts = [`${t.left} of ${t.all} left to get`];
      if (t.unpriced) parts.push(`${t.unpriced} without a price`);
      return parts.join(' · ');
    },
    batchText,
    fmtMoney,
    lineNote(line) {
      return [line.buy && `Buy ${line.buy}`, line.recipes.join(' + ')].filter(Boolean).join(' · ');
    },

    // ── changing it ──
    async setTimes(row, by) {
      const times = stepTimes(row.times, by);
      if (times === Number(row.times)) return;
      const before = row.times;
      row.times = times;
      const { error } = await supabase.from('shopping_list_recipes').update({ times }).eq('id', row.id);
      if (error) { row.times = before; this.fail(error); }
    },
    async removeRecipe(row) {
      const before = this.onList;
      this.onList = this.onList.filter((x) => x.id !== row.id);
      const { error } = await supabase.from('shopping_list_recipes').delete().eq('id', row.id);
      if (error) { this.onList = before; this.fail(error); }
    },
    async toggle(line) {
      const checked = !line.checked;
      const had = this.items.find((x) => x.item === line.id);
      if (had) had.checked = checked;
      else this.items.push({ item: line.id, name: null, checked });
      const { error } = await supabase.from('shopping_list_items')
        .upsert({ item: line.id, checked, ...(line.extra ? { name: line.name } : {}) }, { onConflict: 'book,item' });
      if (error) { this.fail(error); await this.load(); }
    },
    async addExtra() {
      const name = this.extra.trim();
      if (!name) return;
      const item = `extra:${name.toLowerCase()}`;
      this.extra = '';
      if (this.items.some((x) => x.item === item)) return;
      this.items.push({ item, name, checked: false });
      const { error } = await supabase.from('shopping_list_items').upsert({ item, name, checked: false }, { onConflict: 'book,item' });
      if (error) { this.fail(error); await this.load(); }
    },
    async removeExtra(line) {
      this.items = this.items.filter((x) => x.item !== line.id);
      const { error } = await supabase.from('shopping_list_items').delete().eq('item', line.id);
      if (error) { this.fail(error); await this.load(); }
    },
    async outOf(staple) {
      const item = `pantry:${staple.key}`;
      this.items.push({ item, name: staple.name, checked: false });
      const { error } = await supabase.from('shopping_list_items').upsert({ item, name: staple.name, checked: false }, { onConflict: 'book,item' });
      if (error) { this.fail(error); await this.load(); }
    },
    async startOver() {
      if (!window.confirm('Take everything off the list and start a new one?')) return;
      const [a, b] = await Promise.all([
        supabase.from('shopping_list_recipes').delete().gt('id', 0),
        supabase.from('shopping_list_items').delete().gt('id', 0),
      ]);
      if (a.error || b.error) this.fail(a.error || b.error);
      await this.load();
    },

    // ── adding a recipe from here ──
    async openPicker() {
      this.picking = true;
      if (this.allRecipes.length) return;
      const { data, error } = await supabase.from('recipes').select('id, title').order('title');
      if (error) { this.fail(error); return; }
      this.allRecipes = data || [];
    },
    get pickable() {
      const q = this.pick.trim().toLowerCase();
      const on = new Set(this.onList.map((x) => x.recipe_id));
      return this.allRecipes.filter((r) => !on.has(r.id) && (!q || r.title.toLowerCase().includes(q))).slice(0, 8);
    },
    async addRecipe(r) {
      const { error } = await supabase.from('shopping_list_recipes').upsert({ recipe_id: r.id, times: 1 }, { onConflict: 'book,recipe_id' });
      if (error) { this.fail(error); return; }
      this.picking = false;
      this.pick = '';
      await this.load();
    },

    fail(error) {
      Alpine.store('ui').showToast("Couldn't save that: " + (error?.message || 'try again.'));
    },
  };
};
