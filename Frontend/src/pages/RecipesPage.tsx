import { FormEvent, useEffect, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router';
import { RecipeDetail, RecipeIllustration, RecipeNutrition, RecipeSummary, recipeApi } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { PageTitle } from '../pageTitle';
import { pageFrom } from '../paging';
import { ErrorBox, kcal, label, servingsText } from '../ui';

/** Food.com photo, loaded lazily; renders nothing without a URL or after a load error. */
export function RecipePhoto({ url, className }: { url?: string | null; className: string }) {
  const [failed, setFailed] = useState(false);
  // In a grid an empty frame keeps the titles of a row on one line.
  if (!url || failed) {
    return className === 'recipe-thumb' ? <div className="recipe-thumb no-photo" aria-hidden="true">No photo</div> : null;
  }
  return (
    <img className={className} src={url} alt="" loading="lazy" decoding="async"
      referrerPolicy="no-referrer" onError={() => setFailed(true)} />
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
      <span className="thumb-label">Illustration</span>
    </div>
  );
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
            Illustration, not a photo of this recipe. It is the Food.com photo of another recipe with the same
            name: {photo.pageUrl ? <Link to={photo.pageUrl}>{photo.title}</Link> : photo.title}.
          </>
        ) : (
          <>
            Illustration of this kind of dish, not a photo of this recipe; ingredients may differ. Photo:{' '}
            {photo.pageUrl ? <a href={photo.pageUrl} rel="noreferrer">{photo.title}</a> : photo.title} by {photo.author},{' '}
            {photo.licenseUrl ? <a href={photo.licenseUrl} rel="noreferrer license">{photo.license}</a> : photo.license},
            via Wikimedia Commons, cropped and resized.
          </>
        )}
      </figcaption>
    </figure>
  );
}

const ratingsText = (count: number) => `${count} rating${count === 1 ? '' : 's'}`;

/** Facts about a recipe as separate items; spacing, not "·", separates them. */
function RecipeMeta({ recipe, yieldText }: { recipe: RecipeSummary; yieldText?: string | null }) {
  const servings = recipe.servings ? servingsText(recipe.servings) : null;
  return (
    <p className="meta">
      <span className="kcal">{kcal(recipe.calories)}</span>
      <span>{recipe.minutes ?? '—'} min</span>
      {servings && <span>{servings}{yieldText ? ` (${yieldText})` : ''}</span>}
      <span>{label(recipe.category)}</span>
      <span>{ratingsText(recipe.ratingsCount)}</span>
    </p>
  );
}

export function RecipeCard({ recipe }: { recipe: RecipeSummary }) {
  const flags = Object.entries(recipe.dietary).filter(([, on]) => on).map(([flag]) => label(flag));
  return (
    <article className="recipe">
      <RecipeThumb recipe={recipe} />
      <h3><Link to={`/recipes/${recipe.id}`}>{recipe.name}</Link></h3>
      <RecipeMeta recipe={recipe} />
      {flags.length > 0 && <ul className="tags" aria-label="Diets">{flags.map((f) => <li key={f}>{f}</li>)}</ul>}
    </article>
  );
}

export function RecipeGrid({ items }: { items: RecipeSummary[] }) {
  if (items.length === 0) return <p className="muted">No recipes match. Try fewer filters or another word.</p>;
  return <div className="recipes">{items.map((r) => <RecipeCard key={r.id} recipe={r} />)}</div>;
}

export const SEARCH_PAGE_SIZE = 20;
/** Backend accepts offset up to 10 000. */
const MAX_SEARCH_OFFSET = 10_000;
const MAX_SEARCH_LENGTH = 80;
const number = new Intl.NumberFormat('en-US');

export function RecipesPage() {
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
    <section>
      <PageTitle>Find recipes</PageTitle>
      <form className="row" role="search" onSubmit={submit}>
        <input aria-label="Recipe name or ingredient" placeholder="Recipe name or ingredient, e.g. chicken"
          minLength={2} maxLength={MAX_SEARCH_LENGTH} value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="primary">Search</button>
      </form>
      {!q && <p className="muted">Search over 500,000 Food.com recipes. The most-rated matches come first.</p>}
      {search.isFetching && <p className="muted">Searching…</p>}
      <ErrorBox error={search.error} />
      {data && data.items.length > 0 && (
        <p className="muted" aria-live="polite">
          Results {number.format(offset + 1)}–{number.format(offset + data.items.length)} of {number.format(data.total)} recipes
          (most-rated first)
        </p>
      )}
      {data && <RecipeGrid items={data.items} />}
      {data && (offset > 0 || hasNext) && (
        <nav className="row pager" aria-label="Result pages">
          <button type="button" disabled={offset === 0 || search.isFetching}
            onClick={() => go(Math.max(0, offset - SEARCH_PAGE_SIZE))}>Previous</button>
          <span className="muted">Page {number.format(offset / SEARCH_PAGE_SIZE + 1)} / {number.format(Math.ceil(data.total / SEARCH_PAGE_SIZE))}</span>
          <button type="button" disabled={!hasNext || search.isFetching}
            onClick={() => go(offset + SEARCH_PAGE_SIZE)}>Next</button>
        </nav>
      )}
    </section>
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
          <tr><th scope="col">Nutrient</th><th scope="col">Amount</th><th scope="col">% Daily Value</th></tr>
        </thead>
        <tbody>
          <tr><th scope="row">Energy</th><td>{kcal(recipe.calories)}</td><td>—</td></tr>
          {NUTRITION_ROWS.map((row) => {
            const pdv = row.pdv ? recipe.nutritionPdv[row.pdv] : null;
            return (
              <tr key={row.key} className={row.sub ? 'sub' : undefined}>
                <th scope="row">{row.label}</th>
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
          Grams per serving as published by Food.com.{' '}
          {recipe.catalogue === 'foodcom_kaggle'
            ? 'The % Daily Value column is calculated from these grams, rounded, using the pre-2016 US FDA values: '
              + 'protein 50 g, carbohydrate 300 g, fat 65 g, saturated fat 20 g, sodium 2,400 mg. The FDA had no '
              + 'value for sugar; sugar 25.28 g is estimated by comparing two Food.com datasets.'
            : 'The % Daily Value column is also from Food.com, rounded.'}{' '}
          There are no nutrition figures per ingredient.
        </p>
      ) : (
        <p className="muted small" data-nutrition-source="pdv_estimate">
          This recipe has no published grams, so grams are converted from % Daily Value using the pre-2016 US FDA
          values: protein 50 g, carbohydrate 300 g, fat 65 g, saturated fat 20 g, sodium 2,400 mg. No figures for
          fibre, sugar (grams) or cholesterol, and none per ingredient.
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
        This recipe comes from a newer Food.com dataset (Kaggle). Its ingredient list may be incomplete, so the
        system does not assign it to any diet (vegetarian, gluten-free, nut-free…). The meal category was predicted by
        a model and may be wrong. Please read the steps carefully.
      </p>
      <MissingLinesWarning missingLines={missingLines} hasLines={hasLines} />
    </>
  );
}

export function MissingLinesWarning({ missingLines, hasLines }: { missingLines: number; hasLines: boolean }) {
  if (missingLines === 0) return null;
  return (
    <p className="warn small" data-missing-lines={missingLines}>
      The original recipe has {missingLines} ingredient{missingLines === 1 ? '' : 's'} not named in this dataset,{' '}
      {hasLines
        ? 'and the list below, from another dataset, did not pass every check, so it may be incomplete.'
        : 'so the list below is incomplete.'}{' '}
      This recipe is therefore never recommended when you exclude ingredients
      (allergies, foods you cannot eat).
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
          Some lines offer a choice (“or”), and this dataset can leave out other options.
          {recipe.otherIngredientNames.length > 0
            && ` The recipe’s other ingredient list also names: ${recipe.otherIngredientNames.join(', ')}.`}{' '}
          Check the original recipe if you must avoid an ingredient.
        </p>
      )}
      <p className="muted small">
        Source: Food.com, from the Kaggle dataset{' '}
        <a href="https://www.kaggle.com/datasets/shuyangli94/foodcom-recipes-with-search-terms-and-tags" rel="noreferrer">
          Food.com Recipes with Search Terms and Tags</a> (data files © original authors).
      </p>
    </>
  );
}

/** Ingredients with amounts when they are known, otherwise the names only. */
export function IngredientList({ recipe }: { recipe: RecipeDetail }) {
  const lines = recipe.ingredientLines;
  const shown = lines ?? recipe.ingredients;
  const servings = recipe.servings ? servingsText(recipe.servings) : null;
  return (
    <>
      <h3>Ingredients ({shown.length})</h3>
      {lines && (
        <p className="muted small" data-ingredient-amounts="recipe">
          Amounts are for the whole recipe{servings ? ` (${servings})` : ''}, not for one serving.
        </p>
      )}
      {/* Lists can repeat an ingredient, so the index is part of the key. */}
      <ul>{shown.map((i, index) => <li key={`${index}-${i}`}>{i}</li>)}</ul>
      <IngredientLineNotes recipe={recipe} />
    </>
  );
}

export function RecipeDetailPage() {
  const id = Number(useParams().id);
  const { role } = useAuth();
  const isAccount = role === 'user' || role === 'admin';
  const queryClient = useQueryClient();
  const recipe = useQuery({ queryKey: ['recipe', id], queryFn: () => recipeApi.get(id), enabled: Number.isInteger(id) });
  const similar = useQuery({ queryKey: ['similar', id], queryFn: () => recipeApi.similar(id), enabled: Number.isInteger(id) });
  // Looked up by recipe, not searched in /me/ratings (one page at a time), so old ratings still show (#3).
  const myRating = useQuery({
    queryKey: ['my-rating', id], queryFn: () => recipeApi.myRating(id), enabled: isAccount && Number.isInteger(id),
  });
  const mine = myRating.data?.rating ?? null;

  const rate = useMutation({
    mutationFn: async (value: number | null): Promise<void> => {
      if (value === null) await recipeApi.unrate(id);
      else await recipeApi.rate(id, value);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['my-rating', id] });
      void queryClient.invalidateQueries({ queryKey: ['my-ratings'] });
      void queryClient.invalidateQueries({ queryKey: ['recommendations'] });
    },
  });

  if (recipe.isLoading) return <p className="muted">Loading…</p>;
  if (recipe.error || !recipe.data) return <ErrorBox error={recipe.error ?? new Error('Recipe not found.')} />;
  const r = recipe.data;
  return (
    <section>
      <PageTitle className="recipe-title">{r.name}</PageTitle>
      <RecipeMeta recipe={r} yieldText={r.yieldText} />
      <RecipePhoto url={r.imageUrl} className="recipe-photo" />
      {!r.imageUrl && r.illustration && <IllustrationFigure key={r.id} photo={r.illustration} />}
      {r.description && <p>{r.description}</p>}
      {r.catalogue === 'foodcom_kaggle' && (
        <ExtendedCatalogueNote missingLines={r.missingIngredientLines ?? 0} hasLines={r.ingredientLines !== null} />
      )}

      {isAccount ? (
        <div className="rating">
          <span>Your rating:</span>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} type="button" className={mine !== null && n <= mine ? 'star on' : 'star'}
              disabled={rate.isPending} aria-label={`${n} star${n === 1 ? '' : 's'}`} onClick={() => rate.mutate(n)}>★</button>
          ))}
          {mine !== null && <button type="button" className="link" onClick={() => rate.mutate(null)}>Remove</button>}
          <ErrorBox error={rate.error} />
        </div>
      ) : (
        <p className="muted small"><Link to="/login" state={{ from: `/recipes/${r.id}` }}>Sign in</Link> to rate; your ratings are used to personalise recommendations.</p>
      )}

      <div className="two-col">
        <div>
          <IngredientList recipe={r} />
          <h3>Nutrition</h3>
          <NutritionTable recipe={r} />
        </div>
        <div>
          <h3>Steps</h3>
          {r.steps.length > 0
            ? <ol className="steps">{r.steps.map((s, index) => <li key={index}>{s}</li>)}</ol>
            : <p className="muted">This recipe has no step-by-step instructions.</p>}
        </div>
      </div>

      <h3>Similar recipes</h3>
      <ErrorBox error={similar.error} />
      {similar.data && <RecipeGrid items={similar.data.items} />}
    </section>
  );
}
