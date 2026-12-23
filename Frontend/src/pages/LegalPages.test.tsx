import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { REFUNDS, RefundPage, TERMS, TermsPage } from './LegalPages';

afterEach(cleanup);

describe('Terms of use and Refund policy (ch.147)', () => {
  for (const [name, Page, sections] of [['terms', TermsPage, TERMS], ['refunds', RefundPage, REFUNDS]] as const) {
    it(`the ${name} page has every section, listed at the top`, () => {
      render(<MemoryRouter><Page /></MemoryRouter>);
      for (const section of sections) {
        expect(screen.getByRole('link', { name: section.title }).getAttribute('href')).toBe(`#${section.id}`);
        expect(screen.getByRole('heading', { level: 2, name: section.title })).toBeTruthy();
      }
    });
  }

  it('links inside the app stay in the app, and the two pages point to each other', () => {
    render(<MemoryRouter><TermsPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Refund policy' }).getAttribute('href')).toBe('/refunds');
    expect(screen.getByRole('link', { name: 'Refund policy' }).getAttribute('target')).toBeNull();
    cleanup();
    render(<MemoryRouter><RefundPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Terms of use' }).getAttribute('href')).toBe('/terms');
    expect(screen.getByRole('link', { name: 'Help and support' }).getAttribute('href')).toBe('/support');
  });

  it('the refund policy promises no time limit and a full refund only (user decision 2026-12-20)', () => {
    render(<MemoryRouter><RefundPage /></MemoryRouter>);
    const text = document.body.textContent ?? '';
    expect(text).toContain('An administrator reads each request and decides.');
    expect(text).toContain('There is no fixed time limit');
    expect(text).toContain('not used yet, counted in whole days'); // ch.170: the unused part, not always all of it
    expect(text).not.toMatch(/within \d+ days/);
  });
});
