import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';

export interface PrivacySection {
  id: string;
  title: string;
  text?: string[];
  rows?: Array<[string, string]>;
  links?: Array<[string, string]>;
}

/**
 * Ch.130. Every sentence describes what the code does today; change it together
 * with the code: retention in Backend src/auth/*-cleanup.service.ts, browser
 * storage in src/api/client.ts and src/i18n.tsx, translation in
 * Backend src/translation, counts in Backend src/admin/small-groups.ts.
 */
export const SECTIONS: PrivacySection[] = [
  {
    id: 'stored',
    title: 'What is stored',
    rows: [
      ['Account', 'Your email address, your password as a one-way hash, and when you registered and last signed in.'],
      ['Health data', 'Your sex, age, height, weight, activity level, goal and health conditions, and what is calculated from them, such as your BMI and calorie target. This is sensitive personal data.'],
      ['Food preferences', 'Diet, cuisines, ingredients you like or avoid, cooking time, and your blood type if you choose to enter it.'],
      ['Meal plans and recipes', 'Your meal plans, ratings, saved and blocked recipes, names and notes, and whether a plan suited you.'],
      ['Reports and questions', 'Problems you report with recipes, questions you send to the administrators with their answers, and notifications about them, with which announcements you have read.'],
      ['Devices and activity', 'For each sign-in, the browser and system name and the time. Security events, such as a password change or a view of your health data.'],
      ['Trial without an account', 'The meal plans and food preferences of the trial, without your name or email address. A plan keeps the targets, health conditions and preferences it was made for, but not your height and weight.'],
    ],
  },
  {
    id: 'use',
    title: 'What it is used for',
    text: [
      'Health data and preferences are used to calculate your targets and to choose dishes and meal plans that suit you. Ratings and blocked recipes also shape your suggestions.',
      'Your email address is used to sign in, to confirm your account and to reset your password. There is no advertising, and your data is not sold.',
    ],
  },
  {
    id: 'who',
    title: 'Who can see it',
    text: [
      'Administrators see your email address, the state of your account and its security events. They can view your health data only if you turn on sharing on the Account page. You can turn it off at any time, and you can see who looked, when and why.',
      'Administrators read recipe reports and support questions, but not who sent them: only whether it came from an account or a trial.',
      'Administrators also see counts over all accounts, such as how many people have a BMI in the normal range or how many plans suited their owners. These counts have no names, and groups of fewer than 5 people are hidden. Your account is part of them.',
    ],
  },
  {
    id: 'others',
    title: 'Other services',
    rows: [
      ['Email', 'Confirmation and password emails, and the answer to a question sent without an account, go through an email provider, which receives your address.'],
      ['Recipe photos', 'Many recipe photos load from the servers of Food.com. Those servers then receive your IP address, but not the address of the page you are on.'],
      ['Translation', 'In Vietnamese, the text of a recipe is sent to DeepL. Nothing about you is sent.'],
    ],
  },
  {
    id: 'kept',
    title: 'How long it is kept',
    rows: [
      ['Your account and everything in it', 'Until you delete the account. It is then deleted at once.'],
      ['Sign-in sessions', 'They end after 7 days at most, and are deleted 30 days after they ended.'],
      ['Security events', '180 days. If you delete your account, they stay for that time without a link to you.'],
      ['Trial without an account', 'The trial lasts 3 days. Its data is deleted 7 days later, or at once when you end the trial.'],
      ['Questions sent during a trial', 'The email address is kept only until the answer is sent or the question is closed. The answer email leaves the sending queue once delivered, or after 7 days if it cannot be. The question itself stays after the trial ends, without your address.'],
      ['IP addresses', 'To limit repeated requests, a hash of your IP address is kept for a little over an hour at most. The address itself is not stored.'],
    ],
  },
  {
    id: 'browser',
    title: 'In your browser',
    text: [
      'One cookie keeps you signed in. The browser also remembers your language, the key of your trial, and whether you closed the getting-started list. There are no cookies for advertising or for measuring visits.',
    ],
  },
  {
    id: 'rights',
    title: 'Your choices',
    rows: [
      ['See and correct', 'Your health data and preferences are on the Profile page.'],
      ['Get a copy', 'Download your data on the Account page.'],
      ['Agree or withdraw', 'Turn sharing with administrators on or off on the Account page.'],
      ['Delete', 'Delete your account and its data on the Account page, or a single meal plan on its own page.'],
    ],
  },
  {
    id: 'law',
    title: 'The law',
    text: [
      'Article 4 of the Personal Data Protection Law of Viet Nam (91/2025/QH15) gives you the right to know how your data is processed, to agree or refuse, to withdraw your agreement, to view and correct your data, and to ask for it to be provided or deleted. Article 4 of Decree 356/2025/NĐ-CP lists health status as sensitive personal data.',
      'This app is a graduation project. This page describes what the app does, and no lawyer has checked it.',
    ],
    links: [
      ['State Bank of Vietnam: the law and its Article 4 (in Vietnamese)', 'https://sbv.gov.vn/en/w/tri%E1%BB%83n-khai-thi-h%C3%A0nh-lu%E1%BA%ADt-b%E1%BA%A3o-v%E1%BB%87-d%E1%BB%AF-li%E1%BB%87u-c%C3%A1-nh%C3%A2n-1'],
      ['Decree 356/2025/NĐ-CP (in Vietnamese)', 'https://hethongphapluat.com/nghi-dinh-356-2025-nd-cp-huong-dan-luat-bao-ve-du-lieu-ca-nhan.html'],
    ],
  },
];

/** Ch.147: the contents list and the sections; also used by the Terms and Refund pages. */
export function PolicySections({ sections }: { sections: PrivacySection[] }) {
  const { hash } = useLocation();
  // The page is loaded on demand, so the browser cannot scroll to #section by itself.
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);
  return (
    <>
      <nav aria-label={t('Contents')} className="methods-toc">
        <ul>{sections.map((section) => <li key={section.id}><a href={`#${section.id}`}>{t(section.title)}</a></li>)}</ul>
      </nav>
      {sections.map((section) => (
        <article key={section.id} id={section.id} className="card method">
          <h2>{t(section.title)}</h2>
          {section.text?.map((line) => <p key={line}>{t(line)}</p>)}
          {section.rows && (
            <dl className="facts">
              {section.rows.map(([name, text]) => <div key={name}><dt>{t(name)}</dt><dd>{t(text)}</dd></div>)}
            </dl>
          )}
          {section.links && (
            <ul className="sources">
              {section.links.map(([name, url]) => (
                <li key={url}>{url.startsWith('/')
                  ? <Link to={url}>{t(name)}</Link>
                  : <a href={url} target="_blank" rel="noreferrer">{t(name)}</a>}</li>
              ))}
            </ul>
          )}
        </article>
      ))}
    </>
  );
}

export function PrivacyPage() {
  return (
    <section className="methods privacy">
      <PageTitle>{t('Your data and privacy')}</PageTitle>
      <p className="lede">
        {t('What this app stores about you, what it is used for, who can see it, and how to get a copy or delete it.')}
      </p>
      <PolicySections sections={SECTIONS} />
      <p><Link to="/account">{t('Go to your account')}</Link></p>
    </section>
  );
}
