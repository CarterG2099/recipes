/**
 * tag-sheet.js — add and remove a recipe's tags without opening the edit form,
 * from the browse list or the recipe page. Each recipe's tags show as chips
 * with an × to remove; a "+" chip opens a searchable panel of the tags in use,
 * which can also create a new one. Mixed into those pages' Alpine data; the
 * panel markup is the "tag-picker" block in index.html and recipe.html.
 *
 * The panel is one element per page, always in the same place near the top of
 * the screen (above where the phone keyboard comes up), so it never sits
 * inside a browse row's link and never jumps around. Each change
 * saves straight away (RLS decides who may: the recipe's owner, their
 * household, or an admin). Methods only — no getters — because the mixin is
 * spread into the page's data, and spreading would freeze a getter's value.
 */

import { supabase } from './supabase.js';
import { collectTags, withTag, tagFromInput, tagSuggestions, filterByOwner } from './cooking.js';

export function tagSheet() {
  let onViewChange = null;
  return {
    tagging: null,       // the recipe whose "+" is open
    tagOptions: [],      // every tag in use
    tagQuery: '',
    tagActive: 0,        // highlighted suggestion, for the arrow keys
    tagView: { top: 12, listMax: 320 },
    tagSaving: false,

    async openTagPicker(recipe) {
      this._fitTagPicker();
      // The phone's keyboard covers the bottom of the screen once the search
      // box is focused. The panel stays put at the top; only its list gets
      // shorter, so the last choice is never hidden behind the keyboard.
      onViewChange = () => this._fitTagPicker();
      window.visualViewport?.addEventListener('resize', onViewChange);
      window.visualViewport?.addEventListener('scroll', onViewChange);
      this.tagging = recipe;
      this.tagQuery = '';
      this.tagActive = 0;
      this.tagOptions = collectTags([recipe]);
      this.$nextTick(() => this.$refs.tagSearch?.focus({ preventScroll: true }));
      // Suggest only the tags you and your household use, as the browse list's
      // Mine view does, not everyone's.
      const { data } = await supabase.from('recipes').select('tags, created_by');
      const a = Alpine.store('auth');
      const mine = [a.user?.email, ...(a.household || [])];
      this.tagOptions = collectTags([...filterByOwner(data || [], 'mine', mine), recipe]);
    },

    closeTagPicker() {
      this.tagging = null;
      window.visualViewport?.removeEventListener('resize', onViewChange);
      window.visualViewport?.removeEventListener('scroll', onViewChange);
    },

    _fitTagPicker() {
      const vv = window.visualViewport;
      const viewTop = vv ? vv.offsetTop : 0;
      const viewHeight = vv ? vv.height : window.innerHeight;
      const TOP = 12, HEAD = 120, BOTTOM = 12;   // margin; title, search box and padding; margin
      this.tagView = { top: viewTop + TOP, listMax: Math.max(80, Math.min(320, viewHeight - TOP - HEAD - BOTTOM)) };
    },

    tagStyle() {
      return `top:${this.tagView.top}px; --tp-list-max:${this.tagView.listMax}px`;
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
