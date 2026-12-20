import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { ADMIN_GROUPS, adminGroupOf, AdminSubNav } from './pages/AdminMoneyNav';

afterEach(cleanup);

describe('chapter 145: Admin pages in four groups', () => {
  it('puts every Admin page in one group; account pages belong to the overview', () => {
    expect(adminGroupOf('/admin')).toBe('overview');
    expect(adminGroupOf('/admin/users/42')).toBe('overview');
    expect(adminGroupOf('/admin/support/abc')).toBe('operations');
    expect(adminGroupOf('/admin/plan-feedback')).toBe('operations');
    expect(adminGroupOf('/admin/activity')).toBe('insights');
    expect(adminGroupOf('/admin/sponsored')).toBe('money');
    const pages = Object.values(ADMIN_GROUPS).flatMap((group) => group.pages.map((page) => page.to));
    expect(new Set(pages).size).toBe(pages.length);
    expect(pages.sort()).toEqual([
      '/admin', '/admin/activity', '/admin/announcements', '/admin/health', '/admin/plan-feedback', '/admin/plans',
      '/admin/reports', '/admin/revenue', '/admin/sponsored', '/admin/support',
    ]);
  });

  it('a page shows the other pages of its group and marks itself', () => {
    render(<MemoryRouter initialEntries={['/admin/health']}><AdminSubNav group="insights" /></MemoryRouter>);
    const nav = within(screen.getByRole('navigation', { name: 'Insights pages' }));
    expect(nav.getAllByRole('link').map((a) => a.textContent)).toEqual(['Health overview', 'Activity over time']);
    expect(nav.getByRole('link', { name: 'Health overview' }).getAttribute('aria-current')).toBe('page');
  });
});
