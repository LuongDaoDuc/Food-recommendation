import { NavLink } from 'react-router';
import { useAuth } from './auth/AuthProvider';
import { t } from './i18n';

/** Ch.124: the recipe pages of an account, on one line. Others only have the search, so they see nothing. */
export function RecipeSections() {
  const { role } = useAuth();
  if (role !== 'user' && role !== 'admin') return null;
  return (
    <nav className="sections" aria-label={t('Recipe pages')}>
      <NavLink to="/recipes" end>{t('Find recipes')}</NavLink>
      <NavLink to="/recipes/saved">{t('Saved')}</NavLink>
      <NavLink to="/recipes/rated">{t('Rated')}</NavLink>
      <NavLink to="/recipes/not-suggested">{t('Not suggested')}</NavLink>
    </nav>
  );
}
