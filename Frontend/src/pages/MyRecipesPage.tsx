/** Ch.124 (accounts): the recipes someone saved, rated or does not want suggested. */
import { ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { DishPhoto, MyRecipeItem, myRecipesApi, RecipeMark, recipeApi } from '../api/endpoints';
import { DishThumb } from '../dishThumb';
import { t } from '../i18n';
import { PageTitle } from '../pageTitle';
import { Pager, usePage } from '../paging';
import { RecipeSections } from '../recipeSections';
import { useRecipeNames } from '../recipeText';
import { dateText, durationText, ErrorBox, kcal, label } from '../ui';

const day = (iso: string) => dateText(iso.slice(0, 10));

/** One recipe of a list: photo, name and facts on the left, what can be done with it on the right. */
function Row({ id, name, vi, photo, facts, note, children }: {
  id: number; name: string | null; vi: string | null; photo?: Pick<DishPhoto, 'imageUrl' | 'illustration'>;
  facts: ReactNode; note?: string | null; children?: ReactNode;
}) {
  return (
    <li className="my-recipe" data-my-recipe={id}>
      {photo && <DishThumb photo={photo} />}
      <div className="my-recipe-text">
        <Link to={`/recipes/${id}`} lang={vi === null ? 'en' : 'vi'} title={vi === null ? undefined : name ?? undefined}>
          {vi ?? name ?? t('Recipe {id}', { id })}
        </Link>
        <p className="meta">{facts}</p>
        {note && <p className="small my-recipe-note"><b>{t('Your note')}:</b> {note}</p>}
      </div>
      {children && <div className="my-recipe-actions">{children}</div>}
    </li>
  );
}

function MarkedList({ kind, empty }: { kind: RecipeMark; empty: ReactNode }) {
  const queryClient = useQueryClient();
  const [page, go] = usePage();
  const list = useQuery({
    queryKey: ['my-recipes', kind, page],
    queryFn: () => myRecipesApi.list(kind, page),
    placeholderData: keepPreviousData,
  });
  const nameVi = useRecipeNames((list.data?.items ?? []).map((item) => item.recipeId));
  const remove = useMutation({
    mutationFn: (item: MyRecipeItem) => myRecipesApi.unmark(item.recipeId),
    onSuccess: (_, item) => {
      for (const key of [['my-recipes'], ['my-recipe', item.recipeId], ['recommendations'], ['overview']]) {
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
  const undo = kind === 'favourite' ? t('Remove') : t('Suggest again');
  return (
    <>
      <ErrorBox error={list.error ?? remove.error} />
      {list.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {list.data?.total === 0 && <p className="muted">{empty}</p>}
      {list.data && list.data.items.length > 0 && (
        <ul className="my-recipes">
          {list.data.items.map((item) => {
            const vi = item.recipeName === null ? null : nameVi(item.recipeId, item.recipeName);
            const name = vi ?? item.recipeName ?? t('Recipe {id}', { id: item.recipeId });
            return (
              <Row key={item.recipeId} id={item.recipeId} name={item.recipeName} vi={vi} photo={item} note={item.note}
                facts={<>
                  {item.calories !== null && <span className="kcal">{kcal(item.calories)}</span>}
                  {item.minutes !== null && <span>{durationText(item.minutes)}</span>}
                  {item.category && <span>{label(item.category)}</span>}
                  {item.rating !== null && <span>{t(item.rating === 1 ? 'You rated it {n} star' : 'You rated it {n} stars', { n: item.rating })}</span>}
                  <span>{kind === 'favourite' ? t('Saved {date}', { date: day(item.since) }) : t('Since {date}', { date: day(item.since) })}</span>
                </>}>
                {item.marked ? (
                  <button type="button" className="link" disabled={remove.isPending} aria-label={`${undo}: ${name}`}
                    onClick={() => remove.mutate(item)}>{undo}</button>
                ) : (
                  // Here only because of its rating: that is changed on the recipe's own page.
                  <Link to={`/recipes/${item.recipeId}`} className="small">{t('Change the rating')}</Link>
                )}
              </Row>
            );
          })}
        </ul>
      )}
      <Pager name={t('Recipe pages')} page={page} data={list.data} busy={list.isFetching} go={go} />
    </>
  );
}

export function SavedRecipesPage() {
  return (
    <section>
      <RecipeSections />
      <PageTitle>{t('Saved recipes')}</PageTitle>
      <p className="muted">{t('Saving keeps a recipe here so you can find it again. It does not change what is suggested to you. Ratings do.')}</p>
      <MarkedList kind="favourite" empty={<>{t('No saved recipes yet. Open a recipe and choose “Save recipe”.')} <Link to="/recipes">{t('Find recipes')}</Link></>} />
    </section>
  );
}

export function BlockedRecipesPage() {
  return (
    <section>
      <RecipeSections />
      <PageTitle>{t('Recipes not suggested')}</PageTitle>
      <p className="muted">
        {t('These recipes, and others with the same name, are left out of recommendations, new meal plans and dish swaps. Recipes you rated 1–2 stars are here too.')}
      </p>
      <MarkedList kind="blocked" empty={t('Nothing here. To stop a recipe from being suggested, open it and choose “Do not suggest this recipe”.')} />
    </section>
  );
}

/** Moved from the Account page (ch.124): it belongs with the other recipe lists. */
export function RatedRecipesPage() {
  // The page is in the address, so Back from a recipe returns to the same page.
  const [page, go] = usePage();
  const ratings = useQuery({
    queryKey: ['my-ratings', page],
    queryFn: () => recipeApi.myRatings(page),
    placeholderData: keepPreviousData,
  });
  const nameVi = useRecipeNames((ratings.data?.items ?? []).map((item) => item.recipeId));
  return (
    <section>
      <RecipeSections />
      <PageTitle>{t('Rated recipes')}</PageTitle>
      <p className="muted">{t('Recipes you rated 4–5 stars bring similar ones into your recommendations and new meal plans. Recipes you rated 1–2 stars are left out.')}</p>
      <ErrorBox error={ratings.error} />
      {ratings.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {ratings.data?.total === 0 && <p className="muted">{t('None yet. Rate recipes on a recipe page.')}</p>}
      {ratings.data && ratings.data.items.length > 0 && (
        <ul className="my-recipes">
          {ratings.data.items.map((r) => (
            <Row key={r.recipeId} id={r.recipeId} name={r.recipeName}
              vi={r.recipeName === null ? null : nameVi(r.recipeId, r.recipeName)}
              facts={<>
                {r.calories !== null && <span className="kcal">{kcal(r.calories)}</span>}
                {r.category && <span>{label(r.category)}</span>}
                <span>{t('Rated {date}', { date: day(r.updatedAt) })}</span>
              </>}>
              <span className="my-rating" role="img" aria-label={t('{n} of 5', { n: r.rating })}>
                {'★'.repeat(r.rating)}<span className="off">{'☆'.repeat(5 - r.rating)}</span>
              </span>
            </Row>
          ))}
        </ul>
      )}
      <Pager name={t('Rating pages')} page={page} data={ratings.data} busy={ratings.isFetching} go={go} />
    </section>
  );
}
