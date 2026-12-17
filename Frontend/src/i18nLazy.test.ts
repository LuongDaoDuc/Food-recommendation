import { afterEach, describe, expect, it, vi } from 'vitest';

// A fresh copy of i18n.tsx for each test: the dictionary is not loaded yet,
// as in the browser before the Vietnamese chunk has arrived (ch106).
async function freshI18n() {
  vi.resetModules();
  return import('./i18n');
}

afterEach(() => { localStorage.clear(); });

describe('Vietnamese dictionary loaded on demand (ch106)', () => {
  it('the switch shows Vietnamese only once the dictionary is here, never a mix', async () => {
    const i18n = await freshI18n();
    const seen: string[] = [];
    i18n.setLang('vi');
    seen.push(`${i18n.getLang()}:${i18n.t('Sign in')}`);
    expect(localStorage.getItem('frs_lang')).toBe('vi');
    await i18n.loadVietnamese();
    await Promise.resolve();
    seen.push(`${i18n.getLang()}:${i18n.t('Sign in')}`);
    expect(seen).toEqual(['en:Sign in', 'vi:Đăng nhập']);
    expect(document.documentElement.lang).toBe('vi');
  });

  it('a page opened with Vietnamese remembered starts in Vietnamese after initLanguage', async () => {
    localStorage.setItem('frs_lang', 'vi');
    const i18n = await freshI18n();
    expect(i18n.getLang()).toBe('en'); // before main.tsx renders anything
    await i18n.initLanguage();
    expect(i18n.getLang()).toBe('vi');
    expect(i18n.t('Sign in')).toBe('Đăng nhập');
  });

  it('switching back to English while the dictionary loads stays English', async () => {
    const i18n = await freshI18n();
    i18n.setLang('vi');
    i18n.setLang('en');
    await i18n.loadVietnamese();
    await Promise.resolve();
    expect(i18n.getLang()).toBe('en');
    expect(localStorage.getItem('frs_lang')).toBe('en');
  });

  it('English remembered (or nothing): initLanguage keeps English', async () => {
    const i18n = await freshI18n();
    await i18n.initLanguage();
    expect(i18n.getLang()).toBe('en');
    expect(i18n.t('Sign in')).toBe('Sign in');
  });
});
