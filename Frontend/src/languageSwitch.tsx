import { Lang, setLang, t, useLang } from './i18n';

/** United Kingdom flag (user choice for English, ch.95). Drawn, not an emoji (ch.56). */
function FlagUK() {
  return (
    <svg className="flag" viewBox="0 0 60 30" aria-hidden="true">
      <clipPath id="flag-uk-clip"><path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" /></clipPath>
      <path d="M0,0 v30 h60 v-30 z" fill="#012169" />
      <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" strokeWidth="6" />
      <path d="M0,0 L60,30 M60,0 L0,30" clipPath="url(#flag-uk-clip)" stroke="#C8102E" strokeWidth="4" />
      <path d="M30,0 v30 M0,15 h60" stroke="#fff" strokeWidth="10" />
      <path d="M30,0 v30 M0,15 h60" stroke="#C8102E" strokeWidth="6" />
    </svg>
  );
}

/** Viet Nam flag. */
function FlagVN() {
  return (
    <svg className="flag" viewBox="0 0 30 20" aria-hidden="true">
      <rect width="30" height="20" fill="#DA251D" />
      <polygon fill="#FFFF00"
        points="15,4 16.18,7.64 20,7.64 16.91,9.88 18.09,13.52 15,11.27 11.91,13.52 13.09,9.88 10,7.64 13.82,7.64" />
    </svg>
  );
}

/** Each language is named in itself, so a reader who cannot read the other one still finds theirs. */
const OPTIONS: Array<{ lang: Lang; name: string; short: string; Flag: () => React.JSX.Element }> = [
  { lang: 'en', name: 'English', short: 'EN', Flag: FlagUK },
  { lang: 'vi', name: 'Tiếng Việt', short: 'VI', Flag: FlagVN },
];

export function LanguageSwitch() {
  const lang = useLang();
  return (
    <div className="lang-switch" role="group" aria-label={t('Language')}>
      {OPTIONS.map(({ lang: option, name, short, Flag }) => (
        <button key={option} type="button" lang={option} aria-pressed={lang === option} title={name}
          onClick={() => setLang(option)}>
          <Flag />
          <span aria-hidden="true">{short}</span>
          <span className="visually-hidden">{name}</span>
        </button>
      ))}
    </div>
  );
}
