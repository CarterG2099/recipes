/**
 * tag-sheet.js — change a recipe's tags without opening the edit form, from the
 * browse list or the recipe page. Mixed into those pages' Alpine data; the
 * markup is the "tag-sheet" block in index.html and recipe.html.
 *
 * Each tap saves straight away (RLS decides who may: the recipe's owner, their
 * household, or an admin). Methods only — no getters — because the mixin is
 * spread into the page's data, and spreading would freeze a getter's value.
 */

import { supabase } from './supabase.js';
import { collectTags, withTag, tagFromInput } from './cooking.js';

export function tagSheet() {
  return {
    tagging: null,       // the recipe whose tags are open
    tagOptions: [],      // every tag in use, for the checklist
    tagDraft: '',
    tagSaving: false,
    tagError: '',

    async openTags(recipe) {
      this.tagging = recipe;
      this.tagDraft = '';
      this.tagError = '';
      this.tagOptions = collectTags([recipe]);
      const { data } = await supabase.from('recipes').select('tags');
      this.tagOptions = collectTags([...(data || []), recipe]);
    },

    closeTags() {
      this.tagging = null;
    },

    hasTag(tag) {
      return (this.tagging?.tags || []).includes(tag);
    },

    async setTag(tag, on) {
      const r = this.tagging;
      if (!r || this.tagSaving) return;
      const before = r.tags || [];
      const next = withTag(before, tag, on);
      this.tagSaving = true;
      this.tagError = '';
      r.tags = next;
      const { error } = await supabase.from('recipes').update({ tags: next }).eq('id', r.id);
      if (error) {
        r.tags = before;
        this.tagError = "Couldn't save that tag: " + error.message;
      }
      this.tagSaving = false;
    },

    async addTag() {
      const tag = tagFromInput(this.tagDraft, this.tagOptions);
      if (!tag) return;
      this.tagDraft = '';
      if (!this.tagOptions.includes(tag)) this.tagOptions = [...this.tagOptions, tag].sort((a, b) => a.localeCompare(b));
      if (!this.hasTag(tag)) await this.setTag(tag, true);
    },
  };
}
