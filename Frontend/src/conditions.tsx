import { t } from './i18n';
import { InfoToggle } from './info';
import { SOURCES, SourceId } from './methods';
import { ChipSelect, FieldGroup, label } from './ui';

/** What a plan does with a condition. Must match health-conditions.ts in the Backend (ch.122). */
export type ConditionEffect = 'targets' | 'dishes' | 'note';

interface ConditionInfo {
  effect: ConditionEffect;
  /** What plans do, or that they do nothing. */
  plan: string;
  /** Foods the sources advise (ch.123). Only what the sources say: nothing is filled in from elsewhere. */
  eat: string;
  limit: string;
  note: string[];
  /** Each source with its short name; the full references are on /methods. */
  sources: Array<[SourceId, string]>;
}

const NOT_ADJUSTED = 'Plans are not adjusted for this.';
/** Eckel 2013, for lowering LDL cholesterol and for lowering blood pressure. */
const HEART_HEALTHY = 'Vegetables, fruit, whole grains, low-fat dairy, poultry, fish, beans and lentils, nuts, and vegetable oils other than tropical ones such as coconut and palm oil.';

/** In the order of HEALTH_CONDITIONS in the Backend. */
export const CONDITIONS: Record<string, ConditionInfo> = {
  hypertension: {
    effect: 'targets',
    plan: 'Plans keep sodium at 1,500 mg a day or less, instead of 2,000 mg.',
    eat: HEART_HEALTHY,
    limit: 'Salt and salty food, alcohol, sweets, sugary drinks and red meat.',
    note: [],
    sources: [['jones2025', 'AHA/ACC 2025'], ['eckel2013', 'AHA/ACC 2013']],
  },
  high_blood_lipids: {
    effect: 'targets',
    plan: 'Plans keep saturated fat at 6% of energy or less, instead of 10%.',
    eat: HEART_HEALTHY,
    limit: 'Food high in saturated or trans fat, red meat, sweets and sugary drinks.',
    note: [],
    sources: [['eckel2013', 'AHA/ACC 2013']],
  },
  cardiovascular: {
    effect: 'targets',
    plan: 'Plans keep sodium at 1,500 mg a day or less and saturated fat at 6% of energy or less.',
    eat: HEART_HEALTHY,
    limit: 'Salt and salty food, food high in saturated or trans fat, red meat, sweets and sugary drinks.',
    note: [],
    sources: [['eckel2013', 'AHA/ACC 2013']],
  },
  type2_diabetes: {
    effect: 'targets',
    plan: 'Plans get 50–60% of energy from carbohydrate, 20–25% from fat and 15–20% from protein, and prefer dishes with less sugar.',
    eat: 'Vegetables, beans, whole grains such as brown rice, and whole fruit instead of juice.',
    limit: 'Sweets, jam and candied fruit, honey, very sweet fruit such as jackfruit, papaya and mango, sugary drinks and alcohol.',
    note: ['If you use insulin or other medicine that lowers blood sugar, ask your doctor before you change how much carbohydrate you eat.'],
    sources: [['byt5481', '5481/QĐ-BYT']],
  },
  iron_deficiency: {
    effect: 'dishes',
    plan: 'Plans prefer dishes with more iron.',
    eat: 'Lean red meat, salmon, eggs, beans, peas, tofu, dark green leafy vegetables, dried fruit, and bread and cereals with added iron. Food rich in vitamin C, such as oranges, strawberries and tomatoes, helps your body absorb iron.',
    limit: 'Black tea, which can reduce how much iron you absorb.',
    note: ['Food only helps: the usual treatment is iron supplements, and a doctor should look for the cause.'],
    sources: [['snook2021', 'BSG 2021'], ['nhlbi_iron', 'NHLBI']],
  },
  osteoporosis: {
    effect: 'dishes',
    plan: 'Plans prefer dishes with more calcium and vitamin D.',
    eat: 'Low-fat dairy, dark green vegetables, fruit, fish eaten with its bones, and drinks with added calcium such as some soy milk. Sea fish such as salmon, mackerel and tuna give vitamin D.',
    limit: 'Alcohol, if you drink a lot.',
    note: ['Ask your doctor whether you also need supplements.'],
    sources: [['leboff2022', 'BHOF 2022']],
  },
  lactose_intolerance: {
    effect: 'dishes',
    plan: 'Dishes and side foods with dairy are left out.',
    eat: 'Food that gives calcium without lactose: canned salmon or sardines with soft bones, broccoli, leafy green vegetables, oranges, almonds, dried beans, tofu, and soy milk with added calcium. Eggs and salmon give vitamin D.',
    limit: 'Milk and milk products. Packaged food can contain them too, such as some margarine, soups, salad dressings, instant potatoes and breakfast cereals, so check the label.',
    note: ['Many people can have about 12 g of lactose at once (1 cup of milk) with mild or no symptoms. If you can, you do not need to choose this.'],
    sources: [['niddk_lactose', 'NIDDK']],
  },
  chronic_kidney_disease: {
    effect: 'note',
    plan: NOT_ADJUSTED,
    eat: 'Food from plants, more than food from animals.',
    limit: 'Salt (less than 5 g a day), ultra-processed food and a lot of protein.',
    note: [
      'Plans can contain more protein than is advised when your eGFR is below 60 (0.8 g per kg of body weight a day).',
      'Ask your kidney doctor or a dietitian before you follow a plan, also about potassium: some people with kidney disease must limit vegetables and fruit that are rich in it.',
    ],
    sources: [['kdigo2024', 'KDIGO 2024'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  gout: {
    effect: 'note',
    plan: NOT_ADJUSTED,
    eat: 'Vegetables, fruit, whole grains, low-fat or fat-free dairy, and poultry.',
    limit: 'Alcohol and nonalcoholic beer, organ meats such as liver and kidney, red meat, shellfish such as shrimp and lobster, sardines, anchovies, and drinks with sugar or high-fructose corn syrup.',
    note: ['If you have overweight, losing weight can lower your uric acid.'],
    sources: [['fitzgerald2020', 'ACR 2020'], ['niams_gout', 'NIAMS']],
  },
  fatty_liver: {
    effect: 'note',
    plan: NOT_ADJUSTED,
    eat: 'Food with little or no processing, similar to a Mediterranean diet: vegetables, fruit (not juice), low-fat dairy, nuts, olive oil, beans and lentils, fish and poultry.',
    limit: 'Sugary drinks, processed meat, ultra-processed food and alcohol.',
    note: ['If you have overweight, losing at least 5% of your weight reduces liver fat.'],
    sources: [['easl2024', 'EASL 2024']],
  },
  reflux_gastritis: {
    effect: 'note',
    plan: 'Plans are not adjusted for this, because the foods that cause symptoms differ between people. Swap the dishes that cause yours.',
    eat: 'The sources do not name foods to eat more of.',
    limit: 'Only what gives you symptoms. Often named for reflux: citrus fruit, tomatoes, alcohol, chocolate, coffee, high-fat food, mint and spicy food.',
    note: [
      'With reflux at night, finish eating at least 3 hours before you lie down.',
      'Food does not play an important part in most cases of gastritis.',
    ],
    sources: [['niddk_gerd', 'NIDDK (reflux)'], ['niddk_gastritis', 'NIDDK (gastritis)']],
  },
  kidney_stones: {
    effect: 'note',
    plan: 'Plans are not adjusted for this, because the advice depends on the type of stone.',
    eat: 'Enough to drink, mainly water, unless you have kidney failure, and enough calcium from food. Beans, dried peas and lentils can replace some of the meat.',
    limit: 'Salt and salty packaged food. After calcium oxalate stones also spinach, rhubarb, nuts, peanuts and wheat bran. Your doctor may also tell you to eat less meat, fish, eggs and dairy.',
    note: ['Side foods often include spinach and nuts, which are high in oxalate. If you had calcium oxalate stones, swap them.'],
    sources: [['niddk_stones', 'NIDDK']],
  },
};

const NOT_MEDICAL = 'Choose only conditions a doctor has told you that you have. This app does not replace medical advice.';

const LISTS_ARE_ADVICE = 'The lists of foods are advice from the sources. Plans do not check dishes against them, and your own allergies and restrictions still come first.';
const MAY_DISAGREE = 'The advice for two conditions can disagree. Ask your doctor which one to follow.';

/** The rows of a condition: name of the row, sentences. */
const rows = ({ plan, eat, limit, note }: ConditionInfo): Array<[string, string[]]> => {
  const all: Array<[string, string[]]> = [[t('In your plans'), [plan]], [t('Eat more'), [eat]], [t('Eat less'), [limit]], [t('Keep in mind'), note]];
  return all.filter(([, sentences]) => sentences.length > 0);
};

const general = (known: readonly string[]): string[] =>
  known.length === 0 ? [] : known.length === 1 ? [LISTS_ARE_ADVICE] : [LISTS_ARE_ADVICE, MAY_DISAGREE];

/** For each chosen condition: what plans do, what to eat more of and limit, with the sources. */
export function ConditionNotes({ conditions }: { conditions: readonly string[] }) {
  const known = conditions.filter((condition) => CONDITIONS[condition]);
  return (
    <div className="condition-notes" data-condition-notes>
      {known.map((condition) => (
        <section key={condition} className="condition-box" data-condition={condition} aria-label={label(condition)}>
          <p className="condition-name">{label(condition)}</p>
          <dl>
            {rows(CONDITIONS[condition]).map(([name, sentences]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{sentences.map((sentence) => t(sentence)).join(' ')}</dd>
              </div>
            ))}
            <div>
              <dt>{t('Sources')}</dt>
              <dd className="condition-sources">
                {CONDITIONS[condition].sources.map(([id, name]) => (
                  <a key={id} href={SOURCES[id].url} target="_blank" rel="noreferrer">{name}</a>
                ))}
              </dd>
            </div>
          </dl>
        </section>
      ))}
      {general(known).map((sentence) => <p key={sentence} className="small">{t(sentence)}</p>)}
    </div>
  );
}

/** The same notes as plain lines, for the downloaded files. */
export const conditionNoteTexts = (conditions: readonly string[]): string[] => {
  const known = conditions.filter((condition) => CONDITIONS[condition]);
  return [
    ...known.flatMap((condition) => rows(CONDITIONS[condition])
      .map(([name, sentences]) => `${label(condition)}, ${name}: ${sentences.map((sentence) => t(sentence)).join(' ')}`)),
    ...general(known).map((sentence) => t(sentence)),
  ];
};

/** In the body metrics form: nothing is chosen at first, and each choice says what it does. */
export function ConditionsField({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
  return (
    <div data-conditions-field>
      <FieldGroup label={t('Health conditions (optional)')} hint={t(NOT_MEDICAL)}>
        <ChipSelect options={Object.keys(CONDITIONS)} value={value} onChange={onChange} />
      </FieldGroup>
      {value.length > 0 && <ConditionNotes conditions={value} />}
    </div>
  );
}

/** Above the days of a plan: conditions the plan does not follow must not be missed. */
export function UnadjustedConditions({ conditions }: { conditions: readonly string[] }) {
  const names = conditions.filter((condition) => CONDITIONS[condition]?.effect === 'note').map((condition) => label(condition));
  if (names.length === 0) return null;
  return (
    <div className="callout warn" data-unadjusted-conditions>
      <p>
        <b>{t('This plan is not adjusted for: {conditions}.', { conditions: names.join(', ') })}</b>{' '}
        {t('Read the notes below the plan and ask your doctor or a dietitian before you follow it.')}
      </p>
    </div>
  );
}

/** In the notes of a plan. */
export function PlanConditions({ conditions }: { conditions: readonly string[] }) {
  if (conditions.length === 0) return null;
  return (
    <div className="small" data-plan-conditions>
      <p>{t('Made for the health conditions you chose:')}</p>
      <ConditionNotes conditions={conditions} />
      <div className="plan-tools"><InfoToggle topic="conditions" label={t('About health conditions')} /></div>
    </div>
  );
}
