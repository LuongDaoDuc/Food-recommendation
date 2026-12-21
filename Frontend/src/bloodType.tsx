import type { BloodTypeFoods } from './api/endpoints';
import { InfoToggle } from './info';
import { t } from './i18n';
import { SOURCES } from './methods';
import { Field } from './ui';

/** Must match BLOOD_TYPES in Backend blood-type-foods.ts. */
export const BLOOD_TYPES = ['A', 'B', 'AB', 'O'] as const;

/**
 * Foods of the list with their marks in the order A, B, AB, O ('+' recommended, '-' to avoid, '/' neutral):
 * Wang 2014, Appendix S1. Must match BLOOD_TYPE_RULES in Backend blood-type-foods.ts (bloodType.test checks it).
 * true: processed meat, which plans never count as recommended.
 */
export const BLOOD_TYPE_LIST: readonly (readonly [string, string, boolean?])[] = [
  ['Chicken liver', '/--/'],
  ['Liver', '-//+'],
  ['Bacon', '----'],
  ['Chicken or turkey hot dogs', '/--/'],
  ['Hot dogs', '-/-+', true],
  ['Processed meat', '-/-+', true],
  ['Pork', '----'],
  ['Beef', '-/-+'],
  ['Chicken or turkey', '/--/'],
  ['Shrimp', '---/'],
  ['Dark meat fish', '+++/'],
  ['Canned tuna', '//+/'],
  ['White fish', '++++'],
  ['Soy milk', '+-//'],
  ['Skim milk', '-+/-'],
  ['Whole milk', '-+--'],
  ['Cottage cheese', '-++-'],
  ['Cream cheese', '-//-'],
  ['Cheese', '/++/'],
  ['Yogurt', '/++-'],
  ['Tofu', '+-+/'],
  ['Butter', '-/-/'],
  ['Milk', '-+/-'],
  ['Mixed vegetables', '++++'],
  ['Green beans', '+///'],
  ['Beans', '+-/-'],
  ['Broccoli', '++++'],
  ['Cauliflower', '/++-'],
  ['Brussels sprouts', '/+//'],
  ['Cabbage', '-+//'],
  ['Kale', '++++'],
  ['Spinach', '+//+'],
  ['Romaine lettuce', '+//+'],
  ['Carrots', '++//'],
  ['Celery', '+/+/'],
  ['Green peppers', '-+-/'],
  ['Red peppers', '-+-+'],
  ['Tomatoes', '--//'],
  ['Onions', '+//+'],
  ['Okra', '+//+'],
  ['Eggplant', '-++/'],
  ['Sweet potatoes or yams', '-++/'],
  ['Potato chips', '-//-'],
  ['Potatoes', '-//-'],
  ['Cucumber', '//+-'],
  ['Olives', '----'],
  ['Beets', '/++/'],
  ['Avocado', '/---'],
  ['Corn or tortilla chips', '/---'],
  ['Tortillas', '///-'],
  ['Cold cereal', '/-/-'],
  ['Corn', '/---'],
  ['Oatmeal', '+++/'],
  ['Oat bran', '+++/'],
  ['Rice', '//+/'],
  ['Whole grain pasta', '--/-'],
  ['Pasta', '///-'],
  ['Barley', '///-'],
  ['Bulgur', '/-/-'],
  ['Other grains', '///-'],
  ['Crackers', '///-'],
  ['Muffins', '-//-'],
  ['Bagels', '///-'],
  ['Biscuits', '///-'],
  ['Dark bread', '/-//'],
  ['White bread', '///-'],
  ['Grapefruit', '+/+/'],
  ['Oranges', '-/--'],
  ['Grapes', '/++/'],
  ['Prunes', '+//+'],
  ['Bananas', '-+-+'],
  ['Cantaloupe', '///-'],
  ['Honeydew', '-//-'],
  ['Watermelon', '/++/'],
  ['Blueberries', '+//+'],
  ['Cranberries', '+++/'],
  ['Dried apricots', '+///'],
  ['Tropical fruit', '-++/'],
];

/** Foods the API names (ch.122). */
export const BLOOD_TYPE_FOOD_NAMES = BLOOD_TYPE_LIST.map(([food]) => food);

/** What the list says for one type, as plans use it. */
export function bloodTypeList(type: string) {
  const column = (BLOOD_TYPES as readonly string[]).indexOf(type);
  const pick = (mark: string) => BLOOD_TYPE_LIST.filter(([, marks, processed]) => marks[column] === mark && !(mark === '+' && processed)).map(([food]) => food);
  return {
    recommended: pick('+'), avoid: pick('-'),
    processedMeat: BLOOD_TYPE_LIST.filter(([, marks, processed]) => processed && marks[column] === '+').map(([food]) => food),
  };
}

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
      {value && <BloodTypeListView type={value} />}
    </div>
  );
}

/** Ch.161: what the list of the chosen type says, so the choice is not a blind one. */
export function BloodTypeListView({ type }: { type: string }) {
  const list = bloodTypeList(type);
  return (
    <div className="callout blood-type-list" data-blood-type-list>
      <p className="small"><b>{t('Preferred for type {type}:', { type })}</b> {names(list.recommended)}.</p>
      <p className="small"><b>{t('Limited for type {type}:', { type })}</b> {names(list.avoid)}.</p>
      {list.processedMeat.length > 0 && (
        <p className="small muted">
          {t('The list also recommends {foods} for this type; plans never prefer processed meat.', { foods: names(list.processedMeat) })}
        </p>
      )}
      <p className="small muted">
        {t('Foods not named here are neutral on the list. A plan prefers dishes with more foods to eat and fewer to limit only when your targets allow it.')}{' '}
        {t('Source:')} <a href={SOURCES.wang2014.url} target="_blank" rel="noreferrer">{t('Wang et al. 2014, Appendix S1')}</a>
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
