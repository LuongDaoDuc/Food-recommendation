import { Suspense } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChunkErrorBoundary, isChunkLoadError, page } from './lazy';

afterEach(cleanup);

describe('isChunkLoadError', () => {
  it('recognises the message of each browser engine', () => {
    // Chromium, WebKit, Firefox, Vite CSS preload
    expect(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://x/assets/AdminPage-abc.js'))).toBe(true);
    expect(isChunkLoadError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isChunkLoadError(new TypeError('error loading dynamically imported module: http://x/a.js'))).toBe(true);
    expect(isChunkLoadError(new Error('Unable to preload CSS for /assets/a.css'))).toBe(true);
  });
  it('does not treat ordinary render errors as chunk errors', () => {
    expect(isChunkLoadError(new TypeError("Cannot read properties of undefined (reading 'map')"))).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe('page()', () => {
  it('loads the module once for render and preload', async () => {
    const load = vi.fn(async () => ({ Hello: () => <p>hello</p> }));
    const Hello = page(load, 'Hello');
    await Hello.preload();
    render(<Suspense fallback={<p>loading</p>}><Hello /></Suspense>);
    expect(await screen.findByText('hello')).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('shows the reload message when the chunk cannot be fetched', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Broken = page(async () => {
      throw new TypeError('Failed to fetch dynamically imported module: http://x/assets/AdminPage-abc.js');
    }, 'AdminPage');
    render(
      <ChunkErrorBoundary resetKey="/admin">
        <Suspense fallback={<p>loading</p>}><Broken /></Suspense>
      </ChunkErrorBoundary>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This page could not be loaded');
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy();
    spy.mockRestore();
  });

  it('uses a different text for a render error and clears it on navigation', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Bad = () => { throw new Error('boom'); };
    const { rerender } = render(<ChunkErrorBoundary resetKey="/a"><Bad /></ChunkErrorBoundary>);
    expect((await screen.findByRole('alert')).textContent).toContain('failed to display');
    rerender(<ChunkErrorBoundary resetKey="/b"><p>other page</p></ChunkErrorBoundary>);
    expect(screen.getByText('other page')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    spy.mockRestore();
  });
});
