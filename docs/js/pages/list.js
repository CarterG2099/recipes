/**
 * list.js (page) — the household's shopping list. Recipes are put on it from
 * their page ("Add to list") or here, each at a number of batches; the lines
 * are worked out from them (shopping.js) and ticked off as you shop. Ticks,
 * things added by hand and staples you're out of are kept in
 * shopping_list_items, so everyone in the household sees the same list; it is
 * read again whenever the page comes back into view.
 *
 * The household's stores (shopping_stores) split the list, and each food
 * remembers its store and whether they usually have it (shopping_foods), so
 * those outlive "Start a new list". Taking a line off just this list is an
 * 'off:<line id>' row in shopping_list_items.
 */

import { supabase } from '../supabase.js';
import { invokeFunction } from '../reading.js';
import { MEASURES_URL } from '../costs.js';
import { fmtMoney } from '../prices.js';
import { buildList, byStore, foodOf, listTotal, stepTimes, OTHER } from '../shopping.js';
import { storedItem } from '../ingredients.js';
import { savedList, saveList, pendingItems, queueItem, forgetPending, isOffline } from '../offline.js';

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
    offline: false,     // showing the copy kept on this phone; changes wait to be sent
    swipe: null,        // a line being swiped: { id, x0, y0, dx, moved, width }
    editing: null,      // the id of the line being edited
    editText: '',
    _tap: null,         // the last tap on a line, to tell a double tap: { id, at }
    onList: [],         // [{ id, recipe_id, times, recipe }]
    items: [],          // shopping_list_items rows
    prices: [],
    measuresReady: false,
    learned: [],
    pantryOpen: false,
    extra: '',
    stores: [],         // the household's store names, oldest first
    foods: [],          // shopping_foods rows: { food, store, usually_have }
    menuFor: null,      // the line whose ⋯ sheet is open
    newStore: '',
    addingStore: false,
    addTo: null,        // the store whose add box is open
    managing: false,    // the Stores sheet: order, rename, remove
    renames: {},        // store name -> what's typed in its rename box
    addText: '',
    allRecipes: [],     // for "Add a recipe"
    picking: false,
    pick: '',

    async init() {
      // The copy kept on this phone shows at once, and is all there is with no signal.
      const saved = savedList();
      if (saved) { this._apply(saved); this.loading = false; }
      const noSignal = (error) => Boolean(saved) && (isOffline(error) || navigator.onLine === false);
      const { data: { session }, error: sessionError } = await supabase.auth.getSession();
      if (!session && !noSignal(sessionError)) { window.location.href = '/'; return; }
      const { data: editor, error: editorError } = await supabase.rpc('is_editor');
      if (!editor && !noSignal(editorError)) { window.location.href = '/'; return; }
      // Plates' measures turn amounts into packages to buy; the list still works without them.
      const [m, reference] = await Promise.all([
        import(MEASURES_URL).catch((e) => { console.warn("Couldn't load Plates' measures.js, so no counts:", e); return null; }),
        invokeFunction('lookup-usda', { mode: 'reference' }).catch(() => null),
        this.load(),
      ]);
      measures = m;
      this.measuresReady = Boolean(m);
      if (reference?.measures) { this.learned = reference.measures; this._keep(); }
      this.loading = false;
      // Someone else in the household may have ticked things off meanwhile.
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.load(); });
      // Back in signal: send what waited, and catch up.
      window.addEventListener('online', () => this.load());
    },

    _apply(list) {
      this.onList = list.onList || [];
      this.items = list.items || [];
      this.prices = list.prices || [];
      this.stores = list.stores || [];
      this.foods = list.foods || [];
      this.learned = list.learned || [];
    },
    _keep() {
      saveList({ onList: this.onList, items: this.items, prices: this.prices, stores: this.stores, foods: this.foods, learned: this.learned });
    },
    // Changes made with no signal, sent in the order they were made.
    async _sendPending() {
      for (const [item, change] of Object.entries(pendingItems())) {
        const { error } = change.remove
          ? await supabase.from('shopping_list_items').delete().eq('item', item)
          : await supabase.from('shopping_list_items').upsert(change.upsert, { onConflict: 'book,item' });
        if (error && isOffline(error)) return false;
        forgetPending([item]);
        if (error) this.fail(error);
      }
      return true;
    },
    // One line of the list changed here: kept on the phone at once, and kept
    // as waiting until the server has it, so a page closed or offline sends it
    // later; the newest change to a line is the one that waits.
    async _writeItem(item, row) {
      this._keep();
      queueItem(item, row ? { upsert: row } : { remove: true });
      const { error } = row
        ? await supabase.from('shopping_list_items').upsert(row, { onConflict: 'book,item' })
        : await supabase.from('shopping_list_items').delete().eq('item', item);
      if (error && isOffline(error)) { this.offline = true; return; }
      forgetPending([item]);
      if (error) { this.fail(error); await this.load(); }
    },

    async load() {
      if (!(await this._sendPending())) { this.offline = true; return; }
      const [r, i, p, st, f] = await Promise.all([
        supabase.from('shopping_list_recipes').select('id, recipe_id, times').order('id'),
        supabase.from('shopping_list_items').select('id, item, name, checked').order('id'),
        supabase.from('prices').select('id, name, size, price, seen_on, store, ingredient_key'),
        supabase.from('shopping_stores').select('name, position').order('position').order('id'),
        supabase.from('shopping_foods').select('food, store, usually_have'),
      ]);
      const failed = r.error || i.error || p.error || st.error || f.error;
      if (failed && isOffline(failed) && savedList()) { this.offline = true; return; }
      if (failed) { this.error = "Couldn't load the list: " + failed.message; return; }
      const ids = (r.data || []).map((x) => x.recipe_id);
      let recipes = [];
      if (ids.length) {
        const res = await supabase.from('recipes').select('id, title, ingredient_items').in('id', ids);
        if (res.error && isOffline(res.error) && savedList()) { this.offline = true; return; }
        if (res.error) { this.error = "Couldn't load the list: " + res.error.message; return; }
        recipes = res.data || [];
      }
      const byId = new Map(recipes.map((x) => [x.id, x]));
      this.onList = (r.data || []).filter((x) => byId.has(x.recipe_id)).map((x) => ({ ...x, recipe: byId.get(x.recipe_id) }));
      this.items = i.data || [];
      this.prices = p.data || [];
      this.stores = (st.data || []).map((x) => x.name);
      this.foods = f.data || [];
      this.error = '';
      this.offline = false;
      this._keep();
    },

    // ── what's shown ──
    get built() {
      const checked = new Set(this.items.filter((x) => x.checked).map((x) => x.item));
      const out = new Set(this.items.filter((x) => x.item.startsWith('pantry:')).map((x) => x.item.slice(7)));
      const have = new Set(this.foods.filter((x) => x.usually_have).map((x) => x.food));
      const off = new Set(this.items.filter((x) => x.item.startsWith('off:')).map((x) => x.item.slice(4)));
      void this.measuresReady;   // worked out again once the measures arrive
      const storeOf = new Map(this.foods.filter((x) => this.stores.includes(x.store)).map((x) => [x.food, x.store]));
      const list = buildList(this.onList.map((x) => ({ recipe: x.recipe, times: x.times })), this.prices, measures, { checked, out, have, storeOf }, this.learned);
      const extras = this.items.filter((x) => x.item.startsWith('extra:')).map((x) => ({
        id: x.item, key: x.item, name: x.name || x.item.slice(6), aisle: OTHER, amount: '', recipes: [],
        checked: x.checked, buy: '', cost: null, stores: [], extra: true,
      }));
      // A line edited on this list ("3 limes" made "4 limes") is read from what
      // was typed: its amount, name and price, at the store it was at.
      const edits = new Map(this.items.filter((x) => x.item.startsWith('edit:')).map((x) => [x.item.slice(5), x.name]));
      const edited = (l) => {
        const original = [l.amount, l.name].filter(Boolean).join(' ');
        const text = edits.get(l.id);
        if (!text) return { ...l, original };
        // Something added by hand stays exactly as typed, as it was when added:
        // the reader would drop notes like "(winco)".
        if (l.extra) return { ...l, name: text, original, edited: true };
        const item = storedItem(text);
        const [read] = item
          ? buildList([{ recipe: { title: '', ingredient_items: [{ ...item, staple: false }] }, times: 1 }], this.prices, measures,
            { storeOf: { get: () => storeOf.get(l.key) } }, this.learned).lines
          : [];
        const now = read
          ? { name: read.name, amount: read.amount, buy: read.buy, cost: read.cost, stores: read.stores, price: read.price, otherStore: read.otherStore }
          : { name: text, amount: '', buy: '', cost: null, stores: [] };
        return { ...l, ...now, original, edited: true };
      };
      const lines = [...list.lines.filter((l) => !off.has(l.id)), ...extras].map(edited);
      return { lines, pantry: list.pantry, off: off.size };
    },
    get sections() {
      const storeOf = new Map(this.foods.filter((x) => x.store).map((x) => [x.food, x.store]));
      return byStore(this.built.lines, this.stores, storeOf).map((sec) => {
        const t = listTotal(sec.lines);
        return {
          ...sec,
          key: sec.store ?? '',
          name: sec.store ?? 'No store yet',
          note: !sec.lines.length ? '' : [`${t.left} left`, t.total > 0 && `about ${fmtMoney(t.total)}`].filter(Boolean).join(' · '),
        };
      });
    },
    get hasStores() { return this.stores.length > 0; },
    get offNote() { return this.built.off ? `${this.built.off} taken off this list` : ''; },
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
      const from = line.otherStore && (line.otherStore === 'Estimate' ? 'estimated price' : `${line.otherStore} price`);
      return [line.buy && `Buy ${line.buy}`, from, line.recipes.join(' + ')].filter(Boolean).join(' · ');
    },

    // ── stores, and what each food remembers ──
    _food(line) { return this.foods.find((x) => x.food === foodOf(line)); },
    storeOf(line) { return this._food(line)?.store ?? null; },
    usuallyHave(line) { return Boolean(this._food(line)?.usually_have); },
    async _saveFood(food, change) {
      const had = this.foods.find((x) => x.food === food);
      const before = had ? { ...had } : null;
      if (had) Object.assign(had, change);
      else this.foods.push({ food, store: null, usually_have: false, ...change });
      const { error } = await supabase.from('shopping_foods').upsert({ food, ...change }, { onConflict: 'book,food' });
      if (error) {
        if (before) Object.assign(had, before); else this.foods = this.foods.filter((x) => x.food !== food);
        this.fail(error);
      }
    },
    setStore(line, store) { return this._saveFood(foodOf(line), { store }); },
    async toggleHave(line) {
      const have = !this.usuallyHave(line);
      this.menuFor = null;
      await this._saveFood(foodOf(line), { usually_have: have });
      // Back on the list as "out of it" from before? Not any more.
      if (have) await this._dropItem(`pantry:${line.key}`);
    },
    async addStore() {
      const name = this.newStore.trim();
      if (!name) return;
      const line = this.menuFor;
      this.newStore = '';
      this.addingStore = false;
      if (!this.stores.includes(name)) {
        this.stores.push(name);
        const { error } = await supabase.from('shopping_stores').insert({ name, position: this.stores.length - 1 });
        if (error) { this.stores = this.stores.filter((x) => x !== name); this.fail(error); return; }
      }
      if (line) await this.setStore(line, name);
    },
    async removeStore(name) {
      const before = { stores: this.stores, foods: this.foods.map((x) => ({ ...x })) };
      this.stores = this.stores.filter((x) => x !== name);
      for (const x of this.foods) if (x.store === name) x.store = null;
      const [a, b] = await Promise.all([
        supabase.from('shopping_stores').delete().eq('name', name),
        supabase.from('shopping_foods').update({ store: null }).eq('store', name),
      ]);
      if (a.error || b.error) { Object.assign(this, before); this.fail(a.error || b.error); return; }
      const had = before.foods.filter((x) => x.store === name).map((x) => x.food);
      this.done(`Removed ${name}`, () => this._unremoveStore(name, before.stores, had));
    },
    // Back in its place, with the foods that were got there.
    async _unremoveStore(name, order, foods) {
      this.stores = order.filter((x) => x === name || this.stores.includes(x));
      for (const x of this.foods) if (foods.includes(x.food)) x.store = name;
      const a = await supabase.from('shopping_stores').insert({ name, position: this.stores.indexOf(name) });
      if (a.error) { this.fail(a.error); await this.load(); return; }
      const results = await Promise.all([
        ...this.stores.map((n, i) => supabase.from('shopping_stores').update({ position: i }).eq('name', n)),
        ...(foods.length ? [supabase.from('shopping_foods').upsert(foods.map((food) => ({ food, store: name })), { onConflict: 'book,food' })] : []),
      ]);
      const failed = results.find((r) => r.error);
      if (failed) { this.fail(failed.error); await this.load(); }
    },
    openStores() {
      this.renames = Object.fromEntries(this.stores.map((s) => [s, s]));
      this.managing = true;
    },
    // Moves a store one place up (-1) or down (1), saving every store's place.
    async moveStore(name, by) {
      const from = this.stores.indexOf(name);
      const to = from + by;
      if (from < 0 || to < 0 || to >= this.stores.length) return;
      const before = this.stores;
      const order = [...before];
      [order[from], order[to]] = [order[to], order[from]];
      this.stores = order;
      const results = await Promise.all(order.map((n, i) => supabase.from('shopping_stores').update({ position: i }).eq('name', n)));
      const failed = results.find((r) => r.error);
      if (failed) { this.stores = before; this.fail(failed.error); }
    },
    async renameStore(name, typed = this.renames[name], undoable = true) {
      const to = String(typed ?? '').trim();
      if (!to || to === name) { this.renames[name] = name; return; }
      if (this.stores.includes(to)) { this.renames[name] = name; this.fail({ message: `There's already a store called ${to}.` }); return; }
      const before = { stores: this.stores, foods: this.foods.map((x) => ({ ...x })), addTo: this.addTo };
      this.stores = this.stores.map((s) => (s === name ? to : s));
      for (const x of this.foods) if (x.store === name) x.store = to;
      if (this.addTo === name) this.addTo = to;
      const { [name]: _, ...rest } = this.renames;
      this.renames = { ...rest, [to]: to };
      const a = await supabase.from('shopping_stores').update({ name: to }).eq('name', name);
      const b = a.error ? {} : await supabase.from('shopping_foods').update({ store: to }).eq('store', name);
      if (a.error || b.error) { Object.assign(this, before); this.renames = Object.fromEntries(this.stores.map((s) => [s, s])); this.fail(a.error || b.error); return; }
      if (undoable) this.done(`Renamed ${name} to ${to}`, () => this.renameStore(to, name, false));
    },
    // Focused straight away, still inside the tap, so a phone opens its
    // keyboard for typing without a second tap on the box.
    openAdd(store, input) {
      this.addTo = store;
      this.addText = '';
      this.$nextTick(() => input?.focus());
    },
    // Emptied first, so the box losing the cursor as it closes adds nothing.
    closeAdd() {
      this.addText = '';
      this.addTo = null;
    },

    // ── a double tap edits a line, on this list only ──
    // The two taps tick it and untick it, so it's left as it was.
    tapLine(line) {
      const at = Date.now();
      if (this._tap?.id === line.id && at - this._tap.at < 400) {
        this._tap = null;
        this.editing = line.id;
        this.editText = [line.amount, line.name].filter(Boolean).join(' ');
        this.$nextTick(() => document.querySelector('.list-edit input')?.focus());
      } else {
        this._tap = { id: line.id, at };
      }
    },
    async saveEdit(line) {
      if (this.editing !== line.id) return;
      this.editing = null;
      const text = this.editText.trim().replace(/\s+/g, ' ');
      const item = `edit:${line.id}`;
      const had = this.items.find((x) => x.item === item);
      const was = had?.name ?? null;
      // Back to what the recipes say, or emptied: the edit goes.
      const now = !text || text === line.original ? null : text;
      if (now === was) return;
      await this._setEdit(item, now);
      this.done(now ? `Changed to ${now}` : `Back to ${line.original}`, () => this._setEdit(item, was));
    },
    async _setEdit(item, text) {
      if (!text) { await this._dropItem(item); return; }
      const had = this.items.find((x) => x.item === item);
      if (had) had.name = text; else this.items.push({ item, name: text, checked: false });
      await this._writeItem(item, { item, name: text, checked: false });
    },

    // ── swiping a line left takes it off the list ──
    swipeStart(e, line) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.swipe = { id: line.id, x0: e.clientX, y0: e.clientY, dx: 0, moved: false, width: e.currentTarget.offsetWidth };
    },
    swipeMove(e) {
      const s = this.swipe;
      if (!s) return;
      const dx = e.clientX - s.x0;
      const dy = e.clientY - s.y0;
      // Up or down first is scrolling, not a swipe. Once it's a swipe the line
      // holds the pointer, so letting go doesn't tick its box.
      if (!s.moved && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) { this.swipe = null; return; }
      if (!s.moved && Math.abs(dx) > 8) {
        s.moved = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
      }
      if (s.moved) s.dx = Math.min(0, dx);
    },
    async swipeEnd(e, line) {
      const s = this.swipe;
      this.swipe = null;
      if (!s?.moved) return;
      if (-s.dx > Math.min(120, s.width * 0.35)) await this.takeOff(line);
    },
    swipeShift(line) { return this.swipe?.id === line.id && this.swipe.moved ? this.swipe.dx : 0; },
    async takeOff(line) {
      this.menuFor = null;
      if (line.extra) return this.removeExtra(line);
      const item = `off:${line.id}`;
      this.items.push({ item, name: line.name, checked: false });
      await this._writeItem(item, { item, name: line.name, checked: false });
      this.done(`Took ${line.name} off the list`, () => this._dropItem(item));
    },
    async putBack() {
      const off = this.items.filter((x) => x.item.startsWith('off:')).map((x) => x.item);
      this.items = this.items.filter((x) => !x.item.startsWith('off:'));
      for (const item of off) await this._writeItem(item, null);
    },
    async _dropItem(item) {
      if (!this.items.some((x) => x.item === item)) return;
      this.items = this.items.filter((x) => x.item !== item);
      await this._writeItem(item, null);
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
      if (error) { this.onList = before; this.fail(error); return; }
      this.done(`Took ${row.recipe.title} off the list`, async () => {
        this.onList = before;
        const back = await supabase.from('shopping_list_recipes').upsert({ recipe_id: row.recipe_id, times: row.times }, { onConflict: 'book,recipe_id' });
        if (back.error) this.fail(back.error);
        await this.load();
      });
    },
    async toggle(line) {
      const checked = !line.checked;
      const had = this.items.find((x) => x.item === line.id);
      if (had) had.checked = checked;
      else this.items.push({ item: line.id, name: null, checked });
      await this._writeItem(line.id, { item: line.id, checked, ...(line.extra ? { name: line.name } : {}) });
    },
    // From the box at the top (no store), or a store's own box.
    async addExtra(store = null) {
      const name = (store ? this.addText : this.extra).trim();
      if (!name) return;
      const item = `extra:${name.toLowerCase()}`;
      if (store) { this.addText = ''; this.addTo = null; } else this.extra = '';
      if (store || this.storeOf({ extra: true, id: item })) await this._saveFood(item, { store });
      if (this.items.some((x) => x.item === item)) return;
      this.items.push({ item, name, checked: false });
      await this._writeItem(item, { item, name, checked: false });
    },
    async removeExtra(line) {
      const had = this.items.find((x) => x.item === line.id);
      if (!had) return;
      const row = { item: had.item, name: had.name, checked: had.checked };
      this.items = this.items.filter((x) => x.item !== line.id);
      await this._writeItem(line.id, null);
      this.done(`Took ${line.name} off the list`, async () => {
        if (this.items.some((x) => x.item === row.item)) return;
        this.items.push({ ...row });
        await this._writeItem(row.item, row);
      });
    },
    async outOf(staple) {
      const item = `pantry:${staple.key}`;
      this.items.push({ item, name: staple.name, checked: false });
      await this._writeItem(item, { item, name: staple.name, checked: false });
    },
    async startOver() {
      const recipes = this.onList.map((x) => ({ recipe_id: x.recipe_id, times: x.times }));
      const items = this.items.map((x) => ({ item: x.item, name: x.name, checked: x.checked }));
      const [a, b] = await Promise.all([
        supabase.from('shopping_list_recipes').delete().gt('id', 0),
        supabase.from('shopping_list_items').delete().gt('id', 0),
      ]);
      await this.load();
      if (a.error || b.error) { this.fail(a.error || b.error); return; }
      this.done('Started a new list', async () => {
        const [c, d] = await Promise.all([
          recipes.length ? supabase.from('shopping_list_recipes').upsert(recipes, { onConflict: 'book,recipe_id' }) : {},
          items.length ? supabase.from('shopping_list_items').upsert(items, { onConflict: 'book,item' }) : {},
        ]);
        if (c.error || d.error) this.fail(c.error || d.error);
        await this.load();
      });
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
      Alpine.store('ui').failed("Couldn't save that: " + (error?.message || 'try again.'));
    },
    done(msg, undo) { Alpine.store('ui').done(msg, undo); },
  };
};
