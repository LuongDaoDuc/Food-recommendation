import { useEffect } from 'react';
import { Link, useLocation } from 'react-router';
import { ConditionBox, ConditionEffect, CONDITIONS, generalNotes, NOT_MEDICAL } from '../conditions';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { BackToContents, label } from '../ui';

const GROUPS: Array<{ effect: ConditionEffect; title: string; text: string }> = [
  { effect: 'targets', title: 'Plans use stricter targets', text: 'When you choose one of these, every day of a new meal plan is checked against other limits. Some foods are left out too.' },
  { effect: 'dishes', title: 'Plans choose dishes differently', text: 'Your targets stay the same. Plans prefer some dishes, or leave some out.' },
  { effect: 'blocked', title: 'No meal plan is made', text: 'The app does not make a plan for this. Please ask your doctor.' },
];

/**
 * Ch.126 (U18): the notes of the conditions to read without choosing one.
 * Public. The same data as the profile and the plans (conditions.tsx), no text of its own about food.
 */
export function ConditionsPage() {
  const { hash } = useLocation();
  // The page is loaded on demand, so the browser cannot scroll to #condition by itself.
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);
  const all = Object.keys(CONDITIONS);
  return (
    <section className="conditions-page">
      <PageTitle>{t('Eating with a health condition')}</PageTitle>
      <p className="lede">
        {t('For each condition: what our meal plans do, foods the sources advise, and foods to limit. Every box links to its sources.')}
      </p>
      <p className="warn">{t(NOT_MEDICAL)}</p>
      <nav aria-label={t('Contents')} className="conditions-toc" id="contents">
        {GROUPS.map((group) => (
          <div key={group.effect}>
            <p>{t(group.title)}</p>
            <ul>
              {all.filter((id) => CONDITIONS[id].effect === group.effect).map((id) => (
                <li key={id}><a href={`#${id}`}>{label(id)}</a></li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <BackToContents target="contents" />
      {GROUPS.map((group) => (
        <section key={group.effect} className="condition-group">
          <h2>{t(group.title)}</h2>
          <p className="muted">{t(group.text)}</p>
          <div className="condition-notes">
            {all.filter((id) => CONDITIONS[id].effect === group.effect)
              .map((id) => <ConditionBox key={id} condition={id} heading />)}
          </div>
        </section>
      ))}
      <section className="condition-group">
        <h2>{t('About these notes')}</h2>
        {generalNotes(all).map((sentence) => <p key={sentence}>{t(sentence)}</p>)}
        <p>
          <Link to="/profile">{t('Choose your conditions in your profile')}</Link>
        </p>
        <p><Link to="/methods#conditions">{t('How conditions change a plan, with all sources')}</Link></p>
      </section>
    </section>
  );
}
