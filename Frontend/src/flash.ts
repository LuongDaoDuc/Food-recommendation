/**
 * One-shot notice for the next page (ch.43: "account deleted" on /login).
 * Router state is not enough there: clearing the session makes the route
 * guard redirect to /login with its own state, and that redirect can win over
 * our navigate() (seen in Playwright). sessionStorage survives either order.
 * Only fixed UI text is stored, never data from the API.
 */
const KEY = 'frs_flash_notice';

export const flash = {
  set(text: string): void {
    try {
      sessionStorage.setItem(KEY, text);
    } catch {
      /* storage disabled: the notice is simply not shown */
    }
  },
  peek(): string | null {
    try {
      return sessionStorage.getItem(KEY);
    } catch {
      return null;
    }
  },
  clear(): void {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* ignore */
    }
  },
};
