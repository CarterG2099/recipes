/**
 * prices.js (page) — the household's grocery price list, kept up to date from
 * receipts. A receipt (screenshots, photos or an order PDF) is read by the
 * read-receipt Edge Function into a receipts row; nothing changes until the
 * person approves the new and changed prices here. Unchanged items just get
 * their "last seen" date moved up. Editor-only (RLS keeps each household to
 * its own list).
 */

import { supabase } from '../supabase.js';
import { prepImage, blobToBase64, invokeFunction } from '../reading.js';
import { openCamera } from '../camera.js';
import { fmtMoney, fmtChange, reviewRows, approvalWrites, filterPrices } from '../prices.js';
import { MEASURES_URL, neededPrices, priceSource } from '../costs.js';
import { isPotential } from '../cooking.js';

// Plates' measures.js once loaded, kept out of Alpine's reactive data.
let measures = null;

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const today = () => new Date().toISOString().slice(0, 10);

window.pricesPage = function pricesPage() {
  return {
    prices: [],
    receipts: [],        // still waiting for review, newest first
    chosen: {},          // receipt id -> row keys ticked for saving
    files: [],           // [{ file, preview }] picked for the next receipt
    search: '',
    reading: false,
    savingId: null,
    error: '',
    notice: '',
    editing: null,       // { id, name, size, price, store } while a row is being edited
    adding: { name: '', size: '', price: '', store: 'Walmart' },
    listStores: [],      // the shopping list's store names, offered in the Store boxes
    lookup: null,          // my_price_lookup(): { store, searches_left, checked_at, notes }
    shopNotes: '',         // "How you shop", as typed
    savingNotes: false,
    notesSaved: false,
    loading: true,
    recipes: [],         // the household's own recipes, for "Needed by your recipes"
    measuresReady: false,
    allNeeded: false,    // showing every needed food, not just the first few
    pricing: null,       // { key, name, size, price, store } while adding a needed food's price

    async init() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { window.location.href = '/'; return; }
      const { data: editor } = await supabase.rpc('is_editor');
      if (!editor) { window.location.href = '/'; return; }
      await Promise.all([this.load(), this._loadRecipes(), this._loadLookup(), this._loadStores()]);
      this.loading = false;
    },

    // Where prices are looked up, and how many SerpApi searches the month has
    // left, as price-lookup last saw it.
    async _loadLookup() {
      const { data } = await supabase.rpc('my_price_lookup');
      this.lookup = data || null;
      this.shopNotes = this.lookup?.notes ?? '';
    },
    get notesChanged() { return this.shopNotes.trim() !== (this.lookup?.notes ?? ''); },
    async saveShopNotes() {
      this.savingNotes = true;
      this.error = '';
      const notes = this.shopNotes.trim();
      const { error } = await supabase.rpc('set_shop_notes', { p: notes });
      this.savingNotes = false;
      if (error) { this.error = "Couldn't save how you shop. Try again."; return; }
      this.lookup = { ...this.lookup, notes: notes || null };
      this.shopNotes = notes;
      this.notesSaved = true;
    },
    get lookupNote() {
      const l = this.lookup;
      if (!l?.store || l.searches_left == null) return '';
      const checked = new Date(l.checked_at);
      const today = new Date().toDateString() === checked.toDateString();
      const when = today ? '' : ` (as of ${checked.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`;
      const smiths = l.smiths ? ` Smith's prices look themselves up at ${l.smiths}.` : '';
      return `Walmart prices look themselves up at ${l.store}. ${l.searches_left} lookups left this month${when}.${smiths}`;
    },

    async _loadStores() {
      const { data } = await supabase.from('shopping_stores').select('name').order('id');
      this.listStores = (data || []).map((x) => x.name);
    },
    /** Stores to pick from: Walmart, the shopping list's, and any a price already has. */
    get storeChoices() {
      const seen = this.prices.map((p) => String(p.store ?? '').trim()).filter((x) => x && x.toLowerCase() !== 'estimate');
      return [...new Set(['Walmart', ...this.listStores, ...seen])];
    },
    storeFor(x) { return String(x ?? '').trim() || 'Walmart'; },

    // ── needed by your recipes ──
    // Your household's recipes (not the ones marked potential), and which of
    // their foods have no price, worked out with Plates' measures like costs are.
    async _loadRecipes() {
      const [m, household, res] = await Promise.all([
        import(MEASURES_URL).catch((e) => { console.warn("Couldn't load Plates' measures.js:", e); return null; }),
        supabase.rpc('my_household').then((r) => r.data || []),
        supabase.from('recipes').select('id, title, created_by, tags, ingredient_items'),
      ]);
      if (!m || res.error) return;
      measures = m;
      const { data: { session } } = await supabase.auth.getSession();
      const mine = new Set([session?.user?.email, ...household].filter(Boolean).map((e) => e.toLowerCase()));
      this.recipes = (res.data || []).filter((r) => mine.has(String(r.created_by).toLowerCase()) && !isPotential(r));
      this.measuresReady = true;
    },
    get needed() {
      if (!this.measuresReady) return [];
      return neededPrices(this.recipes, this.prices, measures);
    },
    get neededShown() { return this.allNeeded ? this.needed : this.needed.slice(0, 5); },
    neededWhy(n) {
      const [a, b, ...rest] = n.recipes;
      return [a, b].filter(Boolean).join(', ') + (rest.length ? ` and ${rest.length} more` : '');
    },
    startPricing(n) { this.pricing = { key: n.key, name: n.key.charAt(0).toUpperCase() + n.key.slice(1), size: '', price: '', store: 'Walmart' }; },
    /** Saved linked to the food, so the recipes are costed from it whatever its name. */
    async savePricing() {
      const a = this.pricing;
      const price = Number(a.price);
      if (!a.name.trim() || a.price === '' || !(price >= 0)) { this.error = 'A price needs a name and an amount.'; return; }
      const { error } = await supabase.from('prices')
        .insert({ name: a.name.trim(), size: a.size.trim() || null, price, store: this.storeFor(a.store), seen_on: today(), ingredient_key: a.key });
      if (error) {
        this.error = /duplicate/i.test(error.message) ? 'That item and size is already on your list.' : "Couldn't add it: " + error.message;
        return;
      }
      this.pricing = null;
      this.error = '';
      await this.load();
    },
    source(p) { return priceSource(p); },

    async load() {
      const [{ data: prices, error: pe }, { data: receipts, error: re }] = await Promise.all([
        supabase.from('prices').select('id, name, size, price, seen_on, store, source, checked_on, ingredient_key').order('name'),
        supabase.from('receipts').select('id, store, purchased_on, items, created_at').eq('status', 'review').order('created_at', { ascending: false }),
      ]);
      if (pe || re) { this.error = "Couldn't load prices: " + (pe || re).message; return; }
      this.prices = prices || [];
      this.receipts = receipts || [];
      for (const r of this.receipts) if (!this.chosen[r.id]) this.chosen[r.id] = this.defaultChosen(r);
    },

    fmtMoney,
    fmtChange,

    get shown() { return filterPrices(this.prices, this.search); },

    seenLabel(date) {
      if (!date) return '';
      return new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    },

    // ── adding a receipt ──
    addFiles(list) {
      const picked = [...(list || [])];
      const ok = picked.filter((f) => f.type.startsWith('image/') || isPdf(f));
      this.error = ok.length < picked.length ? 'Only photos, screenshots and PDFs can be read.' : '';
      for (const file of ok) this.files.push({ file, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null });
    },
    removeFile(i) {
      const [gone] = this.files.splice(i, 1);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
    },
    async takePhotos() {
      this.addFiles(await openCamera());
    },

    /** Read the picked files as one receipt; it appears below for review. */
    async readReceipt() {
      if (!this.files.length || this.reading) return;
      this.reading = true;
      this.error = '';
      this.notice = '';
      try {
        const images = [];
        for (const { file } of this.files) {
          if (isPdf(file)) images.push({ imageBase64: await blobToBase64(file), mimeType: 'application/pdf' });
          else {
            const { base64, mimeType } = await prepImage(file);
            images.push({ imageBase64: base64, mimeType });
          }
        }
        const saved = await invokeFunction('read-receipt', { images });
        this.chosen[saved.id] = this.defaultChosen(saved);
        this.receipts = [saved, ...this.receipts];
        for (const f of this.files) if (f.preview) URL.revokeObjectURL(f.preview);
        this.files = [];
      } catch (e) {
        this.error = /busy/i.test(e.message || '')
          ? 'The reader is busy right now — try again in a moment.'
          : /no items|couldn't find any items/i.test(e.message || '')
            ? "Couldn't find any items in that. Try a clearer screenshot or the order PDF."
            : "Couldn't read that receipt just now. Please try again.";
      }
      this.reading = false;
    },

    // ── reviewing a receipt ──
    rows(receipt) { return reviewRows(receipt.items, this.prices); },
    defaultChosen(receipt) {
      return reviewRows(receipt.items, this.prices).filter((r) => r.kind !== 'same').map((r) => r.key);
    },
    isChosen(receipt, key) { return (this.chosen[receipt.id] || []).includes(key); },
    toggleChosen(receipt, key) {
      const list = this.chosen[receipt.id] || [];
      this.chosen[receipt.id] = list.includes(key) ? list.filter((k) => k !== key) : [...list, key];
    },
    toReview(receipt) { return this.rows(receipt).filter((r) => r.kind !== 'same'); },
    sameCount(receipt) { return this.rows(receipt).filter((r) => r.kind === 'same').length; },
    saveLabel(receipt) {
      const n = (this.chosen[receipt.id] || []).length;
      return n ? `Save ${n} ${n === 1 ? 'price' : 'prices'}` : 'Done';
    },

    async approve(receipt) {
      if (this.savingId) return;
      this.savingId = receipt.id;
      this.error = '';
      const { updates, inserts } = approvalWrites(this.rows(receipt), this.chosen[receipt.id] || [], receipt.purchased_on || today(), receipt.store);
      try {
        for (const u of updates) {
          const { error } = await supabase.from('prices').update({ price: u.price, store: u.store, seen_on: u.seen_on }).eq('id', u.id);
          if (error) throw error;
        }
        if (inserts.length) {
          const { error } = await supabase.from('prices').insert(inserts);
          if (error) throw error;
        }
        const { error } = await supabase.from('receipts').update({ status: 'done' }).eq('id', receipt.id);
        if (error) throw error;
        const n = updates.length + inserts.length;
        this.notice = `Saved ${n} ${n === 1 ? 'price' : 'prices'}.`;
        await this.load();
      } catch (e) {
        this.error = "Couldn't save those prices: " + (e.message || '');
      }
      this.savingId = null;
    },

    async discard(receipt) {
      const { error } = await supabase.from('receipts').update({ status: 'discarded' }).eq('id', receipt.id);
      if (error) { this.error = "Couldn't discard it: " + error.message; return; }
      this.receipts = this.receipts.filter((r) => r.id !== receipt.id);
    },

    // ── editing the list by hand ──
    startEdit(p) { this.editing = { id: p.id, name: p.name, size: p.size ?? '', price: p.price, store: p.store ?? 'Walmart' }; },
    async saveEdit() {
      const e = this.editing;
      const price = Number(e.price);
      if (!e.name.trim() || !(price >= 0)) { this.error = 'A price needs a name and an amount.'; return; }
      const { error } = await supabase.from('prices')
        .update({ name: e.name.trim(), size: e.size.trim() || null, price, store: this.storeFor(e.store) }).eq('id', e.id);
      if (error) { this.error = "Couldn't save: " + error.message; return; }
      this.editing = null;
      await this.load();
    },
    async remove(p) {
      const { error } = await supabase.from('prices').delete().eq('id', p.id);
      if (error) { this.error = "Couldn't remove it: " + error.message; return; }
      this.prices = this.prices.filter((x) => x.id !== p.id);
      Alpine.store('ui').done(`Removed ${p.name}`, async () => {
        const { id, ...row } = p;
        const back = await supabase.from('prices').insert(row);
        if (back.error) { this.error = "Couldn't put it back: " + back.error.message; return; }
        await this.load();
      });
    },
    async addPrice() {
      const a = this.adding;
      const price = Number(a.price);
      if (!a.name.trim() || a.price === '' || !(price >= 0)) { this.error = 'A price needs a name and an amount.'; return; }
      const { error } = await supabase.from('prices').insert({ name: a.name.trim(), size: a.size.trim() || null, price, store: this.storeFor(a.store), seen_on: today() });
      if (error) {
        this.error = /duplicate/i.test(error.message) ? 'That item and size is already on your list.' : "Couldn't add it: " + error.message;
        return;
      }
      this.adding = { name: '', size: '', price: '', store: a.store };
      this.error = '';
      await this.load();
    },
  };
};
