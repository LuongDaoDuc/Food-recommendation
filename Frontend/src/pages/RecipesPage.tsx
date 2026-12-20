import { CookingModeButton } from '../cookingMode';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { RecipeDetail, RecipeIllustration, RecipeNutrition, RecipeSummary, recipeApi } from '../api/endpoints';
import { AddToPlan } from '../addToPlan';
import { useAuth } from '../auth/AuthProvider';
import { RecipeReportBox } from './RecipeReport';
import { locale, num, t } from '../i18n';
import { IngredientItem, RecipeText, Shown, TranslationNote, useRecipeText } from '../recipeText';
import { PageTitle } from '../pageTitle';
import { EstimatedMicronutrients } from '../recipeMicronutrients';
import { pageFrom } from '../paging';
import { RecipeMarkButtons, RecipeNote } from '../recipeMarks';
import { RecipeSections } from '../recipeSections';
import { durationText, ErrorBox, kcal, label, servingsText } from '../ui';
import { PantrySearch } from './PantrySearch';

/** Food.com photo, loaded lazily; renders nothing without a URL or after a load error. */
export function RecipePhoto({ url, className, eager = false }: { url?: string | null; className: string; eager?: boolean }) {
  const [failed, setFailed] = useState(false);
  // In a grid an empty frame keeps the titles of a row on one line.
  if (!url || failed) {
    return className === 'recipe-thumb' ? <div className="recipe-thumb no-photo" aria-hidden="true">{t('No photo')}</div> : null;
  }
  return (
    <img className={className} src={url} alt="" loading={eager ? 'eager' : 'lazy'} decoding="async"
      fetchPriority={eager ? 'high' : undefined} referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  );
}

/** A card's photo; a stand-in photo is marked on the picture itself. */
function RecipeThumb({ recipe }: { recipe: RecipeSummary }) {
  const [failed, setFailed] = useState(false);
  const stand = recipe.imageUrl ? null : recipe.illustration;
  if (!stand || failed) return <RecipePhoto url={recipe.imageUrl} className="recipe-thumb" />;
  return (
    <div className="thumb-frame">
      <img className="recipe-thumb" src={stand.url} alt="" loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      <span className="thumb-label">{t('Illustration')}</span>
    </div>
  );
}

/** The site a dish-type photo was taken from, named after its page (Commons in ch.74, also Flickr from ch.90). */
export function photoSite(pageUrl: string | null): string | null {
  if (!pageUrl) return null;
  let host: string;
  try {
    host = new URL(pageUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === 'commons.wikimedia.org') return 'Wikimedia Commons';
  if (host === 'flickr.com' || host.endsWith('.flickr.com')) return 'Flickr';
  return host.replace(/^www\./, '');
}

/** A stand-in photo with what it shows, where it comes from and its licence. */
export function IllustrationFigure({ photo }: { photo: RecipeIllustration }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <figure className="illustration" data-illustration={photo.kind}>
      <img className="recipe-photo" src={photo.url} alt="" loading="lazy" decoding="async"
        referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      <figcaption className="muted small">
        {photo.kind === 'same_name' ? (
          <>
            {t('Illustration, not a photo of this recipe. It is the Food.com photo of another recipe with the same name:')}{' '}
            {photo.pageUrl ? <Link to={photo.pageUrl}>{photo.title}</Link> : photo.title}.
          </>
        ) : photo.kind === 'similar_name' ? (
          <>
            {t('Illustration, not a photo of this recipe. Ingredients may differ. It is the Food.com photo of another recipe with a similar name:')}{' '}
            {photo.pageUrl ? <Link to={photo.pageUrl}>{photo.title}</Link> : photo.title}.
          </>
        ) : (
          <>
            {t('Illustration of this kind of dish, not a photo of this recipe. Ingredients may differ. Photo:')}{' '}
            {photo.pageUrl ? <a href={photo.pageUrl} rel="noreferrer">{photo.title}</a> : photo.title} {t('by')} {photo.author},{' '}
            {photo.licenseUrl ? <a href={photo.licenseUrl} rel="noreferrer license">{photo.license}</a> : photo.license},{' '}
            {photoSite(photo.pageUrl) ? `${t('via {site}', { site: photoSite(photo.pageUrl) ?? '' })}, ` : ''}{t('cropped and resized.')}
          </>
        )}
      </figcaption>
    </figure>
  );
}

const ratingsText = (count: number) => t(count === 1 ? '{n} rating' : '{n} ratings', { n: num(count) });

/** Facts about a recipe as separate items; spacing, not "·", separates them. */
function RecipeMeta({ recipe, yieldText }: { recipe: RecipeSummary; yieldText?: string | null }) {
  const servings = recipe.servings ? servingsText(recipe.servings) : null;
  return (
    <p className="meta">
      <span className="kcal">{kcal(recipe.calories)}</span>
      <span>{durationText(recipe.minutes)}</span>
      {servings && <span>{servings}{yieldText ? ` (${yieldText})` : ''}</span>}
      {/* Ch.148: "Other" tells nothing; only a real category is shown. */}
      {recipe.category !== 'other' && <span>{label(recipe.category)}</span>}
      <span>{ratingsText(recipe.ratingsCount)}</span>
    </p>
  );
}

/** `children`: facts that only some lists have (what is at hand, ch.126). */
export function RecipeCard({ recipe, children }: { recipe: RecipeSummary; children?: ReactNode }) {
  const flags = Object.entries(recipe.dietary).filter(([, on]) => on).map(([flag]) => label(flag));
  return (
    <article className="recipe">
      <RecipeThumb recipe={recipe} />
      {/* Recipe text comes from Food.com in English (not translated yet): marked for screen readers. */}
      <h2 lang="en"><Link to={`/recipes/${recipe.id}`}>{recipe.name}</Link></h2>
      <RecipeMeta recipe={recipe} />
      {flags.length > 0 && <ul className="tags" aria-label={t('Diets')}>{flags.map((f) => <li key={f}>{f}</li>)}</ul>}
      {children}
    </article>
  );
}

export function RecipeGrid({ items }: { items: RecipeSummary[] }) {
  if (items.length === 0) return <p className="muted">{t('No recipes match. Try fewer filters or another word.')}</p>;
  return <div className="recipes">{items.map((r) => <RecipeCard key={r.id} recipe={r} />)}</div>;
}

export const SEARCH_PAGE_SIZE = 20;
/** Backend accepts offset up to 10 000. */
const MAX_SEARCH_OFFSET = 10_000;
const MAX_SEARCH_LENGTH = 80;
/** Numbers in the current language (1,234 or 1.234). */
const number = { format: (x: number) => x.toLocaleString(locale()) };

/** Two ways to look for a recipe (ch.126); the choice is in the address. */
export function RecipesPage() {
  const byIngredients = useSearchParams()[0].get('by') === 'ingredients';
  return (
    <section>
      <RecipeSections />
      <PageTitle>{t('Find recipes')}</PageTitle>
      <nav className="chips search-by" aria-label={t('Search by')}>
        <Link to="/recipes" className={byIngredients ? 'chip' : 'chip on'} aria-current={byIngredients ? undefined : 'page'}>{t('By name')}</Link>
        <Link to="/recipes?by=ingredients" className={byIngredients ? 'chip on' : 'chip'} aria-current={byIngredients ? 'page' : undefined}>
          {t('By ingredients you have')}</Link>
      </nav>
      {byIngredients ? <PantrySearch /> : <NameSearch />}
      <p className="muted small search-note">
        {t('The search covers every recipe. Your diet and the ingredients you avoid are used in recommendations and meal plans, not here, so check the ingredients yourself.')}
      </p>
    </section>
  );
}

function NameSearch() {
  // The search is in the address, so Back from a recipe returns to the same results (L14).
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim().slice(0, MAX_SEARCH_LENGTH);
  const offset = Math.min((pageFrom(params.get('page')) - 1) * SEARCH_PAGE_SIZE, MAX_SEARCH_OFFSET);
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  const search = useQuery({
    queryKey: ['recipes', q, offset],
    queryFn: () => recipeApi.search(q, offset, SEARCH_PAGE_SIZE),
    enabled: q.length >= 2,
    placeholderData: keepPreviousData,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setParams(text.trim() ? { q: text.trim() } : {});
  };
  const data = q.length >= 2 ? search.data : undefined;
  const go = (next: number) => {
    setParams(next === 0 ? { q } : { q, page: String(next / SEARCH_PAGE_SIZE + 1) });
    window.scrollTo({ top: 0 });
  };
  const hasNext = !!data && offset + data.items.length < data.total && offset + SEARCH_PAGE_SIZE <= MAX_SEARCH_OFFSET;
  return (
    <>
      <form className="row" role="search" onSubmit={submit}>
        <input aria-label={t('Recipe name')} placeholder={t('Recipe name in English, e.g. chicken soup')}
          minLength={2} maxLength={MAX_SEARCH_LENGTH} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="primary">{t('Search')}</button>
      </form>
      {!q && <p className="muted">{t('Search over 500,000 Food.com recipes. The most-rated matches come first.')}</p>}
      {search.isFetching && <p className="muted">{t('Searching…')}</p>}
      <ErrorBox error={search.error} />
      {data && data.items.length > 0 && (
        <p className="muted" aria-live="polite">
          {t('Results {from}–{to} of {total} recipes (most-rated first)', {
            from: number.format(offset + 1), to: number.format(offset + data.items.length), total: number.format(data.total),
          })}
        </p>
      )}
      {data && <RecipeGrid items={data.items} />}
      {data && (offset > 0 || hasNext) && (
        <nav className="row pager" aria-label={t('Result pages')}>
          <button type="button" disabled={offset === 0 || search.isFetching}
            onClick={() => go(Math.max(0, offset - SEARCH_PAGE_SIZE))}>{t('Previous')}</button>
          <span className="muted">{t('Page {page} / {pages}', {
            page: number.format(offset / SEARCH_PAGE_SIZE + 1), pages: number.format(Math.ceil(data.total / SEARCH_PAGE_SIZE)),
          })}</span>
          <button type="button" disabled={!hasNext || search.isFetching}
            onClick={() => go(offset + SEARCH_PAGE_SIZE)}>{t('Next')}</button>
        </nav>
      )}
    </>
  );
}

const grams = (x: number | null, unit = 'g') => (x === null ? '—' : `${number.format(x)} ${unit}`);

/** Whole percentages: Kaggle values are grams / reference × 100, unrounded (#4). */
const percent = (x: number | null | undefined) => {
  if (typeof x !== 'number') return '—';
  return x > 0 && x < 1 ? '<1%' : `${number.format(Math.round(x))}%`;
};

/** Rows of the nutrition table: grams from the API; %DV from Food.com, or calculated for Kaggle recipes. */
const NUTRITION_ROWS: Array<{ key: string; label: string; sub?: boolean; pdv?: string; amount: (n: RecipeNutrition) => string }> = [
  { key: 'protein', label: 'Protein', pdv: 'protein_pdv', amount: (n) => grams(n.proteinG) },
  { key: 'carb', label: 'Carbohydrate', pdv: 'carbohydrates_pdv', amount: (n) => grams(n.carbohydrateG) },
  { key: 'fiber', label: 'of which fibre', sub: true, amount: (n) => grams(n.fiberG) },
  { key: 'sugar', label: 'of which sugar', sub: true, pdv: 'sugar_pdv', amount: (n) => grams(n.sugarG) },
  { key: 'fat', label: 'Fat', pdv: 'total_fat_pdv', amount: (n) => grams(n.fatG) },
  { key: 'satfat', label: 'of which saturated fat', sub: true, pdv: 'saturated_fat_pdv', amount: (n) => grams(n.saturatedFatG) },
  { key: 'chol', label: 'Cholesterol', amount: (n) => grams(n.cholesterolMg, 'mg') },
  { key: 'sodium', label: 'Sodium', pdv: 'sodium_pdv', amount: (n) => grams(n.sodiumMg, 'mg') },
];

export function NutritionTable({ recipe }: { recipe: RecipeDetail }) {
  const n = recipe.nutrition;
  return (
    <>
      <table className="nutrition">
        <thead>
          <tr><th scope="col">{t('Nutrient')}</th><th scope="col">{t('Amount')}</th><th scope="col">{t('% Daily Value')}</th></tr>
        </thead>
        <tbody>
          <tr><th scope="row">{t('Energy')}</th><td>{kcal(recipe.calories)}</td><td>—</td></tr>
          {NUTRITION_ROWS.map((row) => {
            const pdv = row.pdv ? recipe.nutritionPdv[row.pdv] : null;
            return (
              <tr key={row.key} className={row.sub ? 'sub' : undefined}>
                <th scope="row">{t(row.label)}</th>
                <td>{n ? row.amount(n) : '—'}</td>
                <td>{percent(pdv)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {n?.source === 'foodcom_grams' ? (
        <p className="muted small" data-nutrition-source="foodcom_grams"
          data-pdv-source={recipe.catalogue === 'foodcom_kaggle' ? 'calculated' : 'foodcom'}>
          {t('Grams per serving as published by Food.com.')}{' '}
          {recipe.catalogue === 'foodcom_kaggle'
            ? t('The % Daily Value column is calculated from these grams, rounded, using the pre-2016 US FDA values: protein 50 g, carbohydrate 300 g, fat 65 g, saturated fat 20 g, sodium 2,400 mg. The FDA had no value for sugar, so its 100% here is 25.28 g, a reference estimated by comparing two Food.com datasets (not the sugar in this recipe).')
            : t('The % Daily Value column is also from Food.com, rounded.')}{' '}
          {t('There are no nutrition figures per ingredient.')}
        </p>
      ) : (
        <p className="muted small" data-nutrition-source="pdv_estimate">
          {t('This recipe has no published grams, so grams are converted from % Daily Value using the pre-2016 US FDA values: protein 50 g, carbohydrate 300 g, fat 65 g, saturated fat 20 g, sodium 2,400 mg. No figures for fibre, sugar (grams) or cholesterol, and none per ingredient.')}
        </p>
      )}
    </>
  );
}

/** Recipes only in the newer Kaggle scrape: say what is less reliable about them. */
export function ExtendedCatalogueNote({ missingLines = 0, hasLines = false }: {
  missingLines?: number; hasLines?: boolean;
}) {
  return (
    <>
      <p className="muted small" data-catalogue="foodcom_kaggle">
        {t('This recipe comes from a newer Food.com dataset (Kaggle). Its ingredient list may be incomplete, so the system does not assign it to any diet (vegetarian, gluten-free, nut-free…). The meal category was predicted by a model and may be wrong. Please read the steps carefully.')}
      </p>
      <MissingLinesWarning missingLines={missingLines} hasLines={hasLines} />
    </>
  );
}

export function MissingLinesWarning({ missingLines, hasLines }: { missingLines: number; hasLines: boolean }) {
  if (missingLines === 0) return null;
  return (
    <p className="warn small" data-missing-lines={missingLines}>
      {t(missingLines === 1
        ? 'The original recipe has {n} ingredient not named in this dataset,'
        : 'The original recipe has {n} ingredients not named in this dataset,', { n: missingLines })}{' '}
      {hasLines
        ? t('and the list below, from another dataset, did not pass every check, so it may be incomplete.')
        : t('so the list below is incomplete.')}{' '}
      {t('This recipe is therefore never recommended when you exclude ingredients (allergies, foods you cannot eat).')}
    </p>
  );
}

/** What must go with every list of ingredient lines: the "or" warning and the source. */
export function IngredientLineNotes({ recipe }: { recipe: RecipeDetail }) {
  if (!recipe.ingredientLines) return null;
  return (
    <>
      {recipe.ingredientLinesMayOmitChoices && (
        <p className="warn small" data-ingredient-choices>
          {t('Some lines offer a choice (“or”), and this dataset can leave out other options.')}
          {recipe.otherIngredientNames.length > 0
            && ` ${t('The recipe’s other ingredient list also names: {names}.', { names: recipe.otherIngredientNames.join(', ') })}`}{' '}
          {t('Check the original recipe if you must avoid an ingredient.')}
        </p>
      )}
      <p className="muted small">
        {t('Source: Food.com, from the Kaggle dataset')}{' '}
        <a href="https://www.kaggle.com/datasets/shuyangli94/foodcom-recipes-with-search-terms-and-tags" rel="noreferrer">
          Food.com Recipes with Search Terms and Tags</a> {t('(data files © original authors).')}
      </p>
    </>
  );
}

/** Ingredients with amounts when they are known, otherwise the names only. */
export function IngredientList({ recipe, text }: { recipe: RecipeDetail; text?: RecipeText }) {
  const lines = recipe.ingredientLines;
  const shown = lines ?? recipe.ingredients;
  const servings = recipe.servings ? servingsText(recipe.servings) : null;
  return (
    <>
      <h2>{t('Ingredients ({n})', { n: shown.length })}</h2>
      {lines && (
        <p className="muted small" data-ingredient-amounts="recipe">
          {servings
            ? t('Amounts are for the whole recipe ({servings}), not for one serving.', { servings })
            : t('Amounts are for the whole recipe, not for one serving.')}
        </p>
      )}
      {/* Lists can repeat an ingredient, so the index is part of the key. */}
      <ul>{shown.map((i, index) => (
        <IngredientItem key={`${index}-${i}`} en={i} vi={(lines ? text?.line(i) : text?.text(i)) ?? null} />
      ))}</ul>
      <IngredientLineNotes recipe={recipe} />
    </>
  );
}

export function RecipeDetailPage() {
  const id = Number(useParams().id);
  const { role } = useAuth();
  const isAccount = role === 'user' || role === 'admin';
  const queryClient = useQueryClient();
  // Opened from a meal plan: offer the way back to it, and (ch.119) say where the dish sits in the plan.
  const navState = useLocation().state as { fromPlan?: unknown; planDay?: unknown; planSlot?: unknown; planServings?: unknown } | null;
  const fromPlan = navState?.fromPlan;
  const planPlace = typeof navState?.planDay === 'number' && typeof navState.planSlot === 'string' && typeof navState.planServings === 'number'
    ? { day: navState.planDay, slot: navState.planSlot, servings: navState.planServings }
    : null;
  const recipe = useQuery({ queryKey: ['recipe', id], queryFn: () => recipeApi.get(id), enabled: Number.isInteger(id) });
  const text = useRecipeText(id, recipe.isSuccess);
  const similar = useQuery({ queryKey: ['similar', id], queryFn: () => recipeApi.similar(id), enabled: Number.isInteger(id) });
  // Looked up by recipe, not searched in /me/ratings (one page at a time), so old ratings still show (#3).
  const myRating = useQuery({
    queryKey: ['my-rating', id], queryFn: () => recipeApi.myRating(id), enabled: isAccount && Number.isInteger(id),
  });
  const mine = myRating.data?.rating ?? null;
  const [adding, setAdding] = useState(false);

  const rate = useMutation({
    mutationFn: async (value: number | null): Promise<void> => {
      if (value === null) await recipeApi.unrate(id);
      else await recipeApi.rate(id, value);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['my-rating', id] });
      void queryClient.invalidateQueries({ queryKey: ['my-ratings'] });
      void queryClient.invalidateQueries({ queryKey: ['recommendations'] });
      // A 1-2 star rating takes the recipe off the saved list (ch.124).
      void queryClient.invalidateQueries({ queryKey: ['my-recipe', id] });
      void queryClient.invalidateQueries({ queryKey: ['my-recipes'] });
      void queryClient.invalidateQueries({ queryKey: ['overview'] });
    },
  });

  if (recipe.isLoading) return <p className="muted">{t('Loading…')}</p>;
  if (recipe.error || !recipe.data) return <ErrorBox error={recipe.error ?? new Error('Recipe not found.')} />;
  const r = recipe.data;
  const photo = r.imageUrl || r.illustration;
  return (
    <section className="recipe-detail">
      {typeof fromPlan === 'string' && (
        <p className="back plan-context">
          <Link to={`/meal-plans/${fromPlan}`}>{t('Back to meal plan')}</Link>
          {planPlace && (
            <span>{t('In your meal plan: day {n}, {slot}, {servings}.', {
              n: planPlace.day, slot: label(planPlace.slot).toLowerCase(), servings: servingsText(planPlace.servings),
            })}</span>
          )}
        </p>
      )}
      {/* Ch.119 (D+): photo and title side by side, then the recipe with its nutrition label beside it. */}
      <div className={photo ? 'recipe-hero' : 'recipe-hero no-photo'}>
        {photo && (
          <div className="recipe-hero-photo">
            <RecipePhoto url={r.imageUrl} className="recipe-photo" eager />
            {!r.imageUrl && r.illustration && <IllustrationFigure key={r.id} photo={r.illustration} />}
          </div>
        )}
        <div className="recipe-hero-text">
          <PageTitle className="recipe-title" lang={text.text(r.name) === null ? 'en' : 'vi'}>{text.text(r.name) ?? r.name}</PageTitle>
          {text.text(r.name) !== null && <p className="muted small" lang="en" data-original-name>{r.name}</p>}
          <TranslationNote text={text} />
          <RecipeMeta recipe={r} yieldText={r.yieldText} />
          {r.hiddenByAdmin && (
            <p className="warn small" data-hidden-recipe>
              {t('An administrator hid this recipe after a report. It is no longer suggested or found by search. A meal plan that already has it keeps it, and you can swap it there.')}
            </p>
          )}
          {r.description && <p><Shown en={r.description} vi={text.text(r.description)} /></p>}
          {r.catalogue === 'foodcom_kaggle' && (
            <ExtendedCatalogueNote missingLines={r.missingIngredientLines ?? 0} hasLines={r.ingredientLines !== null} />
          )}

          {isAccount && (
            <RecipeMarkButtons recipeId={id}>
              <button type="button" aria-expanded={adding} onClick={() => setAdding(!adding)}>{t('Add to a meal plan')}</button>
            </RecipeMarkButtons>
          )}
          {isAccount ? (
            <div className="rating">
              <span>{t('Your rating:')}</span>
              {/* Filled and outline stars differ in shape, not only colour; the chosen one is pressed. */}
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" className={mine !== null && n <= mine ? 'star on' : 'star'} aria-pressed={mine === n}
                  disabled={rate.isPending} aria-label={t(n === 1 ? '{n} star' : '{n} stars', { n })} onClick={() => rate.mutate(n)}>
                  <span aria-hidden="true">{mine !== null && n <= mine ? '★' : '☆'}</span>
                </button>
              ))}
              <span className="rating-value">{mine !== null ? t('{n} of 5', { n: mine }) : t('Not rated yet')}</span>
              {mine !== null && <button type="button" className="link" onClick={() => rate.mutate(null)}>{t('Remove')}</button>}
              <ErrorBox error={rate.error} />
            </div>
          ) : (
            <p className="muted small">
              <Link to="/login" state={{ from: `/recipes/${r.id}` }}>{t('Sign in')}</Link>{' '}
              {t('to rate. Your ratings are used to personalise recommendations and meal plans.')}
            </p>
          )}
          {isAccount && <RecipeNote key={id} recipeId={id} />}
        </div>
      </div>
      {isAccount && adding && <AddToPlan key={id} recipeId={id} onClose={() => setAdding(false)} />}

      <div className="recipe-body">
        <div className="recipe-main">
          <IngredientList recipe={r} text={text} />
          <div className="steps-head">
            <h2>{t('Steps')}</h2>
            {/* Ch.149 (U21) */}
            <CookingModeButton recipe={r} name={text.text(r.name) ?? r.name} text={text} servings={planPlace?.servings ?? null} />
          </div>
          {r.steps.length > 0
            ? <ol className="steps">{r.steps.map((s, index) => <li key={index}><Shown en={s} vi={text.text(s)} /></li>)}</ol>
            : <p className="muted">{t('This recipe has no step-by-step instructions.')}</p>}
          <RecipeReportBox key={id} recipeId={id} />
        </div>
        <aside className="recipe-label" aria-label={t('Nutrition')}>
          <h2>{t('Nutrition')}</h2>
          <NutritionTable recipe={r} />
          <EstimatedMicronutrients recipe={r} />
        </aside>
      </div>

      <h2>{t('Similar recipes')}</h2>
      <ErrorBox error={similar.error} />
      {/* Ch.147: the heading never stands alone while the list loads or when nothing similar was found. */}
      {similar.isLoading && <p className="muted" role="status">{t('Loading…')}</p>}
      {similar.data && (similar.data.items.length > 0
        ? <RecipeGrid items={similar.data.items} />
        : <p className="muted">{t('No similar recipes were found.')}</p>)}
    </section>
  );
}
