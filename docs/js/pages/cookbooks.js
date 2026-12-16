/**
 * cookbooks.js (page) — cookbook PDFs, apart from the recipe list. With no
 * ?book= it lists the books and takes new ones; with ?book=<id> it shows that
 * book: a link to the PDF and the recipes found in it, each of which can be
 * made into a recipe on the edit page. Editor-only; RLS and the private bucket
 * are the real boundary.
 *
 * Finding a book's recipes runs on the server (read-cookbooks), so it carries
 * on with the page closed. This page only queues the book for it: it stores
 * each page on its own and adds the chunks to read, which takes a minute and
 * picks up where it stopped if the page is left part way.
 */

import { supabase } from '../supabase.js';
import {
  BUCKET, MAX_BYTES, CHUNK_BYTES, openPdf, shrinkPdf, megabytes, nextChunk, pagePath, makeRecipeLink, titleFromFile, progressLabel, filterRecipes,
  findPhotos, makeThumb, photoPath, recipePages,
} from '../cookbooks.js';

const isPdf = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const COLUMNS = 'id, title, file_path, page_count, read_through, recipes, skipped, photo_pages, created_at';
const REFRESH_MS = 30_000;   // how often an open book being read checks for progress

// The open book's PDF, once it has been loaded here. Kept out of the page's
// state: Alpine would wrap it, and pdf-lib then can't find its own objects.
let openDoc = null;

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
    preparing: false,    // storing the open book's pages and queueing them
    _preparing: false,   // prepare() is running, including its first check
    stuck: false,        // queueing stopped part way; "Try again" carries on
    queued: 0,           // the last page queued to be read
    photoStep: '',       // "Finding the photos… 3 of 40", while it runs
    photos: {},          // page → a link to the small copy of its photo, good for an hour
    error: '',
    loading: true,
    _watch: null,

    bookId: new URLSearchParams(window.location.search).get('book'),

    async init() {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { window.location.href = '/'; return; }
      const { data: editor } = await supabase.rpc('is_editor');
      if (!editor) { window.location.href = '/'; return; }
      if (this.bookId) await this.openBook(this.bookId);
      else await this.loadBooks();
      this.loading = false;
      this.startReading();
    },

    /**
     * Queue whatever of the open book isn't queued yet, keep its progress up to
     * date, and find its photos if that hasn't been done.
     */
    async startReading() {
      if (!this.book) return;
      if (!this.isDone(this.book)) {
        this.watch();
        await this.prepare();
      }
      await this.makePhotos();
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
      await this.loadPhotos();
    },

    async loadPhotos() {
      const pages = this.book.photo_pages ?? [];
      if (!pages.length) return;
      const { data } = await supabase.storage.from(BUCKET).createSignedUrls(pages.map((p) => photoPath(this.book.id, p)), 3600);
      this.photos = Object.fromEntries(pages.map((p, i) => [p, data?.[i]?.signedUrl]).filter(([, url]) => url));
    },

    /** The photo for a recipe: on its page, or the next pages it runs onto. */
    photoFor(r) {
      const { from, to } = recipePages(this.book.recipes, r.page, this.book.page_count);
      for (let p = from; p <= to; p++) if (this.photos[p]) return this.photos[p];
      return '';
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
        openDoc = doc;
      } finally {
        this.uploading = false;
      }
      this.startReading();
    },

    /**
     * Queue the rest of the open book for the server to read: each page stored
     * on its own, in chunks that share a page. Carries on from the last chunk
     * queued, so leaving part way only pauses it.
     */
    async prepare() {
      const book = this.book;
      if (!book || this._preparing || this.isDone(book)) return;
      this._preparing = true;
      this.stuck = false;
      this.error = '';
      try {
        const { data: lastChunk, error: le } = await supabase.from('cookbook_chunks')
          .select('to_page').eq('cookbook_id', book.id).order('to_page', { ascending: false }).limit(1);
        if (le) throw le;
        this.queued = Math.max(book.read_through, lastChunk?.[0]?.to_page ?? 0);
        if (this.queued >= book.page_count) return;
        this.preparing = true;
        if (!lastChunk?.length) {
          // Pages first went under pages/, each as big as the whole book for
          // some books; clear any left from then.
          const old = Array.from({ length: book.page_count }, (_, i) => `${book.id}/pages/${i + 1}.pdf`);
          const { error } = await supabase.storage.from(BUCKET).remove(old);
          if (error) throw error;
        }
        await this.loadDoc(book);
        while (this.queued < book.page_count) {
          const pages = await nextChunk(openDoc, this.queued);
          if (pages[0].bytes.length > CHUNK_BYTES) {
            // Still too big for Gemini on its own: note it and move on. (A page
            // this big always comes alone, and the next chunk starts after it.)
            await this.skipPage(book, pages[0].page);
            this.queued = pages[0].page;
            continue;
          }
          for (const p of pages) {
            const { error } = await supabase.storage.from(BUCKET)
              .upload(pagePath(book.id, p.page), new Blob([p.bytes], { type: 'application/pdf' }), { contentType: 'application/pdf', upsert: true });
            if (error) throw error;
          }
          const chunk = { cookbook_id: book.id, from_page: pages[0].page, to_page: pages.at(-1).page };
          const { error } = await supabase.from('cookbook_chunks').insert(chunk);
          if (error) throw error;
          this.queued = chunk.to_page;
        }
      } catch (e) {
        this.error = `Couldn't get the book ready to read: ${e?.message ?? e}. Tap "Try again" to carry on.`;
        this.stuck = true;
      } finally {
        this.preparing = false;
        this._preparing = false;
      }
    },

    /** Download the book into this page, if it isn't here already. */
    async loadDoc(book) {
      if (openDoc) return;
      const { data: file, error } = await supabase.storage.from(BUCKET).download(book.file_path);
      if (error) throw error;
      openDoc = await openPdf(new Uint8Array(await file.arrayBuffer()));
    },

    /**
     * Save a small copy of each page's own photo, once per book, so the recipes
     * show them. A book that stops part way is looked through again next time.
     */
    async makePhotos() {
      const book = this.book;
      if (!book || book.photo_pages || this.photoStep) return;
      this.photoStep = 'Finding the photos…';
      try {
        await this.loadDoc(book);
        const found = await findPhotos(openDoc);
        const pages = [];
        for (const [i, { page, bytes }] of found.entries()) {
          this.photoStep = `Finding the photos… ${i + 1} of ${found.length}`;
          const thumb = await makeThumb(bytes);
          if (!thumb) continue;
          const { error } = await supabase.storage.from(BUCKET).upload(photoPath(book.id, page), thumb, { contentType: 'image/jpeg', upsert: true });
          if (error) throw error;
          pages.push(page);
        }
        const { error } = await supabase.from('cookbooks').update({ photo_pages: pages }).eq('id', book.id);
        if (error) throw error;
        book.photo_pages = pages;
        await this.loadPhotos();
      } catch (e) {
        this.error = `Couldn't save the photos: ${e?.message ?? e}. They'll be tried again next time you open this book.`;
      } finally {
        this.photoStep = '';
      }
    },

    /**
     * Note a page that can't be read, so the book lists it. When it is the last
     * page and nothing is left to read, the book is done.
     */
    async skipPage(book, page) {
      const change = {};
      if (!book.skipped?.some((s) => s.from <= page && page <= s.to)) change.skipped = [...(book.skipped ?? []), { from: page, to: page }];
      if (page === book.page_count) {
        const { count, error } = await supabase.from('cookbook_chunks').select('id', { count: 'exact', head: true }).eq('cookbook_id', book.id);
        if (error) throw error;
        if (!count) change.read_through = page;
      }
      if (!Object.keys(change).length) return;
      const { error } = await supabase.from('cookbooks').update(change).eq('id', book.id);
      if (error) throw error;
      Object.assign(book, change);
    },

    /** While the open book is being read, check on it now and then. */
    watch() {
      clearInterval(this._watch);
      this._watch = setInterval(() => this.refresh(), REFRESH_MS);
    },

    async refresh() {
      const book = this.book;
      if (!book) return;
      const { data } = await supabase.from('cookbooks').select('read_through, recipes, skipped').eq('id', book.id).maybeSingle();
      if (data) Object.assign(book, data);
      if (this.isDone(book)) clearInterval(this._watch);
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
      // Its row's chunks go with it; the page files still waiting to be read and its photos go too.
      const waiting = [];
      for (let p = Math.max(1, this.book.read_through); p <= this.book.page_count; p++) waiting.push(pagePath(this.book.id, p));
      const photos = (this.book.photo_pages ?? []).map((p) => photoPath(this.book.id, p));
      await supabase.storage.from(BUCKET).remove([this.book.file_path, ...waiting, ...photos]);
      window.location.href = '/cookbooks.html';
    },
  };
};
