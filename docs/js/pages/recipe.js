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
import { lineCost, costSummary, hasCostLines, withPick } from '../costs.js';
import { fmtMoney, filterPrices } from '../prices.js';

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
    platesEdit: null,     // { i, qty, unit, units } while a line's amount is being changed
    platesExtra: null,    // { name, qty, unit } while adding an ingredient
    _platesSaving: Promise.resolve(),

    addedBy: '',
    costPick: null,       // { i, name, query, options } while choosing a price for line i          // who added it, for signed-in editors only (see editor_name())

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
    // Costs come from the owner's price list, which only their household can
    // read, so only those who can edit the recipe see them.
    get showCosts() { return this.canEdit && hasCostLines(this.recipe); },
    lineCost(i) { return lineCost(this.recipe?.ingredient_costs?.[i], this.scale); },
    get costSummary() { return costSummary(this.recipe, this.scale); },
    fmtMoney,

    async openCostPicker(i) {
      const name = this.recipe?.ingredient_items?.[i]?.name;
      if (!name || !this.canEdit) return;
      this.costPick = { i, name, query: '', options: [], loading: true };
      const { data } = await supabase.from('prices').select('id, name, size, price').order('name');
      if (this.costPick?.i === i) this.costPick = { ...this.costPick, options: data || [], loading: false };
    },
    costChoices() {
      return this.costPick ? filterPrices(this.costPick.options, this.costPick.query) : [];
    },
    /** choice: a price id, null for "no price", or 'auto' to match by name again. */
    async pickPrice(choice) {
      const pick = this.costPick;
      if (!pick) return;
      this.costPick = null;
      const picks = withPick(this.recipe.price_picks, pick.name, choice);
      const { data, error } = await supabase.from('recipes').update({ price_picks: picks })
        .eq('id', this.recipe.id).select('price_picks, ingredient_costs, cost_total').single();
      if (error) { Alpine.store('ui').showToast("Couldn't save that: " + error.message); return; }
      Object.assign(this.recipe, data);
      saveRecipe(this.recipe);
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
    toggleIng(i) {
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
    platesTag(i) { return this.platesRun ? plates.lineTag(plates.lineOf(this.platesRun, i)) : ''; },
    editPlatesLine(i) {
      const line = plates.lineOf(this.platesRun, i);
      const planned = plates.plannedOf(this.recipe.ingredient_items, i, this.scale);
      this.platesExtra = null;
      this.platesEdit = {
        i,
        qty: line.status === 'changed' ? line.qty : (planned?.qty ?? ''),
        unit: line.status === 'changed' ? line.unit : (planned?.unit ?? 'g'),
        units: plates.unitsFor(planned?.unit),
      };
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
      this.checkedIng = plates.checkedOf(run);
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
