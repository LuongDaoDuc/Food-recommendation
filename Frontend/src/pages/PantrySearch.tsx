/** Ch.126 (U15): recipes ranked by how much of them is already at hand. */
import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { PantryRecipe, recipeApi } from '../api/endpoints';
import { num, t } from '../i18n';
import { pageFrom, Pager } from '../paging';
import { ErrorBox, Field, splitList } from '../ui';
import { RecipeCard } from './RecipesPage';

/** Must match RecipesByIngredientsQueryDto in the Backend. */
const MAX_TERMS = 15;
const MAX_OFFSET = 10_000;
const PAGE_SIZE = 20;
const MAX_TEXT = 400;

/** What the recipe uses of the reader's ingredients, and what is still missing. */
function Stock({ recipe }: { recipe: PantryRecipe }) {
  const missing = recipe.toBuy.length + recipe.unlistedIngredients;
  return (
    <div className="stock small">
      <p><b>{t('You have:')}</b> <span lang="en">{recipe.atHand.join(', ')}</span></p>
      {missing === 0 ? <p className="stock-complete">{t('Nothing else needed')}</p> : (
        <p>
          <b>{t('Still needed ({n}):', { n: missing })}</b> <span lang="en">{recipe.toBuy.join(', ')}</span>
          {recipe.unlistedIngredients > 0 && ` ${recipe.toBuy.length > 0 ? '+ ' : ''}${t(recipe.unlistedIngredients === 1
            ? '{n} ingredient the data does not name' : '{n} ingredients the data does not name', { n: recipe.unlistedIngredients })}`}
        </p>
      )}
    </div>
  );
}

export function PantrySearch() {
  // In the address like the search by name, so Back from a recipe returns to the same results.
  const [params, setParams] = useSearchParams();
  const have = params.get('have') ?? '';
  const terms = splitList(have).filter((term) => term.length >= 2 && term.length <= 60).slice(0, MAX_TERMS);
  const page = Math.min(pageFrom(params.get('page')), MAX_OFFSET / PAGE_SIZE + 1);
  const [text, setText] = useState(have);
  useEffect(() => setText(have), [have]);
  const query = useQuery({
    queryKey: ['recipes-by-ingredients', terms.join(','), page],
    queryFn: () => recipeApi.byIngredients(terms, (page - 1) * PAGE_SIZE, PAGE_SIZE),
    enabled: terms.length > 0,
    placeholderData: keepPreviousData,
  });
  const go = (next: number, options?: { replace?: boolean }) => {
    setParams(next === 1 ? { by: 'ingredients', have } : { by: 'ingredients', have, page: String(next) }, options);
    window.scrollTo({ top: 0 });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const list = splitList(text);
    setParams(list.length > 0 ? { by: 'ingredients', have: list.join(', ') } : { by: 'ingredients' });
  };
  const tooMany = splitList(text).length > MAX_TERMS;
  const data = terms.length > 0 ? query.data : undefined;
  return (
    <>
      <form className="pantry-form" role="search" onSubmit={submit}>
        <Field label={t('Ingredients you have')}
          hint={t('In English, separated by commas, up to {n}. Water, salt and pepper are taken as at hand.', { n: MAX_TERMS })}>
          <input placeholder={t('For example: chicken, rice, tomato')} maxLength={MAX_TEXT} value={text}
            onChange={(e) => setText(e.target.value)} />
        </Field>
        {tooMany && <p className="warn small">{t('Only the first {n} ingredients are used.', { n: MAX_TERMS })}</p>}
        <button type="submit" className="primary">{t('Find recipes')}</button>
      </form>
      {query.isFetching && <p className="muted" role="status">{t('Searching…')}</p>}
      <ErrorBox error={query.error} />
      {data && data.unknown.length > 0 && (
        <p className="warn">
          {t('No recipe lists: {names}. Check the spelling, or use the English name.', { names: data.unknown.join(', ') })}
        </p>
      )}
      {data && data.total > 0 && (
        <p className="muted" aria-live="polite">
          {terms.length === 1
            ? t('{total} recipes use it. Those with the fewest other ingredients come first.', { total: num(data.total) })
            : data.withAll === 0
              ? t('No recipe uses all {n} ingredients. Those that use the most come first.', { n: terms.length })
              : t(data.withAll === 1
                ? '{all} recipe uses all {n} ingredients. Recipes that use the most come first, then those with the fewest others.'
                : '{all} recipes use all {n} ingredients. Recipes that use the most come first, then those with the fewest others.',
              { all: num(data.withAll), n: terms.length })}
        </p>
      )}
      {data && data.total === 0 && data.unknown.length === 0 && <p className="muted">{t('No recipes match. Try fewer filters or another word.')}</p>}
      {data && data.items.length > 0 && (
        <div className="recipes">
          {data.items.map((r) => <RecipeCard key={r.id} recipe={r}><Stock recipe={r} /></RecipeCard>)}
        </div>
      )}
      <Pager name={t('Result pages')} page={page} busy={query.isFetching} go={go}
        data={data && { total: Math.min(data.total, MAX_OFFSET + PAGE_SIZE), limit: PAGE_SIZE }} />
    </>
  );
}
