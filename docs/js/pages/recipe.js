/**
 * recipe.js — single recipe detail.
 * Scaling (½ steps) + US/Metric conversion (heuristic text parse), favorites,
 * tap-to-check ingredients/steps, tap-to-start timers, cook mode, keep-screen-on.
 */

import { supabase } from '../supabase.js';
import { fmtFrac, transform, convertTemps, segmentStep, fmtClock, nextUnitSystem, fmtMinutes, splitAmount, swipeDirection } from '../cooking.js';
import { nutritionLine, hasNutrition, calculateNutrition, waitForSaved, CALC_COLUMNS, macroSplit, nutritionLabel } from '../nutrition.js';
import { canEditRecipe } from '../access.js';
import { tagSheet } from '../tag-sheet.js';
import * as plates from '../plates-cook.js';
import { savedRecipe, saveRecipe, forgetRecipe, isOffline, calculating } from '../offline.js';
import { invokeFunction } from '../reading.js';
import { videoEmbed, playerFor } from '../importing.js';
import { MEASURES_URL, costLines, lineText, costSummary, priceSource } from '../costs.js';
import { fmtMoney, filterPrices } from '../prices.js';
import { headingOf } from '../ingredients.js';
import { rememberView } from '../recent.js';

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
    listRow: undefined,  // this recipe on the household's shopping list: { id, times }, null when it isn't, undefined until known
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
    _platesSaving: Promise.resolve(),

    addedBy: '',          // who added it, for signed-in editors only (see editor_name())
    costs: null,          // { own, prices, learned }: recipe_prices() and Plates' learned weights, for whoever may edit the recipe
    costRows: [],         // costLines() for each ingredient line, at a batch of one
    costPick: null,       // { key, query, current } while choosing the price for a food
    costOpen: false,      // the cost card's explanation
    nutritionOpen: false, // the nutrition card's macros
    wentIn: null,         // "What went in?" after cooking: { lines: [{ i, text, status, qty, unit, units }], sent }

    get id() { return new URLSearchParams(window.location.search).get('id'); },
    // The source video plays here, in its site's own player, which loads as
    // soon as the recipe has, so it is ready to play by the time you get to it.
    get video() { return videoEmbed(this.recipe?.source_url); },
    videoSrc: null,
    videoBusy: false,
    videoError: '',
    async playVideo() {
      this.videoBusy = true;
      this.videoError = '';
      try {
        this.videoSrc = await playerFor(this.video, (url) => invokeFunction('tiktok-video', { url }));
        if (!this.videoSrc) this.videoError = `${this.video.site} didn't say which video that link is. Use the Source link to watch it.`;
      } catch (_) {
        this.videoError = `Couldn't reach ${this.video.site} just now. Try again, or use the Source link.`;
      } finally {
        this.videoBusy = false;
      }
    },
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
    /** The Nutrition Facts label under the macro bar: serving size, calories, each known row. */
    get label() { return nutritionLabel(this.recipe); },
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
    /**
     * A recipe you may change that has no numbers (just added, or its
     * ingredients changed, which clears them) is worked out without pressing
     * Calculate. Once per version of the recipe, so one that can't be worked
     * out isn't tried again on every visit; Calculate is still there for that.
     */
    async _autoCalc() {
      const auth = window.Alpine?.store('auth');
      for (let i = 0; auth && !auth.ready && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
      if (!this.canCalc || this.recipe.nutrition_source === 'manual') return;
      const key = `recipes:autocalc:${this.recipe.id}`;
      if (localStorage.getItem(key) === String(this.recipe.updated_at)) return;
      localStorage.setItem(key, String(this.recipe.updated_at));
      await this.calcNutrition();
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
        fat_g: r.fat_g, fiber_g: r.fiber_g, sodium_mg: r.sodium_mg, serving_grams: r.serving_grams, label_nutrients: r.label_nutrients ?? null, nutrition_source: r.nutrition_source,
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
    // It is also the Settings choice, so the next recipe opens the same way.
    setSystem(s) {
      this.system = s;
      this.lineSystem = {};
      const settings = window.Alpine?.store('settings');
      if (settings?.setUnits && settings.units !== s) settings.setUnits(s);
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
      return { kind: l?.kind ?? 'skip', text: lineText(l, this.scale), estimate: !!l?.estimate,
        src: l?.similar ? { kind: 'estimate', text: `Estimate from ${l.similar}` } : l?.kind === 'priced' ? priceSource(l.price) : null };
    },
    get costSummary() { return costSummary(this.costRows, this.recipe?.servings_count, this.scale); },
    /** The cost card's two lines: "~$2.10 a batch · ~$0.12 a serving", and how many aren't priced. */
    get costHead() {
      const c = this.costSummary;
      if (!c) return null;
      return {
        title: `${c.total} a batch${c.perServing ? ` · ${c.perServing} a serving` : ''}`,
        note: c.unpriced ? `${c.unpriced} not priced yet · tap a price to change it` : 'Every ingredient priced',
      };
    },
    /** The nutrition card's line: "98 cal · 6 g protein a serving". */
    get nutritionHead() {
      const m = this.macros;
      return m ? `${m.calories} cal · ${m.protein.g} g protein a serving` : this.nutritionLine;
    },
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
    // What went in is filled in after cooking (see wentIn below) and saved to
    // Plates' cook record; a cook still open from the last two days is picked
    // up, so its ticks and changes show and the sheet starts from them.
    platesTag(i) { return this.platesRun ? plates.lineTag(plates.lineOf(this.platesRun, i)) : ''; },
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
    get onLastStep() { return this.cookStep >= this.convertedSteps.length - 1; },
    /** The last step's button: a Plates member says what went in; anyone else is just done. */
    finishCook() {
      this.exitCook();
      if (this.platesMember) this.openWentIn();
    },

    // ── what went in (for Plates) ──
    // After cooking, each ingredient is as written, a different amount, or
    // skipped; Send saves it as one cook to Plates (the same record ticking
    // along while cooking used to fill in), at this batch size.
    openWentIn() {
      const items = this.recipe?.ingredient_items;
      const run = this.platesRun;
      const lines = (this.recipe?.ingredients || []).map((_, i) => i)
        .filter((i) => this.heading(i) == null && plates.trackable(items, i))
        .map((i) => {
          const was = plates.lineOf(run, i);
          const planned = plates.plannedOf(items, i, this.scale);
          return {
            i, text: this.converted[i],
            status: was.status === 'changed' || was.status === 'skipped' ? was.status : 'as written',
            qty: was.status === 'changed' ? String(was.qty) : String(planned?.qty ?? ''),
            unit: was.status === 'changed' ? was.unit : (planned?.unit ?? 'g'),
            units: plates.unitsFor(planned?.unit),
          };
        });
      this.wentIn = { lines, extras: (run?.extras ?? []).map((x) => ({ ...x })), draft: { name: '', qty: '', unit: 'g' }, sent: false };
    },
    addWentExtra() {
      const w = this.wentIn;
      const next = plates.withExtra({ extras: w.extras }, w.draft, crypto.randomUUID());
      if (!next) return;
      w.extras = next.extras;
      w.draft = { name: '', qty: '', unit: w.draft.unit };
    },
    async sendWentIn() {
      const w = this.wentIn;
      let run = this.platesRun ?? plates.newRun(this.recipe.id, this.scale, crypto.randomUUID());
      run = { ...run, times: this.scale, extras: w.extras };
      for (const l of w.lines) {
        const fields = plates.lineChange(l.status, l.qty, l.unit);
        if (!fields) { Alpine.store('ui').showToast(`How much ${this.converted[l.i]} did you use?`); return; }
        run = plates.withLine(run, l.i, fields);
      }
      this.checkedIng = plates.checkedOf(run);
      await this._platesSave(run);
      this.wentIn = { ...w, sent: true };
    },
    get wentInNote() {
      const w = this.wentIn;
      if (!w) return '';
      const changed = w.lines.filter((l) => l.status !== 'as written').length;
      const what = changed ? `${changed} change${changed === 1 ? '' : 's'} from the recipe` : 'made as written';
      return `${this.recipe?.title}, ${this.scaleLabel} batch, ${what}. Weigh the pot in Plates to finish it.`;
    },
    cookNext() { if (this.cookStep < this.convertedSteps.length - 1) this.cookStep++; },
    cookPrev() { if (this.cookStep > 0) this.cookStep--; },
    cookTouchStart(e) { const t = e.changedTouches[0]; this._swipeFrom = { x: t.clientX, y: t.clientY }; },
    cookTouchEnd(e) {
      const from = this._swipeFrom;
      this._swipeFrom = null;
      if (!from || this.cookIngOpen) return;
      const t = e.changedTouches[0];
      const way = swipeDirection(t.clientX - from.x, t.clientY - from.y);
      if (way === 'next') this.cookNext();
      else if (way === 'prev') this.cookPrev();
    },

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

    // ── shopping list ──
    // The household shares one list; signed out, or not an editor, it's not asked for.
    async _loadList() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || !this.recipe?.id) return;
      const { data, error } = await supabase.from('shopping_list_recipes').select('id, times').eq('recipe_id', this.recipe.id);
      if (!error) this.listRow = data?.[0] ?? null;
    },
    get listLabel() {
      if (!this.listRow) return '🛒 Add to list';
      return `🛒 On your list · ${Number(this.listRow.times) === 1 ? '1 batch' : `${this.listRow.times} batches`}`;
    },
    // Adds it at the batch size shown; on the list already, takes it off.
    async toggleList() {
      const ui = Alpine.store('ui');
      if (this.listRow) {
        const { error } = await supabase.from('shopping_list_recipes').delete().eq('id', this.listRow.id);
        if (error) { ui.showToast("Couldn't take it off the list."); return; }
        this.listRow = null;
        ui.showToast('Taken off the shopping list.');
        return;
      }
      const { error } = await supabase.from('shopping_list_recipes')
        .upsert({ recipe_id: this.recipe.id, times: this.scale }, { onConflict: 'book,recipe_id' });
      if (error) { ui.showToast("Couldn't add it to the list."); return; }
      await this._loadList();
      ui.showToast('Added to the shopping list.');
    },

    async init() {
      const settings = window.Alpine?.store('settings');
      if (settings?.units) {
        this.system = settings.units;
        this.$watch?.(() => settings.units, (u) => { if (u !== this.system) this.setSystem(u); });
      }
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        this._syncWake();
        if (this.timers.length) this._tickTimers(); // catch up timers that ran while away
      });
      if (!this.id) { this.error = 'No recipe specified.'; this.loading = false; return; }
      // The copy saved on this phone shows at once; the network's replaces it.
      const saved = savedRecipe(this.id);
      if (saved) { this.recipe = saved; this.loading = false; rememberView(saved.id); }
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
      if (this.recipe && !saved) rememberView(this.recipe.id);
      this._loadAddedBy();
      this._loadCosts();
      this._loadList();
      if (this.video && navigator.onLine !== false) this.playVideo();
      // Calculate was pressed before the page last closed: wait for its numbers.
      if (this.recipe && !hasNutrition(this.recipe) && calculating.since(this.recipe.id) != null) {
        this.calculatingNutrition = true;
        waitForSaved(this.recipe.id, calcDeps).then((out) => this._calcDone(out));
      } else if (this.recipe && data) {
        this._autoCalc();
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

    // ── sharing ──
    // Share opens a sheet: copy the link, send it with the phone's own share
    // menu, or print a clean card of the recipe at the batch and units shown.
    shareOpen: false,
    copied: false,
    share() { this.copied = false; this.shareOpen = true; },
    get canSend() { return typeof navigator !== 'undefined' && !!navigator.share; },
    /** "Serves 18 · 2 hr 10 min" */
    get shareMeta() {
      return [this.recipe?.servings ? `Serves ${this.scaledServings}` : '', this.totalTime ? fmtMinutes(this.totalTime) : '']
        .filter(Boolean).join(' · ');
    },
    /** The ingredients in a line, without their amounts: "refried beans · chunky salsa · …" */
    get shareFoods() {
      // A heading has no food, so it drops out with the blanks.
      const names = (this.recipe?.ingredient_items || [])
        .map((item) => String(item?.name || '').trim())
        .filter(Boolean);
      return names.length > 8 ? `${names.slice(0, 8).join(' · ')} · and ${names.length - 8} more` : names.join(' · ');
    },
    async copyLink() {
      const url = window.location.href;
      try { await navigator.clipboard.writeText(url); this.copied = true; }
      catch (_) { Alpine.store('ui').showToast('Copy this link: ' + url); }
    },
    async sendLink() {
      const url = window.location.href, title = this.recipe?.title || 'Recipe';
      // No `text`: the share sheet's Copy action joins text and url into one
      // clipboard string, which pastes as a broken link.
      try { await navigator.share({ title, url }); } catch (_) { /* closed without sending */ }
    },
    printCard() {
      this.shareOpen = false;
      // After the sheet is gone, so it isn't printed.
      setTimeout(() => window.print(), 50);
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
