import { useCallback, useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { t } from './i18n';

/** Backend accepts page up to 10 000. */
const MAX_PAGE = 10_000;

/** "?page=" as a page number; anything that is not a whole number from 1 is page 1. */
export function pageFrom(value: string | null): number {
  return value && /^[1-9]\d*$/.test(value) ? Math.min(Number(value), MAX_PAGE) : 1;
}

export type GoToPage = (next: number, options?: { replace?: boolean }) => void;

/** The page number kept in the address ("?page=N", absent for page 1). */
export function usePage(): [number, GoToPage] {
  const [params, setParams] = useSearchParams();
  const go = useCallback<GoToPage>(
    (next, options) => setParams(next === 1 ? {} : { page: String(next) }, options),
    [setParams],
  );
  return [pageFrom(params.get('page')), go];
}

/** Previous/Next buttons, shown when there are at least two pages. */
export function Pager({ name, page, data, busy, go }: {
  name: string; page: number; data: { total: number; limit: number } | undefined; busy: boolean; go: GoToPage;
}) {
  const pages = data ? Math.max(1, Math.ceil(data.total / data.limit)) : null;
  // Past the end (e.g. the last item of the last page was deleted): show the last page.
  useEffect(() => {
    if (pages !== null && page > pages) go(pages, { replace: true });
  }, [page, pages, go]);
  if (pages === null || pages === 1) return null;
  return (
    <nav className="row pager" aria-label={name}>
      <button type="button" disabled={page <= 1 || busy} onClick={() => go(page - 1)}>{t('Previous')}</button>
      <span className="muted">{t('Page {page} / {pages}', { page, pages })}</span>
      <button type="button" disabled={page >= pages || busy} onClick={() => go(page + 1)}>{t('Next')}</button>
    </nav>
  );
}
