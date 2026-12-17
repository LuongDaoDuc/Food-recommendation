import { useSyncExternalStore } from 'react';

/**
 * Two UI languages (ch.95): English (default, user choice) and Vietnamese.
 *
 * The English text is the key: `t('Sign in')` shows "Sign in" in English and
 * VI['Sign in'] in Vietnamese. A missing Vietnamese entry falls back to the
 * English text (scripts/i18n-check.mjs and i18n.test.ts list such gaps).
 * `{name}` in a text is replaced by vars.name.
 *
 * Only the interface is translated here. Recipe data (names, ingredients,
 * steps) comes from Food.com in English and is shown as it is (phase 2).
 *
 * The Vietnamese dictionary is a separate chunk (ch106), loaded only when it
 * is needed: main.tsx waits for it before the first render when Vietnamese was
 * chosen earlier (no English flash), and the switch changes the language once
 * it has arrived. If it cannot be loaded, the page stays in English.
 */
export const LANGUAGES = ['en', 'vi'] as const;
export type Lang = (typeof LANGUAGES)[number];

const STORAGE_KEY = 'frs_lang';
const listeners = new Set<() => void>();

function stored(): Lang {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'vi' ? 'vi' : 'en';
  } catch {
    return 'en';
  }
}

let current: Lang = 'en';
/** The language asked for last; differs from `current` while Vietnamese loads. */
let wanted: Lang = stored();
let dictionary: Record<string, string> | null = null;
let loading: Promise<Record<string, string>> | null = null;
syncDocument();

/** Loads the Vietnamese dictionary once; later calls share the same load. */
export function loadVietnamese(): Promise<Record<string, string>> {
  loading ??= import('./locales/vi').then(
    (module) => (dictionary = module.VI),
    (error: unknown) => {
      loading = null; // a later attempt may work (network back)
      throw error;
    },
  );
  return loading;
}

/** Shows a language; Vietnamese only once its dictionary is here. */
function apply(lang: Lang) {
  if (lang === 'vi' && !dictionary) {
    loadVietnamese().then(() => { if (wanted === 'vi') apply('vi'); }, () => { /* stays English */ });
    return;
  }
  if (lang === current) return;
  current = lang;
  syncDocument();
  listeners.forEach((listener) => listener());
}

/**
 * Before the first render (main.tsx): the language remembered in this browser.
 * Resolves when it can be shown, in English if the dictionary failed to load.
 */
export async function initLanguage(): Promise<void> {
  wanted = stored();
  if (wanted === 'vi') {
    try {
      await loadVietnamese();
    } catch {
      return;
    }
  }
  apply(wanted);
}

function syncDocument() {
  if (typeof document !== 'undefined') document.documentElement.lang = current;
}

export function getLang(): Lang {
  return current;
}

export function setLang(lang: Lang) {
  wanted = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // Private mode: the choice lasts until the page is reloaded.
  }
  apply(lang);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The current language; the component re-renders when it changes. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, getLang);
}

// Another tab changed the language: follow it.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) {
      wanted = stored();
      apply(wanted);
    }
  });
}

export type Vars = Record<string, string | number>;

/** Text in the current language, with {name} placeholders filled in. */
export function t(text: string, vars?: Vars): string {
  const template = current === 'vi' && dictionary ? dictionary[text] ?? text : text;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole));
}

/** BCP 47 locale for dates and numbers. */
export function locale(kind: 'date' | 'number' = 'number'): string {
  if (current === 'vi') return 'vi-VN';
  return kind === 'date' ? 'en-GB' : 'en-US';
}

/** A number in the current language: 1,234.5 (English) or 1.234,5 (Vietnamese). */
export function num(value: number, maximumFractionDigits = 2): string {
  return new Intl.NumberFormat(locale('number'), { maximumFractionDigits }).format(value);
}
