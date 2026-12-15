/**
 * cookbooks.js (page) — cookbook PDFs, apart from the recipe list. With no
 * ?book= it lists the books and takes new ones; with ?book=<id> it shows that
 * book: a link to the PDF and the recipes found in it, each of which can be
 * made into a recipe on the edit page. Editor-only; RLS and the private bucket
 * are the real boundary.
 *
 * Finding a book's recipes runs here in the browser, ten pages at a time, and
 * saves after each batch, so leaving the page only pauses it.
 */

import { supabase } from '../supabase.js';
import { blobToBase64, invokeFunction } from '../reading.js';
import {
  BUCKET, MAX_BYTES, openPdf, shrinkPdf, megabytes, nextPages, addFound, makeRecipeLink, titleFromFile, progressLabel, filterRecipes,
} from '../cookbooks.js';

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const COLUMNS = 'id, title, file_path, page_count, read_through, recipes, created_at';
const toBase64 = (bytes) => blobToBase64(new Blob([bytes], { type: 'application/pdf' }));

window.cookbooksPage = function cookbooksPage() {
  return {
    books: [],
    book: null,          // the open book
    fileUrl: '',         // a link to the open book's PDF, good for an hour
    search: '',
    page: '',            // "Make a recipe from page …"
    uploading: false,
    uploadStep: '',      // what the upload is doing, shown in the drop zone
    notice: '',          // "Shrunk from 82 MB to 31 MB to fit."
    finding: false,
    error: '',
    loading: true,
    _doc: null,          // the open book's PDF, once it has been loaded here

    bookId: new URLSearchParams(window.location.search).get('book'),

    async init() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { window.location.href = '/'; return; }
      const { data: editor } = await supabase.rpc('is_editor');
      if (!editor) { window.location.href = '/'; return; }
      if (this.bookId) await this.openBook(this.bookId);
      else await this.loadBooks();
      this.loading = false;
    },

    async loadBooks() {
      const { data, error } = await supabase.from('cookbooks').select(COLUMNS).order('title');
      if (error) { this.error = "Couldn't load your cookbooks: " + error.message; return; }
      this.books = data || [];
    },

    async openBook(id) {
      const { data, error } = await supabase.from('cookbooks').select(COLUMNS).eq('id', id).maybeSingle();
      if (error || !data) { this.error = "Couldn't find that cookbook."; return; }
      this.book = data;
      const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(data.file_path, 3600);
      this.fileUrl = signed?.signedUrl || '';
      document.title = `${data.title} — Mom's Kitchen`;
    },

    progressLabel,
    isDone(book) { return book.read_through >= book.page_count; },
    get shown() { return filterRecipes(this.book?.recipes, this.search); },
    pageUrl(page) { return this.fileUrl ? `${this.fileUrl}#page=${page}` : ''; },
    recipeLink(r) { return makeRecipeLink(this.book, r.page, r.title); },

    /** Upload a PDF, then start finding its recipes from the copy already here. */
    async addBook(list) {
      const file = [...(list || [])][0];
      if (!file || this.uploading) return;
      this.error = '';
      if (!isPdf(file)) { this.error = 'Please pick a PDF file.'; return; }
      this.uploading = true;
      this.uploadStep = 'Uploading…';
      try {
        let doc;
        try {
          doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
        } catch (_) {
          this.error = "That file couldn't be opened as a PDF.";
          return;
        }
        // Over the storage limit: shrink its photos to fit, keeping the text as it is.
        let upload = file;
        if (file.size > MAX_BYTES) {
          this.uploadStep = 'Shrinking the photos to fit…';
          await shrinkPdf(doc, { onProgress: (n, total) => { this.uploadStep = `Shrinking the photos to fit… ${n} of ${total}`; } });
          const bytes = await doc.save();
          if (bytes.length > MAX_BYTES) {
            this.error = `Even with its photos shrunk, that book is ${megabytes(bytes.length)} MB, over the 50 MB that can be stored.`;
            return;
          }
          upload = new Blob([bytes], { type: 'application/pdf' });
          this.notice = `Shrunk from ${megabytes(file.size)} MB to ${megabytes(bytes.length)} MB to fit.`;
          this.uploadStep = 'Uploading…';
        }
        const id = crypto.randomUUID();
        const path = `${id}.pdf`;
        const { error: ue } = await supabase.storage.from(BUCKET).upload(path, upload, { contentType: 'application/pdf' });
        if (ue) { this.error = "Couldn't upload that book: " + ue.message; return; }
        const row = { id, title: titleFromFile(file.name), file_path: path, page_count: doc.getPageCount() };
        const { error: ie } = await supabase.from('cookbooks').insert(row);
        if (ie) {
          await supabase.storage.from(BUCKET).remove([path]);
          this.error = "Couldn't save that book: " + ie.message;
          return;
        }
        history.replaceState(null, '', `?book=${id}`);
        this.books = [];
        await this.openBook(id);
        this.bookId = id;
        this._doc = doc;
      } finally {
        this.uploading = false;
      }
      this.findRecipes();
    },

    /** Look through the open book from where the last look stopped, saving after each batch. */
    async findRecipes() {
      const book = this.book;
      if (!book || this.finding || this.isDone(book)) return;
      this.finding = true;
      this.error = '';
      try {
        if (!this._doc) {
          const { data: file, error } = await supabase.storage.from(BUCKET).download(book.file_path);
          if (error) throw error;
          this._doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
        }
        while (!this.isDone(book)) {
          const batch = await nextPages(this._doc, book.read_through + 1);
          const pages = await Promise.all(batch.map(async (p) => ({ page: p.page, imageBase64: await toBase64(p.bytes) })));
          const { recipes } = await invokeFunction('import-photo', { mode: 'contents', pages });
          const from = batch[0].page;
          const to = batch.at(-1).page;
          const change = { recipes: addFound(book.recipes, recipes, from, to), read_through: to };
          const { error } = await supabase.from('cookbooks').update(change).eq('id', book.id);
          if (error) throw error;
          Object.assign(book, change);
        }
      } catch (e) {
        this.error = /busy/i.test(e?.message ?? '')
          ? 'The reader is busy right now. Tap "Keep looking" in a minute to carry on.'
          : `Stopped looking for recipes: ${e?.message ?? e}. Tap "Keep looking" to carry on.`;
      } finally {
        this.finding = false;
      }
    },

    /** "Make a recipe from page …": for a recipe the list missed. */
    makeFromPage() {
      const page = Number(this.page);
      if (!Number.isInteger(page) || page < 1 || page > this.book.page_count) {
        this.error = `Enter a page from 1 to ${this.book.page_count}.`;
        return;
      }
      window.location.href = makeRecipeLink(this.book, page);
    },

    // ── renaming ──
    renaming: null,      // the name being typed while the open book is renamed

    startRename() {
      this.renaming = this.book.title;
      this.$nextTick(() => this.$refs.renameBox.select());
    },

    async saveRename() {
      const title = this.renaming.trim();
      if (!title) { this.error = 'Give the cookbook a name.'; return; }
      if (title === this.book.title) { this.renaming = null; return; }
      const { error } = await supabase.from('cookbooks').update({ title }).eq('id', this.book.id);
      if (error) { this.error = "Couldn't rename it: " + error.message; return; }
      this.book.title = title;
      document.title = `${title} — Mom's Kitchen`;
      this.renaming = null;
      this.error = '';
    },

    async deleteBook() {
      if (!confirm(`Delete "${this.book.title}"? The PDF and its list of recipes go; recipes you've already made from it stay.`)) return;
      const { error } = await supabase.from('cookbooks').delete().eq('id', this.book.id);
      if (error) { this.error = "Couldn't delete it: " + error.message; return; }
      await supabase.storage.from(BUCKET).remove([this.book.file_path]);
      window.location.href = '/cookbooks.html';
    },
  };
};
