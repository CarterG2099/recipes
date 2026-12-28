/**
 * browse.js — recipe list with search, multi-tag filter, sort, and a favorites
 * filter, plus Mine/Others when signed in (Mine includes the user's household; the tag
 * chips follow the view). Signed-out visitors see everything.
 * Loads the full collection once and filters/sorts in memory.
 */

import { supabase } from '../supabase.js';
import { savedRecipes, saveRecipes, isOffline, calculating } from '../offline.js';
import {
  filterRecipes, filterByOwner, parseSearch, collectTags, TOTAL_TIME_CHOICES, PREP_TIME_CHOICES, PROTEIN_CHOICES,
  CALORIE_CHOICES, PLANT_CHOICES, SORT_CHOICES, isPotential, fmtMinutes, searchHint, canMake, commonFoods,
} from '../cooking.js';
import { macroSplit, hasNutrition, calculateNutrition, waitForSaved, CALC_COLUMNS } from '../nutrition.js';
import { plantCount, PLANT_KINDS } from '../plants.js';
import { canEditRecipe } from '../access.js';
import { invokeFunction } from '../reading.js';
import { tagSheet } from '../tag-sheet.js';
import { recentRecipes } from '../recent.js';
import { MEASURES_URL, servingCost } from '../costs.js';

// Plates' measures.js once loaded, kept out of Alpine's reactive data.
let measures = null;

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

window.browsePage = function browsePage() {
  return {
    ...tagSheet(),
    all: [],
    search: '',
    activeTags: [],       // recipes must match ALL selected tags
    favoritesOnly: false,
    // Bulk add links here with ?review=1 to show what it just saved.
    reviewOnly: new URLSearchParams(window.location.search).has('review'),
    owner: 'mine',       // mine | others — only applied when signed in
    sort: 'oldest',       // oldest | newest | az | protein
    totalFilter: '',      // '' or a TOTAL_TIME_CHOICES value
    prepFilter: '',       // '' or a PREP_TIME_CHOICES value
    minProtein: 0,        // minimum % of calories from protein
    calorieFilter: '',    // '' or a CALORIE_CHOICES value
    minPlants: 0,         // minimum number of different plants
    filtersOpen: false,
    tagsOpen: false,      // the tag chips stay folded away until asked for
    totalTimeChoices: TOTAL_TIME_CHOICES,
    prepTimeChoices: PREP_TIME_CHOICES,
    proteinChoices: PROTEIN_CHOICES,
    calorieChoices: CALORIE_CHOICES,
    plantChoices: PLANT_CHOICES,
    sortChoices: SORT_CHOICES,
    haveOpen: false,      // "What can I make?"
    have: [],             // foods picked or typed there
    haveText: '',
    servingCosts: {},     // recipe id -> "~$1.20", for your household's own recipes
    loading: true,
    error: null,

    async init() {
      // The recipes saved on this phone show at once; the network's copy
      // replaces them when it arrives, and they're all there is offline.
      const saved = savedRecipes();
      if (saved) { this._show(saved); this.loading = false; }
      // Every column, so the saved copy can open any recipe page offline too.
      const { data, error } = await supabase
        .from('recipes')
        .select('*')
        .order('created_at', { ascending: true });
      if (error) {
        if (!saved) this.error = isOffline(error) ? "You're offline, and no recipes are saved on this phone yet." : "Couldn't load recipes. " + error.message;
      } else {
        saveRecipes(data || []);
        this._show(data || []);
      }
      this.loading = false;
      this._loadCosts();
      // A Calculate pressed before the page last closed: the server is still
      // saving it, so wait for the numbers.
      for (const r of this.all.filter((x) => x.calculating)) {
        waitForSaved(r.id, calcDeps).then((out) => this._calcDone(r.id, out));
      }
    },

    // Your price list costs only your household's recipes: someone else's are
    // priced from their own list, which you can't see.
    async _loadCosts() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return;
      const [m, res, reference] = await Promise.all([
        import(MEASURES_URL).catch((e) => { console.warn("Couldn't load Plates' measures.js, so no costs:", e); return null; }),
        supabase.from('prices').select('id, name, size, price, seen_on, ingredient_key'),
        invokeFunction('lookup-usda', { mode: 'reference' }).catch(() => null),
      ]);
      if (!m || res.error || !res.data?.length) return;
      measures = m;
      const mine = new Set([session.user.email, ...(Alpine.store('auth').household || [])].map((e) => String(e).toLowerCase()));
      const out = {};
      for (const r of this.all) {
        if (!mine.has(String(r.created_by).toLowerCase())) continue;
        const c = servingCost(r, res.data, measures, reference?.measures || []);
        if (c) out[r.id] = c;
      }
      this.servingCosts = out;
    },

    // Worked out once here rather than on every re-render of the list.
    _show(rows) {
      this.all = rows.map((r) => ({
        ...r, macros: macroSplit(r), plants: plantCount(r.ingredients), calcError: '',
        calculating: !hasNutrition(r) && calculating.since(r.id) != null,
      }));
    },

    setOwner(o) {
      if (this.owner === o) return;
      this.owner = o;
      this.activeTags = [];   // tags are per view; a selection from the other view would hide everything
    },

    // Signed in: Mine/Others over the user plus their household. Signed out: everything.
    get ownerFilter() {
      const a = Alpine.store('auth');
      const email = a.user?.email;
      return email
        ? { owner: this.owner, mine: [email, ...(a.household || [])] }
        : { owner: 'all', mine: [] };
    },

    get tags() {
      const { owner, mine } = this.ownerFilter;
      return collectTags(filterByOwner(this.all, owner, mine));
    },

    toggleTag(t) {
      const i = this.activeTags.indexOf(t);
      if (i >= 0) this.activeTags.splice(i, 1);
      else this.activeTags.push(t);
    },
    isTagActive(t) { return this.activeTags.includes(t); },

    get filtered() {
      return filterRecipes(this.all, {
        search: this.search, activeTags: this.activeTags,
        favoritesOnly: this.favoritesOnly, reviewOnly: this.reviewOnly && this.showReview, sort: this.sort,
        totalTime: this.totalFilter, prepTime: this.prepFilter, minProtein: this.minProtein,
        calories: this.calorieFilter, minPlants: this.minPlants, hidePotential: true,
        ...this.ownerFilter,
      });
    },

    /**
     * The 3 recipes opened most recently on this device, shown above the list
     * while it isn't being searched or filtered, so the one being cooked is a
     * tap away.
     */
    get recent() {
      if (this.narrowed || this.haveOpen) return [];
      return recentRecipes(this.all, 3);
    },

    /** How many "potential" recipes the list is hiding right now (0 once that tag is picked). */
    get potentialHidden() {
      if (this.activeTags.some((t) => t.toLowerCase() === 'potential')) return 0;
      if (parseSearch(this.search).include.length) return 0;   // a search shows them
      const { owner, mine } = this.ownerFilter;
      return filterByOwner(this.all, owner, mine).filter(isPotential).length;
    },
    showPotential() {
      const tag = this.tags.find((t) => t.toLowerCase() === 'potential');
      if (tag && !this.isTagActive(tag)) this.toggleTag(tag);
    },

    // "Needs review" is for editors, and only once there's something to review
    // in this view (or the filter is already on, so it can be turned off).
    get reviewCount() {
      const { owner, mine } = this.ownerFilter;
      return filterByOwner(this.all, owner, mine).filter((r) => r.needs_review).length;
    },
    get showReview() {
      return Boolean(Alpine.store('auth').isEditor) && (this.reviewCount > 0 || this.reviewOnly);
    },

    /** How many of the panel's filters are on, for the Filters button; a sort other than the usual counts too. */
    get activeFilterCount() {
      return [this.totalFilter, this.prepFilter, this.minProtein, this.calorieFilter, this.minPlants, this.sort !== 'oldest']
        .filter(Boolean).length;
    },
    /** Only one panel open at a time under the chips. */
    openPanel(name) {
      const was = { filters: this.filtersOpen, tags: this.tagsOpen, have: this.haveOpen }[name];
      this.filtersOpen = false; this.tagsOpen = false; this.haveOpen = false;
      if (name === 'filters') this.filtersOpen = !was;
      if (name === 'tags') this.tagsOpen = !was;
      if (name === 'have') this.haveOpen = !was;
    },

    // ── search feedback ──
    hint(r) { return searchHint(r, this.search); },
    /** Searching, tagging or filtering: the count shows, and an empty list says why. */
    get narrowed() {
      return Boolean(this.search.trim() || this.activeTags.length || this.favoritesOnly || this.reviewOnly
        || [this.totalFilter, this.prepFilter, this.minProtein, this.calorieFilter, this.minPlants].some(Boolean));
    },
    get resultCount() {
      const n = this.filtered.length;
      return `${n === 1 ? '1 recipe' : `${n} recipes`}${this.search.trim() ? ' · best matches first' : ''}`;
    },
    get emptyTitle() {
      return this.search.trim() ? `Nothing matches “${this.search.trim()}”` : 'No recipes fit';
    },
    get emptyNote() {
      const others = this.activeTags.length || this.favoritesOnly || this.reviewOnly
        || [this.totalFilter, this.prepFilter, this.minProtein, this.calorieFilter, this.minPlants].some(Boolean);
      if (this.search.trim()) return `Searched titles, ingredients and steps${others ? ', with your tags and filters on.' : '.'}`;
      return 'No recipe fits every tag and filter you picked.';
    },
    clearAll() {
      this.search = '';
      this.activeTags = [];
      this.favoritesOnly = false;
      this.reviewOnly = false;
      this.totalFilter = ''; this.prepFilter = ''; this.minProtein = 0; this.calorieFilter = ''; this.minPlants = 0;
    },
    get canLookInOthers() { return Boolean(Alpine.store('auth').user?.email) && this.owner === 'mine'; },

    // ── what can I make ──
    get haveChoices() {
      const { owner, mine } = this.ownerFilter;
      const offered = commonFoods(filterByOwner(this.all, owner, mine));
      return [...new Set([...offered, ...this.have])];
    },
    toggleHave(food) {
      const i = this.have.indexOf(food);
      if (i >= 0) this.have.splice(i, 1);
      else this.have.push(food);
    },
    addHave() {
      const f = this.haveText.trim().toLowerCase();
      if (f && !this.have.includes(f)) this.have.push(f);
      this.haveText = '';
    },
    get haveResults() {
      const { owner, mine } = this.ownerFilter;
      return canMake(filterByOwner(this.all, owner, mine).filter((r) => !isPotential(r)), this.have).slice(0, 6);
    },
    clearFilters() {
      this.sort = 'oldest';
      this.totalFilter = '';
      this.prepFilter = '';
      this.minProtein = 0;
      this.calorieFilter = '';
      this.minPlants = 0;
    },

    /** May the signed-in person change this recipe? (RLS has the final say.) */
    canEdit(r) {
      const a = Alpine.store('auth');
      if (!a.isEditor) return false;
      return canEditRecipe(r.created_by, { email: a.user?.email, isAdmin: a.isAdmin, household: a.household || [] });
    },

    /**
     * Estimate a recipe's macros with the AI estimator, which saves them onto
     * the recipe (as the estimator's numbers, which the edit form labels) even
     * if this page is closed before it's done. Shown only on recipes with
     * ingredients and no macros yet.
     */
    async calcMacros(r) {
      if (r.calculating) return;
      r.calculating = true;
      r.calcError = '';
      this._calcDone(r.id, await calculateNutrition(r, calcDeps));
    },
    // By id: the list may have been reloaded while it ran.
    _calcDone(id, out) {
      const r = this.all.find((x) => x.id === id);
      if (!r) return;
      if (out.update) {
        Object.assign(r, out.update);
        r.macros = macroSplit(r);
      } else {
        r.calcError = out.message;
      }
      r.calculating = false;
    },

    /** The plant-kind chips worth showing: [{ key, emoji, label }] for kinds present. */
    plantChips(r) {
      return PLANT_KINDS
        .filter((k) => r.plants.counts[k.key])
        .map((k) => {
          const n = r.plants.counts[k.key];
          return { key: k.key, emoji: k.emoji, label: `${n} ${n === 1 ? k.one : k.many}` };
        });
    },
    plantNames(r) {
      return r.plants.plants.map((p) => p.plant).join(', ');
    },

    totalTime(r) {
      const total = (r.prep_time_minutes || 0) + (r.cook_time_minutes || 0);
      return total ? fmtMinutes(total) : '';
    },
    metaLine(r) {
      const parts = [];
      const t = this.totalTime(r);
      if (t) parts.push(t);
      if (r.servings) parts.push(`serves ${r.servings}`);
      return parts.join(' · ');
    },
  };
};
