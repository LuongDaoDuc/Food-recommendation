import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { t } from '../i18n';
import { TopicBody } from '../info';
import { citedSources, DISCLAIMER, SOURCES, TOPICS } from '../methods';
import { PageTitle } from '../pageTitle';
import { BackToContents } from '../ui';

/**
 * Every formula behind the health numbers, with its limits and sources (ch.97).
 * Public: the ⓘ panels link here (#topic) and so does the footer.
 */
export function MethodsPage() {
  const { hash } = useLocation();
  // The page is loaded on demand, so the browser cannot scroll to #topic by itself.
  useEffect(() => {
    if (hash) document.getElementById(decodeURIComponent(hash.slice(1)))?.scrollIntoView();
  }, [hash]);
  return (
    <section className="methods">
      <PageTitle>{t('How the numbers are calculated')}</PageTitle>
      <p className="lede">
        {t('Your calorie and nutrient targets come from your body metrics, activity level and goal, using the published formulas and recommendations below. Our own choices and the limits of each number are marked.')}
      </p>
      <p className="warn">{t(DISCLAIMER)}</p>
      <nav aria-label={t('Contents')} className="methods-toc" id="contents">
        <ul>
          {TOPICS.map((topic) => <li key={topic.id}><a href={`#${topic.id}`}>{t(topic.title)}</a></li>)}
        </ul>
      </nav>
      <BackToContents target="contents" />
      {TOPICS.map((topic) => (
        <article key={topic.id} id={topic.id} className="card method">
          <h2>{t(topic.title)}</h2>
          <TopicBody topic={topic} />
        </article>
      ))}
      <h2 id="references">{t('References')}</h2>
      <ol className="sources">
        {citedSources().map((id) => (
          <li key={id}><a href={SOURCES[id].url} target="_blank" rel="noreferrer">{SOURCES[id].cite}</a></li>
        ))}
      </ol>
      <p className="muted small">
        {t('Recipe data: Food.com, from Kaggle datasets. Nutrients of a recipe are estimates from that data.')}
      </p>
    </section>
  );
}
