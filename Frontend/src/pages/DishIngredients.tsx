import { useQuery } from '@tanstack/react-query';
import { portionLines } from '../amounts';
import { RecipeDetail, recipeApi } from '../api/endpoints';
import { t } from '../i18n';
import { IngredientItem, RecipeText, TranslationNote, useRecipeText } from '../recipeText';
import { ErrorBox, servingsText } from '../ui';
import { IngredientLineNotes, MissingLinesWarning } from './RecipesPage';

/** Lists can repeat an ingredient, so the index is part of the key. `vi` gives a line's translation (ch.117). */
const List = ({ lines, name, vi }: { lines: string[]; name: string; vi?: (line: string, index: number) => string | null }) => (
  <ul aria-label={name}>{lines.map((line, index) => (
    <IngredientItem key={`${index}-${line}`} en={line} vi={vi?.(line, index) ?? null} />
  ))}</ul>
);

/** A dish's ingredients for the servings in the plan, as far as they can be worked out. */
export function PortionIngredients({ recipe, servings, text }: { recipe: RecipeDetail; servings: number; text?: RecipeText }) {
  const lines = recipe.ingredientLines;
  const asIs = (line: string) => text?.line(line) ?? null;
  if (!lines) {
    return (
      <div data-portion="names">
        <p>{t('The amounts of these ingredients are not known.')}</p>
        <List lines={recipe.ingredients} name={t('Ingredients')} vi={(name) => text?.text(name) ?? null} />
        {recipe.catalogue === 'foodcom_kaggle' && !recipe.missingIngredientLines
          && <p className="muted small">{t('This ingredient list may be incomplete.')}</p>}
      </div>
    );
  }
  if (!recipe.servings) {
    return (
      <div data-portion="unknown-servings">
        <p>
          <strong>{t('For the whole recipe, not for your {servings}.', { servings: servingsText(servings) })}</strong>{' '}
          {t('The data does not say how many servings the recipe makes.')}
        </p>
        <List lines={lines} name={t('For the whole recipe')} vi={asIs} />
      </div>
    );
  }
  const whole = t('the whole recipe ({servings})', { servings: servingsText(recipe.servings) });
  if (servings === recipe.servings) {
    return (
      <div data-portion="whole">
        <p><strong>{t('For {servings}', { servings: servingsText(servings) })}</strong>{t(', which is the whole recipe.')}</p>
        <List lines={lines} name={t('For your servings')} vi={asIs} />
      </div>
    );
  }
  const split = portionLines(lines, servings, recipe.servings);
  if (split.scaled === 0) {
    return (
      <div data-portion="not-scaled">
        <p>
          <strong>{t('For {whole}, not for your {servings}.', { whole, servings: servingsText(servings) })}</strong>{' '}
          {t('These amounts could not be recalculated.')}
        </p>
        <List lines={lines} name={t('For the whole recipe')} vi={asIs} />
      </div>
    );
  }
  return (
    <div data-portion="scaled">
      <p>
        <strong>{t('For your {servings}', { servings: servingsText(servings) })}</strong>
        {t(', calculated from a recipe that makes {servings} and rounded.', { servings: servingsText(recipe.servings) })}
      </p>
      <List lines={split.portion} name={t('For your servings')}
        vi={(_, index) => text?.line(split.portionFrom[index], servings / (recipe.servings as number)) ?? null} />
      {split.wholeRecipe.length > 0 && (
        <>
          <p>
            <strong>{t('Also needed, but not recalculated.')}</strong> {t('These amounts are still for {whole}:', { whole })}
          </p>
          <List lines={split.wholeRecipe} name={t('For the whole recipe')} vi={asIs} />
        </>
      )}
    </div>
  );
}

/** Loaded when opened. The key is the recipe page's, so opening that page next needs no new request. */
export function DishIngredients({ recipeId, name, servings }: { recipeId: number; name: string; servings: number }) {
  const recipe = useQuery({ queryKey: ['recipe', recipeId], queryFn: () => recipeApi.get(recipeId) });
  const text = useRecipeText(recipeId, recipe.isSuccess);
  return (
    <section aria-label={t('Ingredients: {name}', { name })}>
      {recipe.isLoading && <p className="muted">{t('Loading…')}</p>}
      <ErrorBox error={recipe.error} />
      {recipe.data && (
        <>
          <MissingLinesWarning missingLines={recipe.data.missingIngredientLines ?? 0}
            hasLines={recipe.data.ingredientLines !== null} />
          <PortionIngredients recipe={recipe.data} servings={servings} text={text} />
          <TranslationNote text={text} />
          <IngredientLineNotes recipe={recipe.data} />
        </>
      )}
    </section>
  );
}
