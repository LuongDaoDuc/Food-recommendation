import { Link } from 'react-router';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { PolicySections, PrivacySection } from './PrivacyPage';

/**
 * Ch.147: Terms of use and Refund policy. Like /privacy, every sentence describes what the code does today; change
 * them together with the code. Numbers that an administrator can change (prices, monthly plans, days) are not
 * written here: the Pricing page reads them from GET /service-plans.
 * Sources in the code: Backend src/subscriptions/subscriptions.ts (Free and Premium), src/payments/payments.ts
 * (15-minute payments), payments.service.ts (a new period starts after the latest one, one code per account;
 * ch.171: at most MAX_PERIODS_AHEAD periods ahead, a refunded payment gives its code back),
 * admin-payments.service.ts (refund through VNPay, once, the period ends at once; ch.170: by default the unused
 * part of the period, payments.ts refundQuote).
 * Refunds (user decision 2026-12-20): an administrator decides each request; no time limit is promised.
 */
export const TERMS: PrivacySection[] = [
  {
    id: 'about',
    title: 'What the app is',
    text: [
      'Food Recommender suggests Food.com recipes and makes meal plans that meet energy and nutrient targets worked out from your body metrics. It is designed for healthy adults aged 18–45.',
      'This app is a graduation project. These terms describe what the app does today, and no lawyer has checked them.',
    ],
  },
  {
    id: 'health',
    title: 'Not medical advice',
    text: [
      'Targets, nutrition values and meal plans are estimates from published formulas and recipe data, and recipe data can contain mistakes. They are not medical advice.',
      'If you have a health condition, ask a doctor or dietitian before you follow a plan.',
    ],
    links: [['How the numbers are calculated', '/methods'], ['Eating with a health condition', '/conditions']],
  },
  {
    id: 'accounts',
    title: 'Your account',
    rows: [
      ['Trial without an account', 'A trial lasts 3 days and makes shorter plans. Its plans and preferences do not move into an account you create later.'],
      ['Account', 'You need an email address you can confirm. Keep your password to yourself.'],
      ['Administrators', 'Administrators can disable an account that is misused, and can hide a recipe that was reported as wrong.'],
      ['Deleting', 'You can delete your account at any time on the Account page, and its data is deleted at once. Deleting an account does not refund a payment, so ask for a refund first.'],
    ],
  },
  {
    id: 'plans',
    title: 'Free and Premium',
    text: [
      'A free account can make a number of meal plans each calendar month. Premium makes longer plans with no monthly limit (the longest ones with the 12-month plan), and new plans avoid the dishes of more of your latest plans. The numbers are on the Pricing page.',
      'A plan counts toward the month when it is made, made again from an old plan, or rebuilt. Swapping one dish does not count, and deleting a plan does not give it back.',
      'Allergy and health-condition filters, safe upper limits and nutrient targets are the same on Free and Premium.',
    ],
    links: [['Plans and prices', '/pricing']],
  },
  {
    id: 'payments',
    title: 'Paying for Premium',
    rows: [
      ['How', 'Through VNPay, from the Account page. One payment buys one period of Premium.'],
      ['No automatic renewal', 'Premium does not renew by itself, and nothing is charged later. Paying again adds a new period after the one you have. You can have at most 2 periods bought ahead that have not started yet.'],
      ['Discount codes', 'A code lowers the price of one payment. Each account can use a code once; a refunded payment gives its code back.'],
      ['Unfinished payments', 'A payment not finished within 15 minutes is shown as expired. If money left your account anyway, press "Check with VNPay" next to the payment on the Account page, or ask support.'],
      ['Test environment', 'This version uses the VNPay test environment, so no real money is taken.'],
    ],
    links: [['Refund policy', '/refunds']],
  },
  {
    id: 'content',
    title: 'Recipes and offers',
    text: [
      'Recipes, their photos and their nutrition come from Food.com and belong to their authors. Not every recipe has been checked; you can report a mistake on the recipe page.',
      'Free accounts see offers from sponsors under their plans; Premium accounts have an Offers page instead, where some coupons are only for the 12-month plan. Sponsored products are never put inside a meal plan.',
    ],
  },
  {
    id: 'changes',
    title: 'Changes',
    text: ['This page describes the current version of the app and changes with it.'],
    links: [['Your data and privacy', '/privacy']],
  },
];

export const REFUNDS: PrivacySection[] = [
  {
    id: 'ask',
    title: 'How to ask',
    text: [
      'Press "Ask for a refund" next to the payment on the Account page, under "Payments". It opens the Help and support form with the order code filled in. The link is there while the period that payment bought is not over; later, write on the Help and support page and give the order code.',
      'Ask before you delete your account: deleting it does not refund a payment.',
    ],
    links: [['Help and support', '/support']],
  },
  {
    id: 'decide',
    title: 'Who decides',
    text: ['An administrator reads each request and decides. There is no fixed time limit or list of reasons, so say why you are asking.'],
  },
  {
    id: 'refund',
    title: 'What a refund does',
    rows: [
      ['Amount refunded', 'The part of the Premium period that payment bought which is not used yet, counted in whole days: a day that has started counts as used. A period bought ahead that has not started yet is refunded in full. The administrator may decide to refund more, never more than you paid.'],
      ['Where the money goes', 'Back through VNPay to the card or account you paid with. How soon it arrives depends on your bank.'],
      ['Premium', 'The period that payment bought ends at once. A period bought with another payment keeps its own dates.'],
      ['Once', 'A payment can be refunded only once.'],
      ['Discount code', 'A code used for that payment is given back, so you can use it again.'],
      ['Meal plans', 'Plans you made stay in your account.'],
    ],
  },
  {
    id: 'unpaid',
    title: 'When nothing was paid',
    text: [
      'A payment shown as failed or expired was not confirmed by VNPay, and no Premium was added. If your bank shows that the money was taken, press "Check with VNPay" next to the payment on the Account page. If it still does not change, ask support with the order code.',
    ],
  },
  {
    id: 'test',
    title: 'In this version',
    text: [
      'Payments use the VNPay test environment, so no real money is taken or returned.',
      'This app is a graduation project. This page describes what the app does, and no lawyer has checked it.',
    ],
    links: [['Terms of use', '/terms']],
  },
];

export function TermsPage() {
  return (
    <section className="methods privacy">
      <PageTitle>{t('Terms of use')}</PageTitle>
      <p className="lede">{t('What the app is for, what an account and Premium include, and how paying works.')}</p>
      <PolicySections sections={TERMS} />
    </section>
  );
}

export function RefundPage() {
  return (
    <section className="methods privacy">
      <PageTitle>{t('Refund policy')}</PageTitle>
      <p className="lede">{t('How to ask for your money back for a Premium payment, and what a refund does.')}</p>
      <PolicySections sections={REFUNDS} />
      <p><Link to="/account#service-plan">{t('Go to your account')}</Link></p>
    </section>
  );
}
