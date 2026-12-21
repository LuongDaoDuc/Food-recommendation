import { Fragment, ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { Link, Navigate, NavLink, NavLinkProps, Outlet, Route, Routes, useLocation } from 'react-router';
import { AccountMenu, AccountMenuLink } from './accountMenu';
import { ADMIN_GROUPS, adminGroupOf } from './pages/AdminMoneyNav';
import { Role, useAuth } from './auth/AuthProvider';
import { t, useLang } from './i18n';
import { LanguageSwitch } from './languageSwitch';
import { NotificationBell } from './notificationBell';
import { ChunkErrorBoundary, page } from './lazy';
import { useSubscription } from './premium';
import { PageTitle, useFocusOnNavigation } from './pageTitle';
import { GuestBanner } from './pages/GuestBanner';
import { HomePage } from './pages/HomePage';
import { errorText } from './ui';

// Home (the landing page) and the layout stay in the entry chunk; every other
// page is a separate chunk loaded when its route is first rendered (ch.41).
// Guarded pages render inside RequireRole, so their chunk is only requested
// once the role check passes: an anonymous visitor never downloads Admin code.
// The scripts/bundle-report.mjs regex reads these `const X = page(() => import('./…'), …)` lines.
const LoginPage = page(() => import('./pages/AuthPages'), 'LoginPage');
const RegisterPage = page(() => import('./pages/AuthPages'), 'RegisterPage');
const VerifyEmailPage = page(() => import('./pages/AuthPages'), 'VerifyEmailPage');
const ForgotPasswordPage = page(() => import('./pages/AuthPages'), 'ForgotPasswordPage');
const ResetPasswordPage = page(() => import('./pages/AuthPages'), 'ResetPasswordPage');
const RecipesPage = page(() => import('./pages/RecipesPage'), 'RecipesPage');
const RecipeDetailPage = page(() => import('./pages/RecipesPage'), 'RecipeDetailPage');
const RecommendationsPage = page(() => import('./pages/RecommendationsPage'), 'RecommendationsPage');
const MealPlansPage = page(() => import('./pages/MealPlansPage'), 'MealPlansPage');
const MealPlanDetailPage = page(() => import('./pages/MealPlansPage'), 'MealPlanDetailPage');
const SharedPlanPage = page(() => import('./pages/MealPlansPage'), 'SharedPlanPage');
const ProfilePage = page(() => import('./pages/ProfilePage'), 'ProfilePage');
const AccountPage = page(() => import('./pages/AccountPage'), 'AccountPage');
const AdminPage = page(() => import('./pages/AdminPage'), 'AdminPage');
const AdminUserPage = page(() => import('./pages/AdminPage'), 'AdminUserPage');
const SavedRecipesPage = page(() => import('./pages/MyRecipesPage'), 'SavedRecipesPage');
const RatedRecipesPage = page(() => import('./pages/MyRecipesPage'), 'RatedRecipesPage');
const BlockedRecipesPage = page(() => import('./pages/MyRecipesPage'), 'BlockedRecipesPage');
const ConditionsPage = page(() => import('./pages/ConditionsPage'), 'ConditionsPage');
const PrivacyPage = page(() => import('./pages/PrivacyPage'), 'PrivacyPage');
const TermsPage = page(() => import('./pages/LegalPages'), 'TermsPage');
const RefundPage = page(() => import('./pages/LegalPages'), 'RefundPage');
const AdminHealthPage = page(() => import('./pages/AdminHealth'), 'AdminHealthPage');
const AdminFeedbackPage = page(() => import('./pages/AdminFeedback'), 'AdminFeedbackPage');
const AdminActivityPage = page(() => import('./pages/AdminActivity'), 'AdminActivityPage');
const MethodsPage = page(() => import('./pages/MethodsPage'), 'MethodsPage');
const AdminReportsPage = page(() => import('./pages/AdminReports'), 'AdminReportsPage');
const MyReportsPage = page(() => import('./pages/MyReportsPage'), 'MyReportsPage');
const SupportPage = page(() => import('./pages/SupportPage'), 'SupportPage');
const SupportTicketPage = page(() => import('./pages/SupportPage'), 'SupportTicketPage');
const AdminSupportPage = page(() => import('./pages/AdminSupport'), 'AdminSupportPage');
const AdminSupportTicketPage = page(() => import('./pages/AdminSupport'), 'AdminSupportTicketPage');
const NotificationsPage = page(() => import('./pages/NotificationsPage'), 'NotificationsPage');
const AdminAnnouncementsPage = page(() => import('./pages/AdminAnnouncements'), 'AdminAnnouncementsPage');
const AdminPlansPage = page(() => import('./pages/AdminPlans'), 'AdminPlansPage');
const PaymentResultPage = page(() => import('./pages/PaymentResult'), 'PaymentResultPage');
const OffersPage = page(() => import('./pages/OffersPage'), 'OffersPage');
const AdminSponsoredPage = page(() => import('./pages/AdminSponsored'), 'AdminSponsoredPage');
const AdminRevenuePage = page(() => import('./pages/AdminRevenue'), 'AdminRevenuePage');
const PricingPage = page(() => import('./pages/PricingPage'), 'PricingPage');

/** Nav link that starts downloading its page chunk on hover/focus/touch. */
function Nav({ preload, ...props }: NavLinkProps & { preload?: () => Promise<unknown> }) {
  // A failed prefetch is ignored here; rendering the page retries and shows the error.
  const warm = preload ? () => void preload().catch(() => {}) : undefined;
  return <NavLink {...props} onMouseEnter={warm} onFocus={warm} onTouchStart={warm} />;
}

/**
 * Which roles may open a page. An Admin only administers: the pages of users
 * and guests (recommendations, meal plans, profile…) send them to /admin.
 */
function RequireRole({ allow, children }: { allow: Role[]; children: ReactNode }) {
  const { ready, role, checkError } = useAuth();
  const location = useLocation();
  if (!ready) return <p className="muted">{t('Checking your session…')}</p>;
  if (allow.includes(role)) return <>{children}</>;
  if (role === 'admin') return <Navigate to="/admin" replace />;
  // Not known to be signed out: do not send them to /login (see SessionNotices).
  if (checkError) return <p className="muted">{t('This page opens once your session has been checked.')}</p>;
  const from = location.pathname + location.search;
  if (role === 'anonymous') return <Navigate to="/login" replace state={{ from }} />;
  if (role === 'guest') {
    return (
      <p>
        {t('This page needs an account.')} <Link to="/login" state={{ from }}>{t('Sign in')}</Link> {t('or')}{' '}
        <Link to="/register">{t('create an account')}</Link>.
      </p>
    );
  }
  return <p className="error">{t('You do not have permission to open this page.')}</p>;
}

const END_TRIAL_QUESTION = 'End your trial? Your trial meal plans will be permanently deleted.';

/** Messages about the session itself, above every page. */
function SessionNotices() {
  const { checkError, checkSession, switchedTo, dismissSwitch } = useAuth();
  const [checking, setChecking] = useState(false);
  const retry = async () => {
    setChecking(true);
    await checkSession();
    setChecking(false);
  };
  return (
    <>
      {Boolean(checkError) && (
        <div className="banner warn" role="alert">
          {t('We could not check whether you are signed in.')} {errorText(checkError)}{' '}
          <button type="button" className="link" disabled={checking} onClick={() => void retry()}>{t('Check again')}</button>
        </div>
      )}
      {switchedTo && (
        <div className="banner warn" role="alert">
          {t('The account was changed in another tab. You are now signed in as {email}. Changes you had not saved for the previous account were discarded.', { email: switchedTo })}{' '}
          <button type="button" className="link" onClick={dismissSwitch}>{t('Dismiss')}</button>
        </div>
      )}
    </>
  );
}

function Layout() {
  const { role, user, logout, endGuest, pageKey } = useAuth();
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  useEffect(() => setLeaveError(null), [role, user?.email]);
  const leave = async (action: () => Promise<void>, failed: string) => {
    setLeaving(true);
    setLeaveError(null);
    try {
      await action();
    } catch (error) {
      setLeaveError(`${t(failed)} ${errorText(error)}`);
    } finally {
      setLeaving(false);
    }
  };
  const signOut = () => leave(logout, 'Sign-out failed. You are still signed in on this browser.');
  const endTrial = async () => {
    if (confirm(t(END_TRIAL_QUESTION))) await leave(endGuest, 'Your trial was not ended.');
  };
  const { pathname } = useLocation();
  const main = useRef<HTMLElement>(null);
  const warm = (load: () => Promise<unknown>) => () => void load().catch(() => {});
  // Ch.140: visitors, Guests and Free accounts see Pricing; Premium and Admin do not.
  const tier = useSubscription(role === 'user').data?.tier;
  const showPricing = role === 'anonymous' || role === 'guest' || (role === 'user' && tier === 'free');
  const menuLinks: AccountMenuLink[] = role === 'admin'
    ? [{ to: '/account', text: t('Account'), preload: warm(AccountPage.preload) }]
    : [
      { to: '/profile', text: t('Profile'), preload: warm(ProfilePage.preload) },
      { to: '/account', text: t('Account'), preload: warm(AccountPage.preload) },
      { to: '/recipes/saved', text: t('Saved recipes'), preload: warm(SavedRecipesPage.preload) },
      { to: '/support', text: t('Help and support'), preload: warm(SupportPage.preload) },
      ...(tier === 'free' ? [{ to: '/pricing', text: t('Upgrade to Premium'), preload: warm(PricingPage.preload), highlight: true }] : []),
      // Ch.145: the Offers page is a Premium perk.
      ...(tier === 'premium' ? [{ to: '/offers', text: t('Offers from sponsors'), preload: warm(OffersPage.preload) }] : []),
    ];
  useFocusOnNavigation(main);
  return (
    <>
      {/* Ch.148: keyboard users skip the menu; hidden until it has focus. */}
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>
        {t('Skip to content')}
      </a>
      <header className="topbar">
        <NavLink to="/" className="brand">
          {/* A nutrition-label panel: heavy rule under the title, then rows. */}
          <svg className="brand-mark" viewBox="0 0 26 26" aria-hidden="true">
            <rect x="1.5" y="1.5" width="23" height="23" rx="3" fill="#fff" stroke="#1a1f1c" strokeWidth="2" />
            <rect x="5.5" y="6" width="15" height="3.2" fill="#1a1f1c" />
            <rect x="5.5" y="12" width="15" height="1.4" fill="#1a1f1c" />
            <rect x="5.5" y="15.6" width="10" height="1.4" fill="#23704a" />
            <rect x="5.5" y="19.2" width="12.5" height="1.4" fill="#1a1f1c" />
          </svg>
          <span className="brand-name">{t('Food Recommender')}</span>
        </NavLink>
        {role === 'admin' ? (
          <nav aria-label={t('Admin')}>
            {/* Ch.145: one link per group; the group of the open page is marked (adminGroupOf). */}
            {([
              ['overview', '/admin', AdminPage.preload],
              ['operations', '/admin/reports', AdminReportsPage.preload],
              ['insights', '/admin/health', AdminHealthPage.preload],
              ['money', '/admin/revenue', AdminRevenuePage.preload],
            ] as const).map(([group, to, preload]) => (
              <Link key={group} to={to} className={adminGroupOf(pathname) === group ? 'active' : undefined}
                aria-current={adminGroupOf(pathname) === group ? 'page' : undefined}
                onMouseEnter={warm(preload)} onFocus={warm(preload)} onTouchStart={warm(preload)}>
                {t(ADMIN_GROUPS[group].name)}
              </Link>
            ))}
          </nav>
        ) : (
          <nav>
            {role !== 'anonymous' && <Nav to="/recommendations" preload={RecommendationsPage.preload}>{t('Recommendations')}</Nav>}
            {role !== 'anonymous' && <Nav to="/meal-plans" preload={MealPlansPage.preload}>{t('Meal plans')}</Nav>}
            <Nav to="/recipes" preload={RecipesPage.preload}>{t('Recipes')}</Nav>
            {/* Ch.147: on a phone a Free account reaches Pricing from the account menu ("Upgrade to Premium"), so the
                bar keeps one row of links instead of putting Pricing alone on a second row. */}
            {showPricing && <Nav to="/pricing" preload={PricingPage.preload} className={role === 'user' ? 'nav-pricing-user' : undefined}>{t('Pricing')}</Nav>}
            {/* Ch.162 (user request): the Premium perk gets its own link where Free accounts see Pricing; on a phone it stays
                in the account menu, like Pricing, so the bar keeps one row. */}
            {role === 'user' && tier === 'premium' && <Nav to="/offers" preload={OffersPage.preload} className="nav-offers" data-nav-offers>{t('Offers')}</Nav>}
          </nav>
        )}
        <div className="who">
          {user ? (
            <>
              {/* For screen readers; the e-mail is shown in the account menu and on the Account page. */}
              <span className="visually-hidden">{t('Signed in as {email}.', { email: user.email })}</span>
              {/* Notices are for accounts that use the app; an Admin writes them. */}
              {role !== 'admin' && <NotificationBell onPreload={() => void NotificationsPage.preload().catch(() => {})} />}
              <AccountMenu email={user.email} role={role} links={menuLinks} busy={leaving} onSignOut={() => void signOut()} />
            </>
          ) : role === 'guest' ? (
            <>
              <span className="badge">{t('Guest')}</span>
              <NavLink to="/login">{t('Sign in')}</NavLink>
              <button type="button" disabled={leaving} onClick={() => void endTrial()}>{t('End trial')}</button>
            </>
          ) : (
            <>
              <NavLink to="/login">{t('Sign in')}</NavLink>
              <NavLink to="/register">{t('Register')}</NavLink>
            </>
          )}
        </div>
        <LanguageSwitch />
      </header>
      <SessionNotices />
      {leaveError && <div className="banner warn" role="alert">{leaveError}</div>}
      {role === 'guest' && <GuestBanner />}
      <main id="main" ref={main} tabIndex={-1}>
        {/* Reset on navigation: a failed chunk on one page does not stick to the next. */}
        <ChunkErrorBoundary resetKey={pathname}>
          <Suspense fallback={<p className="muted" role="status">{t('Loading page…')}</p>}>
            <Fragment key={pageKey}><Outlet /></Fragment>
          </Suspense>
        </ChunkErrorBoundary>
      </main>
      <footer className="site-footer">
        <p>
          {/* Ch.148 (round 2): the advice to people who eat by the plans is not shown to an Admin. */}
          {role !== 'admin' && <>{t('Estimates for healthy adults aged 18–45, not medical advice.')}{' '}</>}
          <Link to="/methods" onMouseEnter={() => void MethodsPage.preload().catch(() => {})}>
            {t('How the numbers are calculated')}</Link>
          {role !== 'admin' && (
            <Link to="/conditions" onMouseEnter={() => void ConditionsPage.preload().catch(() => {})}>
              {t('Eating with a health condition')}</Link>
          )}
          <Link to="/privacy" onMouseEnter={() => void PrivacyPage.preload().catch(() => {})}>
            {t('Your data and privacy')}</Link>
          {/* Ch.147 */}
          <Link to="/terms" onMouseEnter={() => void TermsPage.preload().catch(() => {})}>{t('Terms of use')}</Link>
          {role !== 'admin' && (
            <Link to="/refunds" onMouseEnter={() => void RefundPage.preload().catch(() => {})}>{t('Refund policy')}</Link>
          )}
          {role !== 'admin' && (
            <Link to="/support" onMouseEnter={() => void SupportPage.preload().catch(() => {})}>
              {t('Help and support')}</Link>
          )}
        </p>
      </footer>
    </>
  );
}

const ANY_SESSION: Role[] = ['guest', 'user'];

export function App() {
  // Every page reads t() while rendering: a new language re-renders the tree.
  useLang();
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<HomePage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="register" element={<RegisterPage />} />
        <Route path="verify-email" element={<VerifyEmailPage />} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route path="recipes" element={<RecipesPage />} />
        <Route path="recipes/:id" element={<RecipeDetailPage />} />
        <Route path="recipes/saved" element={<RequireRole allow={['user']}><SavedRecipesPage /></RequireRole>} />
        <Route path="recipes/rated" element={<RequireRole allow={['user']}><RatedRecipesPage /></RequireRole>} />
        <Route path="recipes/not-suggested" element={<RequireRole allow={['user']}><BlockedRecipesPage /></RequireRole>} />
        <Route path="methods" element={<MethodsPage />} />
        <Route path="privacy" element={<PrivacyPage />} />
        <Route path="terms" element={<TermsPage />} />
        <Route path="refunds" element={<RefundPage />} />
        <Route path="pricing" element={<RequireRole allow={['anonymous', 'guest', 'user']}><PricingPage /></RequireRole>} />
        <Route path="conditions" element={<ConditionsPage />} />
        <Route path="recommendations" element={<RequireRole allow={ANY_SESSION}><RecommendationsPage /></RequireRole>} />
        <Route path="meal-plans" element={<RequireRole allow={ANY_SESSION}><MealPlansPage /></RequireRole>} />
        <Route path="meal-plans/:id" element={<RequireRole allow={ANY_SESSION}><MealPlanDetailPage /></RequireRole>} />
        <Route path="shared/:token" element={<SharedPlanPage />} />
        <Route path="reports" element={<RequireRole allow={ANY_SESSION}><MyReportsPage /></RequireRole>} />
        <Route path="support" element={<RequireRole allow={ANY_SESSION}><SupportPage /></RequireRole>} />
        <Route path="support/:id" element={<RequireRole allow={ANY_SESSION}><SupportTicketPage /></RequireRole>} />
        <Route path="profile" element={<RequireRole allow={['user']}><ProfilePage /></RequireRole>} />
        <Route path="account" element={<RequireRole allow={['user', 'admin']}><AccountPage /></RequireRole>} />
        <Route path="account/payment-result" element={<RequireRole allow={['user']}><PaymentResultPage /></RequireRole>} />
        <Route path="offers" element={<RequireRole allow={['user']}><OffersPage /></RequireRole>} />
        <Route path="notifications" element={<RequireRole allow={['user']}><NotificationsPage /></RequireRole>} />
        <Route path="admin/announcements" element={<RequireRole allow={['admin']}><AdminAnnouncementsPage /></RequireRole>} />
        <Route path="admin" element={<RequireRole allow={['admin']}><AdminPage /></RequireRole>} />
        <Route path="admin/reports" element={<RequireRole allow={['admin']}><AdminReportsPage /></RequireRole>} />
        <Route path="admin/support" element={<RequireRole allow={['admin']}><AdminSupportPage /></RequireRole>} />
        <Route path="admin/support/:id" element={<RequireRole allow={['admin']}><AdminSupportTicketPage /></RequireRole>} />
        <Route path="admin/health" element={<RequireRole allow={['admin']}><AdminHealthPage /></RequireRole>} />
        <Route path="admin/plan-feedback" element={<RequireRole allow={['admin']}><AdminFeedbackPage /></RequireRole>} />
        <Route path="admin/activity" element={<RequireRole allow={['admin']}><AdminActivityPage /></RequireRole>} />
        <Route path="admin/plans" element={<RequireRole allow={['admin']}><AdminPlansPage /></RequireRole>} />
        <Route path="admin/sponsored" element={<RequireRole allow={['admin']}><AdminSponsoredPage /></RequireRole>} />
        <Route path="admin/revenue" element={<RequireRole allow={['admin']}><AdminRevenuePage /></RequireRole>} />
        <Route path="admin/users/:id" element={<RequireRole allow={['admin']}><AdminUserPage /></RequireRole>} />
        <Route path="*" element={
          <section>
            <PageTitle>{t('Page not found')}</PageTitle>
            <p>{t('This address does not match any page.')} <NavLink to="/recipes">{t('Search recipes')}</NavLink>{' '}
              {t('or go to the')} <NavLink to="/">{t('home page')}</NavLink>.</p>
          </section>
        } />
      </Route>
    </Routes>
  );
}
