import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const translations = vi.hoisted(() => vi.fn());
vi.mock('./api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api/endpoints')>()),
  recipeApi: { translations },
}));
import { setLang } from './i18n';
import { useRecipeNames } from './recipeText';

afterEach(() => { cleanup(); act(() => setLang('en')); });

it('ch.166: asks for the names of a long plan in parts of 60, so no dish is left out', async () => {
  translations.mockImplementation(async (ids: number[]) => ({
    items: ids.map((id) => ({ id, status: 'ready', reason: null, language: 'vi', content: { name: { en: `Dish ${id}`, vi: `Món ${id}` }, description: null, ingredients: [], ingredientLines: null, steps: [] } })),
  }));
  act(() => setLang('vi'));
  const ids = Array.from({ length: 168 }, (_, i) => i + 1);
  function Names() {
    const name = useRecipeNames(ids);
    return <p>{ids.filter((id) => name(id, `Dish ${id}`) === `Món ${id}`).length} names</p>;
  }
  render(<QueryClientProvider client={new QueryClient()}><Names /></QueryClientProvider>);
  expect(await screen.findByText('168 names')).toBeTruthy();
  expect(translations.mock.calls.map(([part]) => part.length)).toEqual([60, 60, 48]);
});
