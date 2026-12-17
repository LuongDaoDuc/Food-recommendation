import { RefObject, useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';
import { t } from './i18n';

const SITE = 'Food Recommender';

/**
 * The heading of a page, which also names the browser tab. After a page change
 * it takes the focus (see useFocusOnNavigation), so screen readers read it.
 */
export function PageTitle({ children, title = children, className, lang }: {
  children: string;
  /** Language of the heading text when it differs from the page (recipe names are English). */
  lang?: string;
  /** Tab title, when it must differ from the heading. */
  title?: string;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title} - ${t(SITE)}`;
    return () => { document.title = t(SITE); };
  }, [title]);
  useEffect(() => {
    // The page came after the navigation (its code or data had to load). Only
    // take the focus if it is still where the navigation left it.
    const main = heading.current?.closest('main');
    if (main && document.activeElement === main) heading.current?.focus({ preventScroll: true });
  }, []);
  return <h1 ref={heading} tabIndex={-1} className={className} lang={lang}>{children}</h1>;
}

/**
 * On a change of path (not of "?page="): move the focus from the old page to
 * the new one and start at its top. Back and Forward keep the scroll position
 * that the browser restores. The first page of a visit is left alone.
 */
export function useFocusOnNavigation(main: RefObject<HTMLElement | null>) {
  const { pathname } = useLocation();
  const type = useNavigationType();
  const previous = useRef(pathname);
  useEffect(() => {
    if (previous.current === pathname) return;
    previous.current = pathname;
    if (type !== 'POP') window.scrollTo({ top: 0 });
    const target = main.current?.querySelector<HTMLElement>('h1[tabindex="-1"]') ?? main.current;
    target?.focus({ preventScroll: true });
  }, [pathname, type, main]);
}
