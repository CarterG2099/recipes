/**
 * browse.js — recipe list with search, multi-tag filter, sort, and a favorites
 * filter, plus Mine/Others when signed in (Mine includes the user's household; the tag
 * chips follow the view). Signed-out visitors see everything.
 * Loads the full collection once and filters/sorts in memory.
 */

import { supabase } from '../supabase.js';
import {
  filterRecipes, filterByOwner, collectTags, TOTAL_TIME_CHOICES, PREP_TIME_CHOICES, PROTEIN_CHOICES,
  CALORIE_CHOICES, PLANT_CHOICES,
} from '../cooking.js';
import { macroSplit, servingsCountFrom, estimateUpdate } from '../nutrition.js';
import { plantCount, PLANT_KINDS } from '../plants.js';
import { canEditRecipe } from '../access.js';
import { invokeFunction } from '../reading.js';
import { tagSheet } from '../tag-sheet.js';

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
    totalTimeChoices: TOTAL_TIME_CHOICES,
    prepTimeChoices: PREP_TIME_CHOICES,
    proteinChoices: PROTEIN_CHOICES,
    calorieChoices: CALORIE_CHOICES,
    plantChoices: PLANT_CHOICES,
    loading: true,
    error: null,

    async init() {
      const { data, error } = await supabase
        .from('recipes')
        .select('id, title, description, ingredients, prep_time_minutes, cook_time_minutes, servings, servings_count, tags, is_favorite, needs_review, created_by, created_at, calories, protein_g, carbs_g, fat_g')
        .order('created_at', { ascending: true });
      if (error) {
        this.error = "Couldn't load recipes. " + error.message;
      } else {
        // Worked out once here rather than on every re-render of the list.
        this.all = (data || []).map((r) => ({
          ...r, macros: macroSplit(r), plants: plantCount(r.ingredients), calculating: false, calcError: '',
        }));
      }
      this.loading = false;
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
        calories: this.calorieFilter, minPlants: this.minPlants,
        ...this.ownerFilter,
      });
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

    /** How many of the panel's filters are on, for the Filters button. */
    get activeFilterCount() {
      return [this.totalFilter, this.prepFilter, this.minProtein, this.calorieFilter, this.minPlants].filter(Boolean).length;
    },
    clearFilters() {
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
     * Estimate a recipe's macros with the AI estimator and save them straight
     * away (as the estimator's numbers, which the edit form labels). Shown only
     * on recipes with ingredients and no macros yet.
     */
    async calcMacros(r) {
      if (r.calculating) return;
      r.calculating = true;
      r.calcError = '';
      try {
        const estimate = await invokeFunction('estimate-nutrition', {
          title: r.title,
          ingredients: (r.ingredients || []).map((s) => String(s).trim()).filter(Boolean),
          servings_count: r.servings_count ?? servingsCountFrom(r.servings),
        });
        const update = estimateUpdate(estimate);
        if (!update) {
          r.calcError = "Couldn't tell how many servings it makes — add that in Edit, then try again.";
        } else {
          const { error } = await supabase.from('recipes').update(update).eq('id', r.id);
          if (error) throw new Error(error.message);
          Object.assign(r, update);
          r.macros = macroSplit(r);
        }
      } catch (e) {
        r.calcError = /busy/i.test(e.message || '')
          ? 'The estimator is busy — try again in a moment.'
          : "Couldn't calculate macros just now. Try again in a moment.";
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
      return total ? `${total} min` : '';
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
