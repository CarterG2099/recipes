/**
 * store.js — Alpine.js global stores (auth + ui), backed by supabase-js.
 */

import { supabase, signIn, signOut, checkEditor, checkAdmin, getHousehold } from './supabase.js';

export function registerAuthStore() {
  Alpine.store('auth', {
    user: null,
    isLoggedIn: false,
    isEditor: false,
    isAdmin: false,
    household: [],
    ready: false,

    async init() {
      const { data } = await supabase.auth.getSession();
      await this._apply(data.session);
      // React to login/logout (including the OAuth redirect landing).
      supabase.auth.onAuthStateChange((_event, session) => this._apply(session));
    },

    async _apply(session) {
      this.user = session?.user ?? null;
      this.isLoggedIn = !!session;
      if (session) {
        const [editor, admin, household] = await Promise.all([checkEditor(), checkAdmin(), getHousehold()]);
        this.isEditor = editor;
        this.isAdmin = admin;
        this.household = household;
      } else {
        this.isEditor = false;
        this.isAdmin = false;
        this.household = [];
      }
      this.ready = true;
    },

    signIn,
    async logout() {
      await signOut();
      window.location.href = '/';
    },
  });
}

export function registerUiStore() {
  const saved = localStorage.getItem('theme') || 'system';

  Alpine.store('ui', {
    theme: saved,
    toast: null,
    _toastTimer: null,
    _toastId: 0,

    init() {
      this.applyTheme(this.theme);
    },

    setTheme(theme) {
      this.theme = theme;
      localStorage.setItem('theme', theme);
      this.applyTheme(theme);
    },

    toggleTheme() {
      this.setTheme(this.getEffectiveTheme() === 'dark' ? 'light' : 'dark');
    },

    applyTheme(theme) {
      const effective = theme === 'system'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : theme;
      document.documentElement.setAttribute('data-theme', effective);
    },

    getEffectiveTheme() {
      if (this.theme !== 'system') return this.theme;
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    },

    showToast(msg, duration = 4000, { undo = null, kind = 'info' } = {}) {
      clearTimeout(this._toastTimer);
      // hasUndo, not undo, is what the markup checks: Alpine calls a function
      // an expression hands it, so x-show="toast.undo" would run the undo.
      // The id starts the countdown bar again when one toast replaces another.
      this.toast = { id: ++this._toastId, msg, undo, hasUndo: typeof undo === 'function', duration, kind };
      this._toastTimer = setTimeout(() => { this.toast = null; }, duration);
    },

    /** Something was done at once, without asking first: say what, and offer Undo. */
    done(msg, undo = null) {
      this.showToast(msg, undo ? 6000 : 4000, { undo, kind: 'success' });
    },

    failed(msg) {
      this.showToast(msg, 7000, { kind: 'error' });
    },

    async invokeUndo() {
      const fn = this.toast?.undo;
      this.dismissToast();
      if (fn) await fn();
    },

    dismissToast() {
      clearTimeout(this._toastTimer);
      this.toast = null;
    },
  });
}

/** Unit choices the Settings sheet offers, and what each means. */
export const UNIT_CHOICES = [
  { value: 'us', label: 'US', help: 'Cups, spoons, pounds and ounces, as most recipes are written.' },
  { value: 'oz', label: 'Ounces', help: 'Liquids in fl oz and weights in oz, like store labels.' },
  { value: 'metric', label: 'Metric', help: 'Grams and millilitres.' },
];

/**
 * Settings: how amounts show (kept on this device) and, for admins, who can
 * edit. The sheet opens from the gear in the header on every page.
 */
export function registerSettingsStore() {
  const saved = localStorage.getItem('units');
  Alpine.store('settings', {
    open: false,
    units: UNIT_CHOICES.some((u) => u.value === saved) ? saved : 'us',
    unitChoices: UNIT_CHOICES,
    people: null,          // allowed_emails rows once loaded, for admins
    lookup: null,          // { store, smiths, searches_left, checked_at } once loaded, for editors
    get unitHelp() { return UNIT_CHOICES.find((u) => u.value === this.units).help; },
    setUnits(u) {
      this.units = u;
      localStorage.setItem('units', u);
    },
    async show() {
      this.open = true;
      if (Alpine.store('auth').isEditor && !this.lookup) {
        const { data } = await supabase.rpc('my_price_lookup');
        this.lookup = data || {};
      }
      if (Alpine.store('auth').isAdmin && !this.people) {
        const { data } = await supabase.from('allowed_emails').select('email, is_admin, display_name').order('email');
        this.people = data || [];
      }
    },
    personName(p) { return (p.display_name || '').trim() || p.email; },
  });
}

export function registerAllStores() {
  registerAuthStore();
  registerUiStore();
  registerSettingsStore();
}
