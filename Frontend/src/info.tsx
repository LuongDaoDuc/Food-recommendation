import { useId, useState } from 'react';
import { t } from './i18n';
import { SOURCES, TOPIC, Topic, TopicId } from './methods';

/** "i" in a circle; drawn, so the label's text stays the same for tests and screen readers. */
function InfoIcon() {
  return (
    <svg className="info-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <rect x="7.25" y="7" width="1.5" height="5" fill="currentColor" />
      <circle cx="8" cy="4.75" r="1" fill="currentColor" />
    </svg>
  );
}

/** The ⓘ button next to a number; the panel it opens is rendered by the caller (InfoPanel). */
export function InfoButton({ topic, open, controls, onToggle }: {
  topic: TopicId; open: boolean; controls: string; onToggle: () => void;
}) {
  return (
    <button type="button" className="info-button" aria-expanded={open} aria-controls={open ? controls : undefined}
      aria-label={t('How is this calculated? {topic}', { topic: t(TOPIC[topic].title) })}
      title={t('How is this calculated?')} onClick={onToggle} data-info={topic}>
      <InfoIcon />
    </button>
  );
}

/** The text of one topic: formula, the person's own numbers, explanation, limits and sources. */
export function TopicBody({ topic, worked }: { topic: Topic; worked?: string }) {
  const vars = topic.vars?.();
  return (
    <>
      <p className="formula">{t(topic.formula)}</p>
      {worked && <p className="worked"><b>{t('With your numbers:')}</b> <span>{worked}</span></p>}
      {topic.text.map((text) => <p key={text}>{t(text, vars)}</p>)}
      {topic.limits.map((text) => <p key={text} className="limits"><b>{t('Limits:')}</b> {t(text)}</p>)}
      {topic.sources.length > 0 && (
        <>
          <p className="sources-title">{t('Sources')}</p>
          <ul className="sources">
            {topic.sources.map((id) => (
              <li key={id}><a href={SOURCES[id].url} target="_blank" rel="noreferrer">{SOURCES[id].cite}</a></li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function InfoPanel({ topic, id, worked, onClose }: {
  topic: TopicId; id: string; worked?: string; onClose: () => void;
}) {
  const data = TOPIC[topic];
  return (
    <div className="info-panel" id={id} role="region" aria-label={t(data.title)} data-info-panel={topic}>
      <div className="info-head">
        <h4>{t(data.title)}</h4>
        <button type="button" className="link small" onClick={onClose}>{t('Close')}</button>
      </div>
      <TopicBody topic={data} worked={worked} />
      {/* A new tab: the page with the ⓘ may hold a form that is not saved yet. */}
      <p className="small"><a href={`/methods#${topic}`} target="_blank" rel="noopener">{t('All formulas and sources')}</a></p>
    </div>
  );
}

/** A labelled ⓘ link that opens its panel just below it, for places without a number grid. */
export function InfoToggle({ topic, label: text }: { topic: TopicId; label: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="info-toggle">
      <button type="button" className="link small" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)} data-info={topic}>
        <InfoIcon /> {text}
      </button>
      {open && <InfoPanel topic={topic} id={id} onClose={() => setOpen(false)} />}
    </div>
  );
}
