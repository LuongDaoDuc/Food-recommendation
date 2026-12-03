import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { Link, MemoryRouter, Outlet, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageTitle, useFocusOnNavigation } from './pageTitle';

function Layout() {
  const main = useRef<HTMLElement>(null);
  const navigate = useNavigate();
  useFocusOnNavigation(main);
  return (
    <>
      <Link to="/a">to A</Link>
      <Link to="/a?page=2">A page 2</Link>
      <Link to="/late">to late</Link>
      <Link to="/plain">to plain</Link>
      <button type="button" onClick={() => void navigate(-1)}>Back</button>
      <main ref={main} tabIndex={-1}><Outlet /></main>
    </>
  );
}

/** A page whose heading appears later, like a page that loads its data first. */
function Late() {
  const [loaded, setLoaded] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setLoaded(true)}>Load</button>
      {loaded && <PageTitle title="Account details">someone@example.com</PageTitle>}
    </>
  );
}

const scrollTo = vi.fn();
beforeEach(() => {
  scrollTo.mockReset();
  vi.stubGlobal('scrollTo', scrollTo);
  document.title = 'Food Recommender';
  render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<PageTitle>Start</PageTitle>} />
          <Route path="a" element={<PageTitle>Page A</PageTitle>} />
          <Route path="late" element={<Late />} />
          <Route path="plain" element={<p>No heading</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const go = (name: string) => {
  const link = screen.getByRole('link', { name });
  link.focus();
  fireEvent.click(link);
};
const main = () => screen.getByRole('main');

describe('page changes (F6, ch.78)', () => {
  it('leaves the focus and the scroll position alone on the first page', () => {
    expect(document.activeElement).toBe(document.body);
    expect(scrollTo).not.toHaveBeenCalled();
    expect(document.title).toBe('Start - Food Recommender');
  });

  it('names the tab, scrolls to the top and focuses the new heading', () => {
    go('to A');
    expect(document.title).toBe('Page A - Food Recommender');
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0 });
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Page A' }));
  });

  it('does nothing when only the query changes', () => {
    go('to A');
    scrollTo.mockReset();
    go('A page 2');
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'A page 2' }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('moves the focus but keeps the scroll position on Back', () => {
    go('to A');
    scrollTo.mockReset();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Start' }));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('focuses the content first, then a heading that appears later; its tab title can differ', () => {
    go('to late');
    expect(document.activeElement).toBe(main());
    expect(document.title).toBe('Food Recommender');
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'someone@example.com' }));
    expect(document.title).toBe('Account details - Food Recommender');
  });

  it('does not take the focus from a control the user has moved to', () => {
    go('to late');
    const load = screen.getByRole('button', { name: 'Load' });
    load.focus();
    fireEvent.click(load);
    expect(document.activeElement).toBe(load);
  });

  it('focuses the content of a page without a heading and restores the tab title', () => {
    go('to A');
    go('to plain');
    expect(document.activeElement).toBe(main());
    expect(document.title).toBe('Food Recommender');
  });
});
