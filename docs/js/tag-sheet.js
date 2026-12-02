/**
 * tag-sheet.js — add and remove a recipe's tags without opening the edit form,
 * from the browse list or the recipe page. Each recipe's tags show as chips
 * with an × to remove; a "+" chip opens a small searchable dropdown of the tags
 * in use, which can also create a new one. Mixed into those pages' Alpine data;
 * the dropdown markup is the "tag-picker" block in index.html and recipe.html.
 *
 * The dropdown is one element per page, placed under whichever "+" was tapped
 * (fixed position), so it never sits inside a browse row's link. Each change
 * saves straight away (RLS decides who may: the recipe's owner, their
 * household, or an admin). Methods only — no getters — because the mixin is
 * spread into the page's data, and spreading would freeze a getter's value.
 */

import { supabase } from './supabase.js';
import { collectTags, withTag, tagFromInput, tagSuggestions } from './cooking.js';

export function tagSheet() {
  return {
    tagging: null,       // the recipe whose "+" is open
    tagOptions: [],      // every tag in use
    tagQuery: '',
    tagActive: 0,        // highlighted suggestion, for the arrow keys
    tagPos: { top: 0, left: 0 },
    tagSaving: false,

    async openTagPicker(recipe, event) {
      const rect = event.currentTarget.getBoundingClientRect();
      const width = Math.min(280, window.innerWidth - 16);
      this.tagPos = {
        top: rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      };
      this.tagging = recipe;
      this.tagQuery = '';
      this.tagActive = 0;
      this.tagOptions = collectTags([recipe]);
      this.$nextTick(() => this.$refs.tagSearch?.focus());
      const { data } = await supabase.from('recipes').select('tags');
      this.tagOptions = collectTags([...(data || []), recipe]);
    },

    closeTagPicker() {
      this.tagging = null;
    },

    tagChoices() {
      const { options, create } = tagSuggestions(this.tagOptions, this.tagging?.tags, this.tagQuery);
      const list = options.map((t) => ({ tag: t, label: t, isNew: false }));
      if (create) list.push({ tag: create, label: `Create “${create}”`, isNew: true });
      return list;
    },

    moveTagActive(step) {
      const n = this.tagChoices().length;
      if (n) this.tagActive = (this.tagActive + step + n) % n;
    },

    /** Add the highlighted (or tapped) choice and close. */
    async pickTag(choice = this.tagChoices()[this.tagActive]) {
      const r = this.tagging;
      if (!r || !choice) return;
      const tag = tagFromInput(choice.tag, this.tagOptions);
      this.closeTagPicker();
      await this.saveTags(r, withTag(r.tags, tag, true));
    },

    async removeTag(recipe, tag) {
      await this.saveTags(recipe, withTag(recipe.tags, tag, false));
    },

    async saveTags(recipe, next) {
      if (this.tagSaving) return;
      const before = recipe.tags || [];
      this.tagSaving = true;
      recipe.tags = next;
      const { error } = await supabase.from('recipes').update({ tags: next }).eq('id', recipe.id);
      if (error) {
        recipe.tags = before;
        Alpine.store('ui').showToast("Couldn't save that tag: " + error.message);
      }
      this.tagSaving = false;
    },
  };
}
