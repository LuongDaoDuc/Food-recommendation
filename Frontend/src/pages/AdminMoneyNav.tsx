import { Link, NavLink, useLocation } from 'react-router';
import { t } from '../i18n';

/**
 * Ch.145 (UI review): the Admin pages in four groups. The top menu has one link per group and every page of a group
 * shows the others of its group (ch.144 started this for the money pages), so no page is reached only through the
 * Admin page.
 */
export type AdminGroup = 'overview' | 'operations' | 'insights' | 'money';

export const ADMIN_GROUPS: Record<AdminGroup, { name: string; nav: string; pages: Array<{ to: string; text: string }> }> = {
  overview: { name: 'Admin', nav: 'Admin pages', pages: [{ to: '/admin', text: 'Admin' }] },
  operations: {
    name: 'Operations',
    nav: 'Operations pages',
    pages: [
      { to: '/admin/reports', text: 'Recipe reports' },
      { to: '/admin/support', text: 'Support questions' },
      { to: '/admin/announcements', text: 'Announcements' },
      { to: '/admin/plan-feedback', text: 'Meal plan feedback' },
    ],
  },
  insights: {
    name: 'Insights',
    nav: 'Insights pages',
    pages: [
      { to: '/admin/health', text: 'Health overview' },
      { to: '/admin/activity', text: 'Activity over time' },
    ],
  },
  money: {
    name: 'Money',
    nav: 'Money pages',
    pages: [
      { to: '/admin/revenue', text: 'Revenue' },
      { to: '/admin/plans', text: 'Plans and prices' },
      { to: '/admin/sponsored', text: 'Sponsored products' },
    ],
  },
};

/** The group a path belongs to; account pages (/admin/users/…) and /admin are the overview. */
export function adminGroupOf(pathname: string): AdminGroup {
  for (const group of ['operations', 'insights', 'money'] as const) {
    if (ADMIN_GROUPS[group].pages.some((page) => pathname === page.to || pathname.startsWith(`${page.to}/`))) return group;
  }
  return 'overview';
}

/** The other pages of a group, under the page title. */
export function AdminSubNav({ group }: { group: Exclude<AdminGroup, 'overview'> }) {
  const { nav, pages } = ADMIN_GROUPS[group];
  return (
    <nav className="subnav" aria-label={t(nav)}>
      {pages.map((page) => <NavLink key={page.to} to={page.to} end={false}>{t(page.text)}</NavLink>)}
    </nav>
  );
}

export function AdminMoneyNav() {
  return <AdminSubNav group="money" />;
}

/** Ch.148 (round 2): the way back names the group of the top menu the page is in ("Admin › Operations"). */
export function AdminBack() {
  const group = adminGroupOf(useLocation().pathname);
  return (
    <p className="back">
      <Link to="/admin">{t('Admin')}</Link>
      {group !== 'overview' && <span className="muted"> › {t(ADMIN_GROUPS[group].name)}</span>}
    </p>
  );
}
