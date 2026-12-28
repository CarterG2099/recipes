/**
 * Kitchen notes (/notes.html): general cooking guidance, readable by anyone;
 * editors add, change, reorder and remove sections in place. RLS on
 * kitchen_notes is the real boundary (is_editor()); the buttons only follow it.
 */
import { supabase } from '../supabase.js';
import { tipParts, tipsFromText, textFromTips, moves } from '../notes.js';

window.notesPage = function notesPage() {
  return {
    notes: [],
    loading: true,
    error: null,
    editing: null,   // { id (null for a new one), title, text }
    saving: false,

    async init() { await this.load(); },

    async load() {
      const { data, error } = await supabase.from('kitchen_notes')
        .select('id, title, tips, position').order('position').order('id');
      this.loading = false;
      if (error) { this.error = "Couldn't load the notes. Check your connection and try again."; return; }
      this.error = null;
      this.notes = data || [];
    },

    tipParts,

    startNew() { this.editing = { id: null, title: '', text: '' }; },
    startEdit(n) { this.editing = { id: n.id, title: n.title, text: textFromTips(n.tips) }; },
    cancel() { this.editing = null; },
    isEditing(n) { return this.editing?.id === n.id; },

    async save() {
      const title = this.editing.title.trim();
      if (!title) { this.error = 'Give the section a title.'; return; }
      const row = { title, tips: tipsFromText(this.editing.text) };
      this.saving = true; this.error = null;
      let error;
      if (this.editing.id == null) {
        const { data: { user } } = await supabase.auth.getUser();
        const position = this.notes.length ? Math.max(...this.notes.map((n) => n.position)) + 1 : 0;
        ({ error } = await supabase.from('kitchen_notes').insert({ ...row, position, created_by: user?.email ?? null }));
      } else {
        ({ error } = await supabase.from('kitchen_notes').update(row).eq('id', this.editing.id));
      }
      this.saving = false;
      if (error) { this.error = 'Save failed: ' + error.message; return; }
      this.editing = null;
      await this.load();
    },

    async remove(n) {
      if (!window.confirm(`Delete "${n.title}"?`)) return;
      const { error } = await supabase.from('kitchen_notes').delete().eq('id', n.id);
      if (error) { this.error = 'Delete failed: ' + error.message; return; }
      this.editing = null;
      await this.load();
    },

    async move(index, dir) {
      const changes = moves(this.notes, index, dir);
      for (const { id, position } of changes) {
        const { error } = await supabase.from('kitchen_notes').update({ position }).eq('id', id);
        if (error) { this.error = 'Move failed: ' + error.message; break; }
      }
      await this.load();
    },
  };
};
