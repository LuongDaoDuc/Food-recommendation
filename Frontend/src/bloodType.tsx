import type { BloodTypeFoods } from './api/endpoints';
import { InfoToggle } from './info';
import { locale, num, t } from './i18n';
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

/** Measures of Wang 2014, Tables 2-5. */
const MEASURES = {
  bmi: 'Body mass index (kg/m²)',
  waist: 'Waist circumference (cm)',
  sbp: 'Systolic blood pressure (mm Hg)',
  dbp: 'Diastolic blood pressure (mm Hg)',
  cholesterol: 'Total cholesterol (mmol/L)',
  hdl: 'HDL cholesterol (mmol/L)',
  triglycerides: 'Triglycerides (mmol/L)',
  insulin: 'Fasting insulin (pmol/L)',
  homaIr: 'HOMA-IR (insulin resistance)',
  homaBeta: 'HOMA-Beta (beta-cell function)',
} as const;

/** One row: measure, mean of the third least like the list, of the third most like it, decimals, P (lt = "below"). */
type StudyRow = readonly [keyof typeof MEASURES, number, number, number, number, boolean?];

interface BloodTypeStudy {
  /** What the book claims for the type, as Wang 2014 (Introduction) describes it. */
  claim: string;
  /** What Wang 2014 found for people eating closer to the list (Results, Discussion). */
  finding: string;
  table: string;
  /** Measures with P < 0.05 in that table. */
  rows: readonly StudyRow[];
}

/**
 * Ch.167: Wang 2014 (Wang2014_full.md). Means are the lowest (T1) and highest (T3) thirds of the
 * diet score, adjusted for age, sex, ethnic group and energy; every person scored on every list.
 */
export const BLOOD_TYPE_STUDY: Record<(typeof BLOOD_TYPES)[number], BloodTypeStudy> = {
  A: {
    claim: 'The book says type A arose when people settled down to farm, so type A should thrive on a vegetarian diet.',
    finding: 'People who ate closest to the type A list had lower BMI, waist size, blood pressure, cholesterol, triglycerides and insulin. The authors relate this to more fruit and vegetables and less meat, as health agencies advise.',
    table: 'Table 2',
    rows: [
      ['bmi', 23.7, 23.1, 1, 0.03], ['waist', 77.0, 75.6, 1, 0.02], ['sbp', 117.6, 115.4, 1, 0.001, true],
      ['dbp', 70.4, 69.4, 1, 0.009], ['cholesterol', 4.26, 4.14, 2, 0.02], ['triglycerides', 1.0, 0.92, 2, 0.005],
      ['insulin', 52.7, 46.3, 1, 0.002], ['homaIr', 1.61, 1.41, 2, 0.002], ['homaBeta', 111.7, 101.2, 1, 0.007],
    ],
  },
  B: {
    claim: 'The book says type B began in nomadic tribes, so type B should benefit from milk and dairy foods.',
    finding: 'Eating closer to the type B list was not clearly linked to any measure: HDL cholesterol differed overall, but no third differed from another.',
    table: 'Table 3',
    rows: [['hdl', 1.47, 1.43, 2, 0.04]],
  },
  AB: {
    claim: 'The book says type AB should eat a diet between those for types A and B.',
    finding: 'People who ate closest to the type AB list had lower blood pressure, cholesterol, triglycerides and insulin, but not a lower BMI or waist size. The authors relate this to avoiding butter and eating eggs and fish as the main animal protein (on the appendix list itself, eggs are neutral).',
    table: 'Table 4',
    rows: [
      ['sbp', 117.3, 115.5, 1, 0.006], ['dbp', 70.8, 69.4, 1, 0.02], ['cholesterol', 4.27, 4.16, 2, 0.03],
      ['triglycerides', 1.01, 0.93, 2, 0.004], ['insulin', 56.1, 45.6, 1, 0.001, true],
      ['homaIr', 1.72, 1.39, 2, 0.001, true], ['homaBeta', 119.0, 98.0, 1, 0.001, true],
    ],
  },
  O: {
    claim: 'The book says type O is the oldest blood type, from hunter-gatherers, so type O should eat a diet high in animal protein.',
    finding: 'People who ate closest to the type O list had only lower triglycerides. The authors relate this to the list being low in carbohydrate: more meat, fewer grains.',
    table: 'Table 5',
    rows: [['triglycerides', 1.04, 0.91, 2, 0.001, true]],
  },
};

const fixed = (value: number, digits: number) =>
  new Intl.NumberFormat(locale('number'), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);

/** Ch.167: why the book gives this list, and what a study measured, from Wang 2014. */
function BloodTypeStudyView({ type }: { type: string }) {
  const study = BLOOD_TYPE_STUDY[type as (typeof BLOOD_TYPES)[number]];
  if (!study) return null;
  return (
    <div data-blood-type-study>
      <p className="small"><b>{t('Why the book gives this list:')}</b> {t(study.claim)}{' '}
        {t('It also says lectins in some foods clump the blood cells of people with the wrong blood type.')}
      </p>
      <p className="small"><b>{t('What a study measured:')}</b>{' '}
        {t('In 1,455 young adults aged 20 to 29 (Toronto), everyone was scored on all four lists, whatever their own blood type.')}{' '}
        {t(study.finding)}
      </p>
      <p className="small"><b>{t('Why this is not a reason to eat by blood type:')}</b>{' '}
        {t('These links were the same whatever the person’s blood type, so eating the list of your own type gave no extra benefit. Gene studies suggest type A, not O, is the oldest blood type, and no lectin in food has been found to clump blood by ABO type.')}{' '}
        {t('The list gives no reason for each single food.')}
      </p>
      <details className="hint-details" data-blood-type-study-table>
        <summary>{t('Study results for type {type}, for reference', { type })}</summary>
        <table className="table small">
          <caption className="small muted">{t('Wang et al. 2014, {table}: means of the third of people least like the list and the third most like it, adjusted for age, sex, ethnic group and energy intake.', { table: t(study.table) })}</caption>
          <thead>
            <tr><th>{t('Measure')}</th><th>{t('Least like the list')}</th><th>{t('Most like the list')}</th><th>{'P'}</th></tr>
          </thead>
          <tbody>
            {study.rows.map(([measure, low, high, digits, p, below]) => (
              <tr key={measure}>
                <td>{t(MEASURES[measure])}</td><td>{fixed(low, digits)}</td><td>{fixed(high, digits)}</td>
                <td>{below ? '< ' : ''}{num(p, 3)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small">{t('A link seen at one point in time, in young adults; it does not show that the list causes these differences.')}</p>
      </details>
    </div>
  );
}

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
      <BloodTypeStudyView type={type} />
      <p className="small muted">
        {t('Foods not named here are neutral on the list. A plan prefers dishes with more foods to eat and fewer to limit only when your targets allow it.')}{' '}
        {t('Source:')} <a href={SOURCES.wang2014.url} target="_blank" rel="noreferrer">{t('Wang et al. 2014, Appendix S1')}</a>      </p>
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
