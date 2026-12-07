/**
 * recipe.js — single recipe detail.
 * Scaling (½ steps) + US/Metric conversion (heuristic text parse), favorites,
 * tap-to-check ingredients/steps, tap-to-start timers, cook mode, keep-screen-on.
 */

import { supabase } from '../supabase.js';
import { fmtFrac, transform, convertTemps, segmentStep, fmtClock, nextUnitSystem, fmtMinutes, splitAmount } from '../cooking.js';
import { nutritionLine, hasNutrition, calculateNutrition, waitForSaved, CALC_COLUMNS, macroSplit } from '../nutrition.js';
import { canEditRecipe } from '../access.js';
import { tagSheet } from '../tag-sheet.js';
import * as plates from '../plates-cook.js';
import { savedRecipe, saveRecipe, forgetRecipe, isOffline, calculating } from '../offline.js';
import { invokeFunction } from '../reading.js';
import { MEASURES_URL, costLines, lineText, costSummary } from '../costs.js';
import { fmtMoney, filterPrices } from '../prices.js';
import { headingOf } from '../ingredients.js';

/** What calculateNutrition needs to reach the server and wait for it. */
const calcDeps = {
  invoke: invokeFunction,
  async fetchRow(id) {
    const { data, error } = await supabase.from('recipes').select(CALC_COLUMNS.join(',')).eq('id', id).maybeSingle();
    if (error) throw error;
    return data;
  },
  marks: calculating,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

// Plates' measures.js once loaded, kept out of Alpine's reactive data.
let measures = null;

function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx(), o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination); o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.2, ctx.currentTime); o.start();
    o.stop(ctx.currentTime + 0.7);
  } catch (_) { /* audio not allowed */ }
}


window.recipePage = function recipePage() {
  return {
    ...tagSheet(),
    recipe: null,
    loading: true,
    error: null,
    scale: 1,
    system: 'us',         // us | oz (store-label ounces) | metric
    lineSystem: {},       // ingredient index -> its own system, set with that line's ⇄
    keepAwake: false,
    _wakeLock: null,
    checkedIng: {},
    checkedStep: {},
    timers: [],
    _timerInt: null,
    _tid: 1,
    cookMode: false,
    cookStep: 0,
    cookIngOpen: false,
    confirmDelete: false,
    calculatingNutrition: false,
    calcError: '',
    // Cooking for Plates: only for Plates members (see plates-cook.js).
    platesMember: false,
    platesRun: null,      // the cook being filled in, or null when not cooking for Plates
    platesEdit: null,     // { i, qty, unit, units, key, product, query, foods, weightFor } while a line is being changed
    platesExtra: null,    // { name, qty, unit } while adding an ingredient
    platesProducts: [],   // the household's remembered products (plates.ingredient_products)
    _platesSaving: Promise.resolve(),

    addedBy: '',          // who added it, for signed-in editors only (see editor_name())
    costs: null,          // { own, prices, learned }: recipe_prices() and Plates' learned weights, for whoever may edit the recipe
    costRows: [],         // costLines() for each ingredient line, at a batch of one
    costPick: null,       // { key, query, current } while choosing the price for a food

    get id() { return new URLSearchParams(window.location.search).get('id'); },
    get totalTime() { return this.recipe ? (this.recipe.prep_time_minutes || 0) + (this.recipe.cook_time_minutes || 0) : 0; },
    get scaleLabel() { return fmtFrac(this.scale) + '×'; },

    get canEdit() {
      const a = window.Alpine?.store('auth');
      if (!a || !this.recipe) return false;
      return canEditRecipe(this.recipe.created_by, { email: a.user?.email, isAdmin: a.isAdmin, household: a.household });
    },

    // ── nutrition ──
    get hasNutrition() { return hasNutrition(this.recipe); },
    get nutritionLine() { return nutritionLine(this.recipe); },
    /** Calories and each macro's grams and share, as on the browse list; null without all three macros. */
    get macros() { return macroSplit(this.recipe); },
    fmtMinutes,
    get nutritionNote() {
      const r = this.recipe;
      if (!r || !hasNutrition(r)) return '';
      const per = r.servings_count ? `per serving, ${r.servings_count} servings` : 'per serving';
      const how = { gemini: 'estimated by AI', manual: 'entered by hand', ingredients: 'added up from the ingredients', lookup: 'looked up from the ingredients, some estimated by AI' }[r.nutrition_source] ?? '';
      return how ? `${per} · ${how}` : per;
    },
    /** Calculate is offered to whoever may change the recipe, until it has numbers. */
    get canCalc() {
      return this.canEdit && !this.hasNutrition && (this.recipe?.ingredients || []).some((s) => String(s).trim());
    },
    /**
     * Estimate the nutrition with the AI estimator. The server saves it onto the
     * recipe, so leaving the page or the app before it's done loses nothing.
     */
    async calcNutrition() {
      if (this.calculatingNutrition) return;
      this.calculatingNutrition = true;
      this.calcError = '';
      this._calcDone(await calculateNutrition(this.recipe, calcDeps));
    },
    _calcDone(out) {
      if (out.update) {
        Object.assign(this.recipe, out.update);
        saveRecipe(this.recipe);
      } else {
        this.calcError = out.message;
      }
      this.calculatingNutrition = false;
    },

    /**
     * Copy someone else's recipe into your own list.
     *
     * Needs no policy: reading any row is public, and the insert is stamped
     * with your own email, which is exactly what recipes_editor_insert requires.
     * It is also the escape hatch for the one thing the owner-only update policy
     * forbids — fixing the nutrition on a recipe you did not write.
     */
    get canFork() {
      const a = window.Alpine?.store('auth');
      return !!(a?.isEditor && this.recipe && !this.canEdit);
    },
    async forkRecipe() {
      const a = window.Alpine?.store('auth');
      const me = a?.user?.email;
      if (!me || !this.recipe) return;
      const r = this.recipe;
      const clone = {
        title: r.title, description: r.description, ingredients: r.ingredients, ingredient_items: r.ingredient_items ?? null,
        instructions: r.instructions,
        prep_time_minutes: r.prep_time_minutes, cook_time_minutes: r.cook_time_minutes, servings: r.servings,
        tags: r.tags, source_url: r.source_url, image_urls: r.image_urls, notes: r.notes,
        servings_count: r.servings_count, calories: r.calories, protein_g: r.protein_g, carbs_g: r.carbs_g,
        fat_g: r.fat_g, fiber_g: r.fiber_g, sodium_mg: r.sodium_mg, nutrition_source: r.nutrition_source,
        is_favorite: false,
        created_by: me,
      };
      const { data, error } = await supabase.from('recipes').insert(clone).select('id').single();
      if (error) { Alpine.store('ui').showToast('Could not copy: ' + error.message); return; }
      // Land on the copy's edit page: it is yours now, and this is where you
      // change whatever you copied it to change.
      window.location.href = `/edit.html?id=${data.id}`;
    },

    get converted() {
      return (this.recipe?.ingredients || []).map((l, i) => transform(l, this.scale, this.lineSystem[i] ?? this.system));
    },

    /** The whole-recipe switch; it also clears any line switched on its own. */
    setSystem(s) {
      this.system = s;
      this.lineSystem = {};
    },
    canSwitchLine(i) {
      const line = this.recipe?.ingredients?.[i];
      return line != null && nextUnitSystem(line, this.scale, 'us') !== 'us';
    },
    // ── cost ──
    // Costs come from the owner's price list, which only those who may edit
    // the recipe are given (recipe_prices()), and are worked out here.
    get showCosts() { return this.costRows.some((l) => l.kind !== 'skip'); },
    lineCost(i) {
      const l = this.costRows[i];
      return { kind: l?.kind ?? 'skip', text: lineText(l, this.scale), estimate: !!l?.estimate };
    },
    get costSummary() { return costSummary(this.costRows, this.recipe?.servings_count, this.scale); },
    fmtMoney,

    // Signed out there are no prices to ask for. If Plates' measures don't
    // load, the page goes without costs; without the weights Plates has
    // learned (lookup-usda's reference), it costs with the typical ones.
    async _loadCosts() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || !this.recipe?.id) return;
      const [m, res, reference] = await Promise.all([
        import(MEASURES_URL).catch((e) => { console.warn("Couldn't load Plates' measures.js, so no costs:", e); return null; }),
        supabase.rpc('recipe_prices', { rid: this.recipe.id }),
        invokeFunction('lookup-usda', { mode: 'reference' }).catch(() => null),
      ]);
      if (!m || !res.data) return;
      measures = m;
      this.costs = { ...res.data, learned: reference?.measures || [] };
      this._costUp();
    },
    _costUp() {
      this.costRows = costLines(this.recipe, this.costs.prices, measures, this.costs.learned);
    },

    /** Only for a recipe costed from your own price list: you can't change someone else's. */
    openCostPicker(i) {
      const line = this.costRows[i];
      if (!this.costs?.own || !line?.key) return;
      this.costPick = { key: line.key, query: '', current: line.price?.id ?? null };
    },
    costChoices() {
      return this.costPick ? filterPrices(this.costs.prices, this.costPick.query) : [];
    },
    /**
     * choice: a price, which becomes the price of this food (and no other price
     * stays linked to it), or 'auto' to go back to matching by name.
     */
    pickPrice(choice) {
      const pick = this.costPick;
      if (!pick) return null;
      this.costPick = null;
      // One pick at a time, in the order they were made: two at once would each
      // unlink before the other linked, and leave both linked.
      this._picking = (this._picking ?? Promise.resolve()).then(() => this._savePick(pick.key, choice));
      return this._picking;
    },
    async _savePick(key, choice) {
      let unlink = supabase.from('prices').update({ ingredient_key: null }).eq('ingredient_key', key);
      if (choice !== 'auto') unlink = unlink.neq('id', choice.id);
      let { error } = await unlink;
      if (!error && choice !== 'auto') {
        ({ error } = await supabase.from('prices').update({ ingredient_key: key }).eq('id', choice.id));
      }
      if (error) { Alpine.store('ui').showToast("Couldn't save that: " + error.message); return; }
      this.costs.prices = this.costs.prices.map((p) => {
        if (choice !== 'auto' && p.id === choice.id) return { ...p, ingredient_key: key };
        return p.ingredient_key === key ? { ...p, ingredient_key: null } : p;
      });
      this._costUp();
    },

    /**
     * How ingredient line i is drawn: its amount (tapped to switch units) and
     * the rest, or the whole line as plain text when there is nothing to switch
     * or no leading amount to tap.
     */
    lineParts(i) {
      const text = this.converted[i];
      const split = this.canSwitchLine(i) ? splitAmount(text) : null;
      return split ? { amount: split[0], rest: split[1] } : { amount: '', rest: text };
    },
    cycleLine(i) {
      const current = this.lineSystem[i] ?? this.system;
      this.lineSystem = { ...this.lineSystem, [i]: nextUnitSystem(this.recipe.ingredients[i], this.scale, current) };
    },
    get convertedSteps() { return (this.recipe?.instructions || []).map((s) => convertTemps(s, this.system)); },
    get stepSegments() { return this.convertedSteps.map(segmentStep); },
    get scaledServings() {
      const s = this.recipe?.servings;
      return s && this.scale !== 1 ? transform(String(s), this.scale, 'us') : s;
    },

    incScale() { this.scale = Math.round((this.scale + 0.5) * 2) / 2; this._platesTimes(); },
    decScale() { if (this.scale > 0.5) this.scale = Math.round((this.scale - 0.5) * 2) / 2; this._platesTimes(); },

    // ── favorites ──
    async toggleFavorite() {
      const v = !this.recipe.is_favorite;
      const { error } = await supabase.rpc('set_favorite', { rid: this.recipe.id, val: v });
      if (error) { Alpine.store('ui').showToast('Could not update favorite.'); return; }
      this.recipe.is_favorite = v;
    },

    // ── bulk-added recipes waiting to be checked ──
    async markReviewed() {
      const { error } = await supabase.from('recipes').update({ needs_review: false }).eq('id', this.recipe.id);
      if (error) { Alpine.store('ui').showToast('Could not mark as reviewed: ' + error.message); return; }
      this.recipe.needs_review = false;
      Alpine.store('ui').showToast('Marked as reviewed.');
    },

    // ── check off ──
    /** Line i's section heading ("Creamy Pesto Sauce"), or null for an ingredient. */
    heading(i) { return headingOf(this.recipe?.ingredients?.[i]); },
    toggleIng(i) {
      if (this.heading(i) != null) return;
      this.checkedIng[i] = !this.checkedIng[i];
      if (this.platesRun && plates.trackable(this.recipe?.ingredient_items, i)) {
        this._platesSave(plates.withLine(this.platesRun, i, { done: !!this.checkedIng[i] }));
      }
    },
    toggleStep(i) { this.checkedStep[i] = !this.checkedStep[i]; },

    // ── cooking for Plates ──
    // Ticks, amounts used, skipped lines and added ingredients save to Plates'
    // cook record as they happen, and the Batch × is how many times it was made.
    async startPlates() {
      // Lines already ticked before starting count as gone in.
      const run = plates.newRun(this.recipe.id, this.scale, crypto.randomUUID());
      run.lines = Object.keys(this.checkedIng).map(Number)
        .filter((i) => this.checkedIng[i] && plates.trackable(this.recipe.ingredient_items, i))
        .sort((a, b) => a - b)
        .map((i) => ({ i, done: true, status: 'as written' }));
      await this._platesSave(run);
    },
    stopPlates() { this.platesRun = null; this.platesEdit = null; this.platesExtra = null; },
    platesTrackable(i) { return !!this.platesRun && plates.trackable(this.recipe?.ingredient_items, i); },
    platesTag(i) {
      if (!this.platesRun) return '';
      return plates.lineTag(plates.lineOf(this.platesRun, i), plates.productOf(this.platesRun, i, this._platesKey(i), this.platesProducts));
    },
    /** The ingredient a line's product is kept under, as Plates keys it; null without Plates' measures. */
    _platesKey(i) {
      const item = this.recipe?.ingredient_items?.[i];
      if (!measures || !item?.name) return null;
      return measures.ingredientKey(measures.nutritionKey(String(item.name).trim(), item.unit));
    },
    editPlatesLine(i) {
      const line = plates.lineOf(this.platesRun, i);
      const planned = plates.plannedOf(this.recipe.ingredient_items, i, this.scale);
      const key = this._platesKey(i);
      this.platesExtra = null;
      this.platesEdit = {
        i,
        qty: line.status === 'changed' ? line.qty : (planned?.qty ?? ''),
        unit: line.status === 'changed' ? line.unit : (planned?.unit ?? 'g'),
        units: plates.unitsFor(planned?.unit),
        key,
        product: plates.productOf(this.platesRun, i, key, this.platesProducts),
        query: '',
        foods: [],
        weightFor: null,
      };
    },

    // Which product went in: one of the household's foods in place of the
    // generic match, for this cook and remembered for the next (as in Plates).
    async searchPlatesFoods() {
      const e = this.platesEdit;
      if (!e) return;
      const query = e.query;
      try {
        const foods = await plates.searchFoods(supabase, query);
        if (this.platesEdit === e && e.query === query) e.foods = foods;
      } catch (err) {
        Alpine.store('ui').showToast("Couldn't search your foods: " + (err?.message || err));
      }
    },
    foodLabel(food) { return plates.productName(food); },
    async pickPlatesFood(food) {
      const e = this.platesEdit;
      if (!plates.per100OfFood(food)) { e.weightFor = { food, size: '', unit: 'g' }; return; }
      await this._usePlatesFood(e.i, e.key, food);
    },
    /** A food that never said how much a serving is: asked once, and kept on the food. */
    async savePlatesServing() {
      const e = this.platesEdit;
      const wf = e?.weightFor;
      if (!wf || !(Number(wf.size) > 0)) return;
      try {
        const food = await plates.saveServing(supabase, wf.food, wf.size, wf.unit);
        await this._usePlatesFood(e.i, e.key, food);
      } catch (err) {
        Alpine.store('ui').showToast("Couldn't save that: " + (err?.message || err));
      }
    },
    async _usePlatesFood(i, key, food) {
      let row;
      try {
        row = await plates.rememberProduct(supabase, key, food, this.platesProducts, crypto.randomUUID());
      } catch (err) {
        Alpine.store('ui').showToast("Couldn't save that: " + (err?.message || err));
        return;
      }
      this.platesProducts = [...this.platesProducts.filter((r) => r.id !== row.id), row];
      this.platesEdit = null;
      this.checkedIng[i] = true;
      await this._platesSave(plates.withLine(this.platesRun, i, { product: plates.productSnapshot(row), done: true }));
    },
    async usePlatesGeneric() {
      const e = this.platesEdit;
      try {
        const gone = await plates.forgetProduct(supabase, e.key, this.platesProducts);
        if (gone) this.platesProducts = this.platesProducts.filter((r) => r.id !== gone);
      } catch (err) {
        Alpine.store('ui').showToast("Couldn't save that: " + (err?.message || err));
        return;
      }
      this.platesEdit = null;
      await this._platesSave(plates.withLine(this.platesRun, e.i, { product: null }));
    },
    async savePlatesLine(status) {
      const e = this.platesEdit;
      const fields = plates.lineChange(status, e.qty, e.unit);
      if (!fields) return;
      this.platesEdit = null;
      this.checkedIng[e.i] = true;
      await this._platesSave(plates.withLine(this.platesRun, e.i, fields));
    },
    newPlatesExtra() { this.platesEdit = null; this.platesExtra = { name: '', qty: '', unit: 'g' }; },
    async savePlatesExtra() {
      const next = plates.withExtra(this.platesRun, this.platesExtra, crypto.randomUUID());
      if (!next) return;
      this.platesExtra = null;
      await this._platesSave(next);
    },
    async removePlatesExtra(id) { await this._platesSave(plates.withoutExtra(this.platesRun, id)); },
    platesUnits: plates.UNITS,
    _platesTimes() {
      if (this.platesRun) this._platesSave({ ...this.platesRun, times: this.scale });
    },
    // Saves go one after another, so a quick run of ticks lands in order. Each
    // is kept on the phone first; one that can't reach Plates waits there.
    _platesSave(next) {
      this.platesRun = next;
      plates.keep(plates.phone, next, true);
      this._platesSaving = this._platesSaving.then(() => this._platesSend(next));
      return this._platesSaving;
    },
    _platesWaiting: false,
    async _platesSend(run) {
      try {
        await plates.saveRun(supabase, run);
        plates.keep(plates.phone, run, false);
        this._platesWaiting = false;
      } catch (e) {
        if (this._platesWaiting) return;
        this._platesWaiting = true;
        Alpine.store('ui').showToast(isOffline(e)
          ? "No signal — your cook is saved on this phone and goes to Plates when you're back online."
          : 'Could not save to Plates: ' + (e?.message || e) + ". It's kept on this phone and will try again.");
      }
    },
    /** Send what's waiting from earlier, oldest first. */
    _platesFlush() {
      for (const run of plates.pendingRuns(plates.phone)) {
        this._platesSaving = this._platesSaving.then(() => this._platesSend(run));
      }
      return this._platesSaving;
    },
    async _platesInit() {
      if (!(await plates.isMember(supabase))) return;
      this.platesMember = true;
      // For "Which one did you use?": without them, lines just keep the generic match.
      const [m, products] = await Promise.all([
        import(MEASURES_URL).catch(() => null),
        plates.loadProducts(supabase).catch(() => []),
      ]);
      measures ??= m;
      this.platesProducts = products;
      window.addEventListener('online', () => this._platesFlush());
      await this._platesFlush();
      let run;
      try {
        run = await plates.openRun(supabase, this.recipe.id);
        if (!run) plates.forgetSent(plates.phone, this.recipe.id);
        // A cook still waiting here is newer than Plates' copy.
        const waiting = plates.pendingRuns(plates.phone).find((r) => Number(r.recipe_id) === Number(this.recipe.id));
        if (waiting) run = waiting;
      } catch (_) {
        run = plates.keptRun(plates.phone, this.recipe.id);
      }
      if (!run) return;
      this.platesRun = run;
      this.scale = Number(run.times) || 1;
      // Ticks are kept by line number, so an edit since can put one on a heading,
      // where it couldn't be cleared.
      this.checkedIng = Object.fromEntries(Object.entries(plates.checkedOf(run)).filter(([i]) => this.heading(Number(i)) == null));
    },

    // ── timers ──
    // Track an absolute end time so the countdown stays accurate across phone
    // sleep / app-switch (where setInterval pauses): we recompute from the clock
    // and fire anything that elapsed while away the moment we're visible again.
    startTimer(seconds, label) {
      this.timers.push({ id: this._tid++, label, remaining: seconds, endsAt: Date.now() + seconds * 1000 });
      if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
      }
      if (!this._timerInt) this._timerInt = setInterval(() => this._tickTimers(), 1000);
    },
    _tickTimers() {
      const now = Date.now();
      for (const t of this.timers) t.remaining = Math.max(0, Math.round((t.endsAt - now) / 1000));
      this.timers.filter((t) => t.remaining <= 0).forEach((t) => this._fire(t));
      this.timers = this.timers.filter((t) => t.remaining > 0);
      if (!this.timers.length && this._timerInt) { clearInterval(this._timerInt); this._timerInt = null; }
    },
    _fire(t) {
      beep();
      if (navigator.vibrate) navigator.vibrate([300, 150, 300]);
      Alpine.store('ui').showToast(`⏰ Timer done: ${t.label}`, 10000);
      try {
        if ('Notification' in window && Notification.permission === 'granted') {
          new Notification("Mom's Kitchen — timer done", { body: t.label, tag: 'mk-timer' });
        }
      } catch (_) { /* notifications unavailable */ }
    },
    bumpTimer(id, secs = 60) {
      const t = this.timers.find((x) => x.id === id);
      if (!t) return;
      t.endsAt += secs * 1000;
      t.remaining += secs;
    },
    stopTimer(id) {
      this.timers = this.timers.filter((t) => t.id !== id);
      if (!this.timers.length && this._timerInt) { clearInterval(this._timerInt); this._timerInt = null; }
    },
    clock: fmtClock,

    // ── cook mode ──
    enterCook() { this.cookStep = 0; this.cookIngOpen = false; this.cookMode = true; if (this.wakeSupported && !this.keepAwake) { this.keepAwake = true; this._syncWake(); } },
    exitCook() { this.cookMode = false; if (this.keepAwake) { this.keepAwake = false; this._syncWake(); } },
    cookNext() { if (this.cookStep < this.convertedSteps.length - 1) this.cookStep++; },
    cookPrev() { if (this.cookStep > 0) this.cookStep--; },

    // ── keep screen on ──
    get wakeSupported() { return 'wakeLock' in navigator; },
    async _syncWake() {
      try {
        if (this.keepAwake && !this._wakeLock && document.visibilityState === 'visible') {
          this._wakeLock = await navigator.wakeLock.request('screen');
          this._wakeLock.addEventListener('release', () => { this._wakeLock = null; });
        } else if (!this.keepAwake && this._wakeLock) { await this._wakeLock.release(); this._wakeLock = null; }
      } catch (_) { this.keepAwake = false; }
    },

    async init() {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        this._syncWake();
        if (this.timers.length) this._tickTimers(); // catch up timers that ran while away
      });
      if (!this.id) { this.error = 'No recipe specified.'; this.loading = false; return; }
      // The copy saved on this phone shows at once; the network's replaces it.
      const saved = savedRecipe(this.id);
      if (saved) { this.recipe = saved; this.loading = false; }
      const { data, error } = await supabase.from('recipes').select('*').eq('id', this.id).maybeSingle();
      if (error) {
        if (!saved) this.error = isOffline(error) ? "You're offline, and this recipe isn't saved on this phone yet." : "Couldn't load this recipe.";
      } else if (!data) {
        forgetRecipe(this.id);
        this.recipe = null;
        this.error = 'Recipe not found.';
      } else {
        saveRecipe(data);
        this.recipe = data;
      }
      this.loading = false;
      this._loadAddedBy();
      this._loadCosts();
      // Calculate was pressed before the page last closed: wait for its numbers.
      if (this.recipe && !hasNutrition(this.recipe) && calculating.since(this.recipe.id) != null) {
        this.calculatingNutrition = true;
        waitForSaved(this.recipe.id, calcDeps).then((out) => this._calcDone(out));
      }
      if (this.recipe) await this._platesInit();
    },

    // Signed out, the call is refused; for anyone else not on the list it
    // returns null. Either way nothing shows.
    async _loadAddedBy() {
      const who = this.recipe?.created_by;
      if (!who) return;
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const { data } = await supabase.rpc('editor_name', { who });
      this.addedBy = data || '';
    },

    async share() {
      const url = window.location.href, title = this.recipe?.title || 'Recipe';
      // No `text`: the share sheet's Copy action joins text and url into one
      // clipboard string, which pastes as a broken link.
      if (navigator.share) { try { await navigator.share({ title, url }); } catch (_) {} return; }
      try { await navigator.clipboard.writeText(url); Alpine.store('ui').showToast('Link copied!'); }
      catch (_) { Alpine.store('ui').showToast('Copy this link: ' + url); }
    },

    del() { this.confirmDelete = true; },
    async doDelete() {
      const { error } = await supabase.from('recipes').delete().eq('id', this.recipe.id);
      if (error) {
        this.confirmDelete = false;
        Alpine.store('ui').showToast('Delete failed: ' + error.message);
      } else {
        forgetRecipe(this.recipe.id);
        window.location.href = '/';
      }
    },
  };
};
