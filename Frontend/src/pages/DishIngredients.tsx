import { useQuery } from '@tanstack/react-query';
import { portionLines } from '../amounts';
import { RecipeDetail, recipeApi } from '../api/endpoints';
import { ErrorBox, servingsText } from '../ui';
import { IngredientLineNotes, MissingLinesWarning } from './RecipesPage';

// Lists can repeat an ingredient, so the index is part of the key.
const List = ({ lines, name }: { lines: string[]; name: string }) => (
  <ul aria-label={name}>{lines.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ul>
);

/** A dish's ingredients for the servings in the plan, as far as they can be worked out. */
export function PortionIngredients({ recipe, servings }: { recipe: RecipeDetail; servings: number }) {
  const lines = recipe.ingredientLines;
  if (!lines) {
    return (
      <div data-portion="names">
        <p>The amounts of these ingredients are not known.</p>
        <List lines={recipe.ingredients} name="Ingredients" />
        {recipe.catalogue === 'foodcom_kaggle' && !recipe.missingIngredientLines
          && <p className="muted small">This ingredient list may be incomplete.</p>}
      </div>
    );
  }
  if (!recipe.servings) {
    return (
      <div data-portion="unknown-servings">
        <p>
          <strong>For the whole recipe, not for your {servingsText(servings)}.</strong>{' '}
          The data does not say how many servings the recipe makes.
        </p>
        <List lines={lines} name="For the whole recipe" />
      </div>
    );
  }
  const whole = `the whole recipe (${servingsText(recipe.servings)})`;
  if (servings === recipe.servings) {
    return (
      <div data-portion="whole">
        <p><strong>For {servingsText(servings)}</strong>, which is the whole recipe.</p>
        <List lines={lines} name="For your servings" />
      </div>
    );
  }
  const split = portionLines(lines, servings, recipe.servings);
  if (split.scaled === 0) {
    return (
      <div data-portion="not-scaled">
        <p>
          <strong>For {whole}, not for your {servingsText(servings)}.</strong>{' '}
          These amounts could not be recalculated.
        </p>
        <List lines={lines} name="For the whole recipe" />
      </div>
    );
  }
  return (
    <div data-portion="scaled">
      <p>
        <strong>For your {servingsText(servings)}</strong>, calculated from a recipe that
        makes {servingsText(recipe.servings)} and rounded.
      </p>
      <List lines={split.portion} name="For your servings" />
      {split.wholeRecipe.length > 0 && (
        <>
          <p><strong>Also needed, but not recalculated.</strong> These amounts are still for {whole}:</p>
          <List lines={split.wholeRecipe} name="For the whole recipe" />
        </>
      )}
    </div>
  );
}

/** Loaded when opened. The key is the recipe page's, so opening that page next needs no new request. */
export function DishIngredients({ recipeId, name, servings }: { recipeId: number; name: string; servings: number }) {
  const recipe = useQuery({ queryKey: ['recipe', recipeId], queryFn: () => recipeApi.get(recipeId) });
  return (
    <section aria-label={`Ingredients: ${name}`}>
      {recipe.isLoading && <p className="muted">Loading…</p>}
      <ErrorBox error={recipe.error} />
      {recipe.data && (
        <>
          <MissingLinesWarning missingLines={recipe.data.missingIngredientLines ?? 0}
            hasLines={recipe.data.ingredientLines !== null} />
          <PortionIngredients recipe={recipe.data} servings={servings} />
          <IngredientLineNotes recipe={recipe.data} />
        </>
      )}
    </section>
  );
}
