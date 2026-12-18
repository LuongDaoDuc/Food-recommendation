import type { BloodTypeFoods } from './api/endpoints';
import { InfoToggle } from './info';
import { t } from './i18n';
import { SOURCES } from './methods';
import { Field } from './ui';

/** Must match BLOOD_TYPES in Backend blood-type-foods.ts. */
export const BLOOD_TYPES = ['A', 'B', 'AB', 'O'] as const;

/** Foods the API names (ch.122); must match BLOOD_TYPE_RULES in Backend blood-type-foods.ts. */
export const BLOOD_TYPE_FOOD_NAMES = [
  'Chicken liver', 'Liver', 'Bacon', 'Chicken or turkey hot dogs', 'Hot dogs', 'Processed meat', 'Pork', 'Beef',
  'Chicken or turkey', 'Canned tuna', 'Shrimp', 'Dark meat fish', 'White fish', 'Soy milk', 'Skim milk', 'Whole milk',
  'Cottage cheese', 'Cream cheese', 'Cheese', 'Yogurt', 'Tofu', 'Butter', 'Milk', 'Mixed vegetables', 'Green beans',
  'Beans', 'Broccoli', 'Cauliflower', 'Brussels sprouts', 'Cabbage', 'Kale', 'Spinach', 'Romaine lettuce', 'Carrots',
  'Celery', 'Green peppers', 'Red peppers', 'Tomatoes', 'Onions', 'Okra', 'Eggplant', 'Sweet potatoes or yams',
  'Potato chips', 'Potatoes', 'Cucumber', 'Olives', 'Beets', 'Avocado', 'Corn or tortilla chips', 'Tortillas',
  'Cold cereal', 'Corn', 'Oatmeal', 'Oat bran', 'Rice', 'Whole grain pasta', 'Pasta', 'Barley', 'Bulgur',
  'Other grains', 'Crackers', 'Muffins', 'Bagels', 'Biscuits', 'Dark bread', 'White bread', 'Grapefruit', 'Oranges',
  'Grapes', 'Prunes', 'Bananas', 'Cantaloupe', 'Honeydew', 'Watermelon', 'Blueberries', 'Cranberries',
  'Dried apricots', 'Tropical fruit',
];

const NO_EVIDENCE = 'There is no scientific evidence that eating by blood type improves health.';
const names = (foods: string[]) => foods.map((food) => t(food)).join(', ');

/** Off unless the person picks a type; the missing evidence is stated before the choice, not after it. */
export function BloodTypeField({ value, onChange }: { value: string | null; onChange: (next: string | null) => void }) {
  return (
    <div data-blood-type-field>
      <Field label={t('Prefer foods by blood type (optional)')}>
        <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
          <option value="">{t('Off')}</option>
          {BLOOD_TYPES.map((type) => <option key={type} value={type}>{t('Blood type {type}', { type })}</option>)}
        </select>
      </Field>
      <p className="small">
        {t(NO_EVIDENCE)} {t('Meal plans only use it to choose between dishes that meet your targets equally well.')}{' '}
        <a href={SOURCES.cusack2013.url} target="_blank" rel="noreferrer">{t('Read the review')}</a>
      </p>
    </div>
  );
}

/** Listed foods of one dish, under its name. */
export function DishBloodType({ foods, recipeId }: { foods: BloodTypeFoods; recipeId: number }) {
  const dish = foods.items.find((item) => item.recipeId === recipeId);
  if (!dish || (dish.recommended.length === 0 && dish.avoid.length === 0)) return null;
  return (
    <div className="small muted dish-blood-type" data-blood-type-dish>
      {dish.recommended.length > 0 && (
        <p>{t('Recommended (type {type}): {foods}', { type: foods.bloodType, foods: names(dish.recommended) })}</p>
      )}
      {dish.avoid.length > 0 && (
        <p>{t('To avoid (type {type}): {foods}', { type: foods.bloodType, foods: names(dish.avoid) })}</p>
      )}
    </div>
  );
}

/** In the notes of a plan made with a blood type. */
export function BloodTypeNote({ type }: { type: string }) {
  return (
    <div className="small" data-blood-type-note>
      <p>
        {t('This plan prefers foods on the blood type {type} list where your targets allow it, so it can still contain foods the list says to avoid.', { type })}{' '}
        {t(NO_EVIDENCE)}
      </p>
      <div className="plan-tools"><InfoToggle topic="blood-type" label={t('About the blood type list')} /></div>
    </div>
  );
}
