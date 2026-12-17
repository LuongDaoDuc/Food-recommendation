// Vitest: load the Vietnamese dictionary before the tests (ch106). In the app it
// is a separate chunk loaded on demand; tests switch with setLang('vi') and
// expect Vietnamese text at once.
import { loadVietnamese } from './i18n';

await loadVietnamese();
