import { ReactNode, useState } from 'react';
import type { LimitedFoods } from './api/endpoints';
import { num, t } from './i18n';
import { InfoToggle } from './info';
import { SOURCES, SourceId } from './methods';
import { ChipSelect, Field, FieldGroup, label } from './ui';

/** What a plan does with a condition. Must match health-conditions.ts in the Backend (ch.122). */
export type ConditionEffect = 'targets' | 'dishes' | 'blocked';

interface ConditionInfo {
  effect: ConditionEffect;
  /** What plans do, or that none is made. */
  plan: string;
  /** Foods the sources advise (ch.123), '' when they name none. Only what the sources say: nothing is filled in from elsewhere. */
  eat: string;
  limit: string;
  note: string[];
  /** Each source with its short name; the full references are on /methods. */
  sources: Array<[SourceId, string]>;
}

/** Eckel 2013, for lowering LDL cholesterol and for lowering blood pressure. */
const HEART_HEALTHY = 'Vegetables, fruit, whole grains, low-fat dairy, poultry, fish, beans and lentils, nuts, and vegetable oils other than tropical ones such as coconut and palm oil.';

/**
 * In the order of HEALTH_CONDITIONS in the Backend. Gout and fatty liver (ch.127): the planner
 * starts without the foods to limit (buildWithoutLimitedFoods), but the targets come first.
 */
export const CONDITIONS: Record<string, ConditionInfo> = {
  hypertension: {
    effect: 'targets',
    plan: 'Plans keep sodium at 1,500 mg a day or less, instead of 2,000 mg. They avoid red meat, alcohol and sugary drinks, and prefer less sugar. They look for 3,500 mg of potassium a day, but not with kidney disease.',
    eat: HEART_HEALTHY,
    limit: 'Salt and salty food, alcohol, sweets, sugary drinks and red meat.',
    note: ['If you have kidney disease or take medicine that raises potassium, ask your doctor before you eat more of it. With kidney disease, plans do not look for more potassium.'],
    sources: [['jones2025', 'AHA/ACC 2025'], ['eckel2013', 'AHA/ACC 2013'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  high_blood_lipids: {
    effect: 'targets',
    plan: 'Plans keep saturated fat at 6% of energy or less, instead of 10%. They avoid red meat and sugary drinks, and prefer dishes with less sugar.',
    eat: HEART_HEALTHY,
    limit: 'Food high in saturated or trans fat, red meat, sweets and sugary drinks.',
    note: [],
    sources: [['eckel2013', 'AHA/ACC 2013']],
  },
  cardiovascular: {
    effect: 'targets',
    plan: 'Plans keep sodium at 1,500 mg a day or less and saturated fat at 6% of energy or less. They avoid red meat and sugary drinks, and prefer dishes with less sugar.',
    eat: HEART_HEALTHY,
    limit: 'Salt and salty food, food high in saturated or trans fat, red meat, sweets and sugary drinks.',
    note: [],
    sources: [['eckel2013', 'AHA/ACC 2013']],
  },
  type2_diabetes: {
    effect: 'targets',
    plan: 'Plans get 50–60% of energy from carbohydrate, 20–25% from fat and 15–20% from protein. They avoid red meat, processed meat, alcohol and sugary drinks, and prefer dishes with less sugar.',
    eat: 'Vegetables, beans, whole grains such as brown rice, and whole fruit instead of juice.',
    limit: 'Sweets, jam and candied fruit, honey, very sweet fruit such as jackfruit, papaya and mango, sugary drinks, alcohol, red meat and processed meat.',
    note: ['If you use insulin or other medicine that lowers blood sugar, ask your doctor before you change how much carbohydrate you eat.'],
    sources: [['byt5481', '5481/QĐ-BYT'], ['ada2027', 'ADA 2027']],
  },
  iron_deficiency: {
    effect: 'dishes',
    plan: 'Plans look for 1.5 times the usual daily need for iron, prefer dishes with more iron and vitamin C, and avoid dishes with black tea.',
    eat: 'Lean red meat, salmon, eggs, beans, peas, tofu, dark green leafy vegetables, dried fruit, and bread and cereals with added iron. Food rich in vitamin C, such as oranges, strawberries and tomatoes, helps your body absorb iron.',
    limit: 'Black tea, which can reduce how much iron you absorb.',
    note: ['Food only helps: the usual treatment is iron supplements, and a doctor should look for the cause.'],
    sources: [['snook2021', 'BSG 2021'], ['nhlbi_iron', 'NHLBI']],
  },
  osteoporosis: {
    effect: 'dishes',
    plan: 'Plans look for 1,200 mg of calcium and 20 µg (800 units) of vitamin D a day, and prefer dishes with more of them.',
    eat: 'Low-fat dairy, dark green vegetables, fruit, fish eaten with its bones, and drinks with added calcium such as some soy milk. Sea fish such as salmon, mackerel and tuna give vitamin D.',
    limit: 'Alcohol, if you drink a lot (more than 2 drinks a day for women or 3 for men).',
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
    effect: 'targets',
    plan: 'Plans keep protein at 1.3 g per kg of body weight a day or less, and sodium at 2,000 mg or less. They avoid processed meat, alcohol and sugary drinks.',
    eat: 'Food from plants, more than food from animals.',
    limit: 'Salt (less than 5 g a day), processed and ultra-processed food, sugary drinks, alcohol and a lot of protein.',
    note: [
      'From stage 3 (eGFR below 60) the advice is about 0.8 g of protein per kg a day. Ask your doctor for your stage and choose it.',
      'Plans limit potassium or phosphorus only when you choose it, because that depends on your blood tests. Ask your kidney doctor whether you need it.',
    ],
    sources: [['kdigo2024', 'KDIGO 2024'], ['byt2388', '2388/QĐ-BYT'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  gout: {
    effect: 'dishes',
    plan: 'Plans avoid alcohol, red meat, organ meats, shellfish, sardines, anchovies and sugary drinks, also in side foods.',
    eat: 'Vegetables, fruit, whole grains, low-fat or fat-free dairy, and poultry.',
    limit: 'Alcohol and nonalcoholic beer, organ meats such as liver and kidney, red meat, shellfish such as shrimp and lobster, sardines, anchovies, and drinks with sugar or high-fructose corn syrup.',
    note: ['If you have overweight, losing weight can lower your uric acid.'],
    sources: [['fitzgerald2020', 'ACR 2020'], ['niams_gout', 'NIAMS']],
  },
  fatty_liver: {
    effect: 'dishes',
    plan: 'Plans avoid processed meat, alcohol and sugary drinks, and prefer dishes with less sugar.',
    eat: 'Food with little or no processing, similar to a Mediterranean diet: vegetables, fruit (not juice), low-fat dairy, nuts, olive oil, beans and lentils, fish and poultry.',
    limit: 'Sugary drinks, processed meat, ultra-processed food and alcohol.',
    note: [
      'If you have overweight, losing at least 5% of your weight reduces liver fat.',
      'Plans cannot tell ultra-processed food from the names of the ingredients, so check the labels yourself.',
    ],
    sources: [['easl2024', 'EASL 2024']],
  },
  reflux_gastritis: {
    effect: 'dishes',
    plan: 'Plans avoid citrus fruit, tomatoes, alcohol, chocolate, coffee, tea, mint and spicy food. Fat stays at 30% of energy or less.',
    eat: 'The sources do not name foods to eat more of.',
    limit: 'Only what gives you symptoms. Often named for reflux: citrus fruit, tomatoes, alcohol, chocolate, coffee, high-fat food, mint and spicy food.',
    note: [
      'These foods do not cause symptoms in everyone. You can still eat one that does you no harm.',
      'With reflux at night, finish eating at least 3 hours before you lie down.',
      'Food does not play an important part in most cases of gastritis.',
    ],
    sources: [['niddk_gerd', 'NIDDK (reflux)'], ['niddk_gastritis', 'NIDDK (gastritis)']],
  },
  kidney_stones: {
    effect: 'targets',
    plan: 'Plans keep protein at 0.8–1.0 g per kg of normal body weight a day and sodium at 2,000 mg or less. They avoid organ meats, alcohol and sugary drinks.',
    eat: 'Enough to drink, mainly water, unless you have kidney failure, and enough calcium from food. Beans, dried peas and lentils can replace some of the meat.',
    limit: 'Salt, salty packaged food, alcohol and sugary drinks. After calcium oxalate stones also spinach, rhubarb, nuts, peanuts and wheat bran. Your doctor may also tell you to eat less meat, fish, eggs and dairy.',
    note: [
      'Ask your doctor which type of stone you had and choose it, because the foods to leave out depend on it.',
    ],
    sources: [['niddk_stones', 'NIDDK'], ['siener2021', 'Siener 2021']],
  },
  calcium_oxalate_stones: {
    effect: 'targets',
    plan: 'Plans leave out spinach, rhubarb, sorrel, Swiss chard, nuts, peanuts and wheat bran, and look for 1,200 mg of calcium a day. They avoid organ meats, alcohol and sugary drinks, and keep protein at 0.8–1.0 g per kg of normal body weight a day and sodium at 2,000 mg or less.',
    eat: 'Enough to drink, mainly water, unless you have kidney failure, and enough calcium from food. Beans, dried peas and lentils can replace some of the meat.',
    limit: 'Salt, salty packaged food, alcohol, sugary drinks, spinach, rhubarb, nuts, peanuts and wheat bran. Your doctor may also tell you to eat less meat, fish, eggs and dairy.',
    note: ['Sweet potatoes, beetroot and okra also contain oxalate, and plans do not leave them out. Ask your doctor how much oxalate you can eat.'],
    sources: [['niddk_stones', 'NIDDK'], ['siener2021', 'Siener 2021']],
  },
  uric_acid_stones: {
    effect: 'targets',
    plan: 'Plans keep protein at 0.8–1.0 g per kg of normal body weight a day. They avoid red meat, organ meats, shellfish, sardines, anchovies, alcohol and sugary drinks.',
    eat: 'Enough to drink, mainly water, unless you have kidney failure, and enough calcium from food. Beans, dried peas and lentils can replace some of the meat.',
    limit: 'Red meat, organ meats, shellfish, sardines, anchovies, other food rich in purines, alcohol and sugary drinks. Your doctor may also tell you to eat less chicken, fish, eggs and dairy.',
    note: [
      'If you have overweight, losing weight is especially important after uric acid stones.',
    ],
    sources: [['niddk_stones', 'NIDDK'], ['siener2021', 'Siener 2021'], ['niams_gout', 'NIAMS']],
  },
  ckd_stage_1_2: {
    effect: 'targets',
    plan: 'Plans keep protein at 1.3 g per kg of body weight a day or less, and sodium at 2,000 mg or less. They avoid processed meat, alcohol and sugary drinks.',
    eat: 'Food from plants, more than food from animals.',
    limit: 'Salt (less than 5 g a day), processed and ultra-processed food, sugary drinks, alcohol and a lot of protein.',
    note: [
      'Plans limit potassium or phosphorus only when you choose it, because that depends on your blood tests. Ask your kidney doctor whether you need it.',
    ],
    sources: [['kdigo2024', 'KDIGO 2024'], ['byt2388', '2388/QĐ-BYT'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  ckd_stage_3_5: {
    effect: 'targets',
    plan: 'Plans keep protein at 0.7–0.8 g per kg of body weight a day, whatever your goal, and sodium at 2,000 mg or less. They avoid processed meat, alcohol and sugary drinks.',
    eat: 'Food from plants, more than food from animals.',
    limit: 'Salt (less than 5 g a day), processed and ultra-processed food, sugary drinks, alcohol and a lot of protein.',
    note: [
      'Eating this little protein needs the guidance of a doctor or dietitian, so that you do not lose muscle or eat too little.',
      'Plans limit potassium or phosphorus only when you choose it, because that depends on your blood tests. Ask your kidney doctor whether you need it.',
    ],
    sources: [['kdigo2024', 'KDIGO 2024'], ['byt2388', '2388/QĐ-BYT'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  ckd_dialysis: {
    effect: 'blocked',
    plan: 'No meal plan is made. The numbers of our sources are for people who are not on dialysis, so follow the diet of your kidney care team.',
    eat: 'What your kidney care team tells you.',
    limit: 'Salt (less than 5 g a day), processed and ultra-processed food, sugary drinks, alcohol and a lot of protein.',
    note: [],
    sources: [['kdigo2024', 'KDIGO 2024'], ['byt2388', '2388/QĐ-BYT'], ['medlineplus_potassium', 'MedlinePlus']],
  },
  ckd_limit_potassium: {
    effect: 'dishes',
    plan: 'Plans prefer dishes with less potassium and no longer look for more of it. Side foods have at most 200 mg of potassium as served, and never nuts, seeds, raw carrots or dried fruit. White rice, rice noodles, pasta, white bread and applesauce can be side foods too, because they have little potassium and protein. If you enter the amount your doctor gave, plans are made to stay within it and show the potassium of each day.',
    eat: 'Small portions of food low in potassium, such as apples, blueberries, grapes, cabbage, cauliflower, cucumber, lettuce, rice and pasta.',
    limit: 'Food high in potassium, such as bananas, oranges, dried fruit, potatoes, tomatoes, spinach, beans, nuts and milk. Also salt substitutes, and food with potassium chloride on the label.',
    note: [
      'Choose this only when a doctor or dietitian told you to. The Ministry of Health of Viet Nam advises less potassium only in stages 4 and 5.',
      'Without an amount from your doctor, plans promise no amount a day. With one, the figures are still estimates from USDA data. Calcium and vitamin D are harder to reach, and more days can miss their targets.',
    ],
    sources: [['kdigo2024', 'KDIGO 2024'], ['byt2388', '2388/QĐ-BYT'], ['niddk_ckd', 'NIDDK'], ['nkf_potassium', 'National Kidney Foundation']],
  },
  ckd_limit_phosphorus: {
    effect: 'dishes',
    plan: 'Plans leave out dairy, nuts and peanuts, as well as the processed meat they avoid with kidney disease.',
    eat: '',
    limit: 'Dairy, some nuts such as almonds, a lot of protein, and packaged food with added phosphorus.',
    note: [
      'Choose this only when a doctor or dietitian told you to.',
      'Recipes do not state their phosphorus, so plans cannot show an amount. Without dairy, calcium is harder to reach, and more days can miss their targets.',
    ],
    sources: [['byt2388', '2388/QĐ-BYT'], ['niddk_ckd', 'NIDDK']],
  },
};

export const NOT_MEDICAL = 'Choose only conditions a doctor has told you that you have. This app does not replace medical advice.';

const LISTS_ARE_ADVICE = 'The lists of foods are advice from the sources. Plans only check for the foods named in the row “In your plans”. A food they avoid is only used when a day cannot reach its targets otherwise, and the plan then names it. Your own allergies and restrictions still come first.';
const MAY_DISAGREE = 'The advice for two conditions can disagree. Ask your doctor which one to follow.';

const DAIRY_FREE_BONES = 'Dairy is left out for lactose intolerance, so calcium for osteoporosis has to come from other food and is harder to reach.';

/** Foods to limit as the API names them (ch.127); must match LIMITED_FOOD_RULES and REFLUX_RULES in Backend condition-foods.ts. */
export const LIMITED_FOOD_NAMES = [
  'Alcohol', 'Sugary drinks', 'Black tea', 'Organ meats', 'Sardines or anchovies', 'Shellfish', 'Processed meat', 'Pork', 'Beef', 'Lamb or game',
  'Citrus fruit', 'Tomatoes', 'Chocolate', 'Coffee or tea', 'Mint', 'Spicy food',
];

/**
 * Ch.127: two conditions whose advice goes against each other, and what plans
 * do then: what one condition limits always beats what the other prefers
 * (condition-foods.ts and condition-points.ts in the Backend).
 */
const RED_MEAT_FOR_IRON = 'Red meat is rich in iron, but the other condition is a reason to eat less of it. Plans avoid red meat and look for iron in other dishes.';
export const CONFLICTS: ReadonlyArray<{ pair: readonly [string, string]; text: string }> = [
  {
    pair: ['iron_deficiency', 'gout'],
    text: 'Red meat and organ meats are rich in iron, but with gout you should eat less of them. Plans follow the advice for gout and look for iron in other dishes.',
  },
  {
    pair: ['iron_deficiency', 'chronic_kidney_disease'],
    text: 'Red meat is rich in iron, but with kidney disease you should not eat a lot of protein. Plans follow the protein limit of kidney disease and look for iron in dishes without red meat or organ meats.',
  },
  {
    pair: ['type2_diabetes', 'chronic_kidney_disease'],
    text: 'For diabetes plans give 15–20% of energy as protein. With kidney disease that can be too much, so the lower limit for your stage is used, and carbohydrate makes up the rest.',
  },
  {
    pair: ['hypertension', 'chronic_kidney_disease'],
    text: 'More potassium helps to lower blood pressure, but with kidney disease it can build up in the blood. Plans do not look for more potassium.',
  },
  ...['osteoporosis', 'calcium_oxalate_stones'].map((other) => ({
    pair: [other, 'ckd_limit_phosphorus'] as const,
    text: 'You need enough calcium, but dairy is left out to limit phosphorus. Plans look for calcium in other food, and it is harder to reach.',
  })),
  ...['hypertension', 'high_blood_lipids', 'cardiovascular', 'type2_diabetes', 'uric_acid_stones']
    .map((other) => ({ pair: ['iron_deficiency', other] as const, text: RED_MEAT_FOR_IRON })),
];

/** From this many conditions a doctor is asked for first. Our own choice: no source gives a number. */
export const MANY_CONDITIONS = 3;

/** The type of stone and the stage of kidney disease: asked for under the chips, sent together with their condition. */
export const SUBTYPES: Record<string, { question: string; unknown: string; hint: string; options: Array<[string, string]> }> = {
  chronic_kidney_disease: {
    question: 'Stage of your kidney disease',
    unknown: 'I do not know my stage',
    hint: 'Your doctor gives the stage from a blood test (eGFR).',
    options: [
      ['ckd_stage_1_2', 'Stage 1 or 2 (eGFR 60 or more)'],
      ['ckd_stage_3_5', 'Stage 3 to 5, not on dialysis (eGFR below 60)'],
      ['ckd_dialysis', 'On dialysis'],
    ],
  },
  kidney_stones: {
    question: 'Type of your kidney stones',
    unknown: 'Another type, or I do not know',
    hint: 'Choose a type only when a doctor has found it.',
    options: [['calcium_oxalate_stones', 'Calcium oxalate'], ['uric_acid_stones', 'Uric acid']],
  },
};
/** Ch.128: what a doctor may have added for a condition. Ticked under its type, next to it and not instead of it. */
const ADVICE: Record<string, { question: string; options: Array<[string, string]> }> = {
  chronic_kidney_disease: {
    question: 'Has your doctor told you to eat less of these? (optional)',
    options: [['ckd_limit_potassium', 'Less potassium'], ['ckd_limit_phosphorus', 'Less phosphorus']],
  },
};
const parents = (groups: Record<string, { options: Array<[string, string]> }>) =>
  new Map(Object.entries(groups).flatMap(([parent, { options }]) => options.map(([key]) => [key, parent] as const)));
const PARENT = parents(SUBTYPES);
const ADVISED = parents(ADVICE);

/** The conditions as a person counts them: a stage or a type stands for its condition and is not one more. */
export const namedConditions = (conditions: readonly string[]): string[] => conditions.filter((condition) =>
  CONDITIONS[condition] && !ADVISED.has(condition) && !conditions.some((other) => PARENT.get(other) === condition));

/** The boxes to show: the conditions, and the advice of a doctor after them. */
const shownConditions = (conditions: readonly string[]): string[] =>
  [...namedConditions(conditions), ...conditions.filter((condition) => ADVISED.has(condition))];

const conflictsOf = (conditions: readonly string[]) =>
  CONFLICTS.filter(({ pair }) => pair.every((condition) => conditions.includes(condition)));

export const needsDoctor = (conditions: readonly string[]): boolean =>
  namedConditions(conditions).length >= MANY_CONDITIONS || conflictsOf(conditions).length > 0
  // Ch.128: kidney disease alone too, since the plan gives less protein than usual.
  || conditions.includes('chronic_kidney_disease');

/** Ch.128: no plan is made (the Backend refuses it too). */
const noPlanFor = (conditions: readonly string[]) => conditions.some((condition) => CONDITIONS[condition]?.effect === 'blocked');

const KIDNEY_WARNING = 'With kidney disease, the right amount of protein and potassium depends on your stage and your blood tests.';

/** The red warning as sentences, also for the downloaded files; empty when it is not needed. */
export const doctorWarningTexts = (conditions: readonly string[]): string[] => {
  if (!needsDoctor(conditions)) return [];
  const count = namedConditions(conditions).length;
  return [
    t('See a doctor before you follow a meal plan.'),
    t('This app only gives suggestions for reference. It cannot replace a doctor who knows your conditions, test results and medicine.'),
    ...(count >= MANY_CONDITIONS
      ? [t('You chose {n} health conditions. The more conditions you have, the less a general rule fits you.', { n: count })] : []),
    ...(conditions.includes('chronic_kidney_disease')
      ? [t(noPlanFor(conditions) ? CONDITIONS.ckd_dialysis.plan : KIDNEY_WARNING)] : []),
    // Pairs with the same text share one line.
    ...[...new Set(conflictsOf(conditions).map(({ text }) => text))].map((text) => {
      const named = new Set(conflictsOf(conditions).filter((conflict) => conflict.text === text).flatMap(({ pair }) => pair));
      return `${[...named].map((condition) => label(condition)).join(' + ')}: ${t(text)}`;
    }),
  ];
};

/** Ch.127 (asked for by the user): many conditions, or two whose advice disagrees. */
export function DoctorWarning({ conditions, children }: { conditions: readonly string[]; children?: ReactNode }) {
  const [title, about, ...reasons] = doctorWarningTexts(conditions);
  if (!title) return null;
  return (
    <div className="callout danger" role="status" data-doctor-warning>
      <p><b>{title}</b> {about}</p>
      {reasons.length > 0 && <ul>{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>}
      {children}
    </div>
  );
}

/**
 * The lock on making a plan: closed until the person ticks the box, and closed
 * again when the conditions change.
 */
export function useDoctorGate(conditions: readonly string[]) {
  const [accepted, setAccepted] = useState<string | null>(null);
  const key = [...conditions].sort().join();
  const refused = noPlanFor(conditions);
  const needed = needsDoctor(conditions) && !refused;
  return {
    needed,
    locked: refused || (needed && accepted !== key),
    accepted: accepted === key,
    accept: (on: boolean) => setAccepted(on ? key : null),
  };
}

export function DoctorConsent({ gate }: { gate: ReturnType<typeof useDoctorGate> }) {
  if (!gate.needed) return null;
  return (
    <label className="inline doctor-consent" data-doctor-consent>
      <input type="checkbox" checked={gate.accepted} onChange={(e) => gate.accept(e.target.checked)} />
      <span>{t('I understand that the plan is only for reference, and I will ask a doctor before I follow it. Tick this to unlock the button below.')}</span>
    </label>
  );
}

/** The rows of a condition: name of the row, sentences. */
const rows = ({ plan, eat, limit, note }: ConditionInfo): Array<[string, string[]]> => {
  const all: Array<[string, string[]]> = [[t('In your plans'), [plan]], [t('Eat more'), eat ? [eat] : []], [t('Eat less'), [limit]], [t('Keep in mind'), note]];
  return all.filter(([, sentences]) => sentences.length > 0);
};

export const generalNotes = (known: readonly string[]): string[] =>
  known.length === 0 ? [] : [
    LISTS_ARE_ADVICE,
    ...(known.filter((condition) => !ADVISED.has(condition)).length > 1 ? [MAY_DISAGREE] : []),
    ...(known.includes('lactose_intolerance') && known.includes('osteoporosis') ? [DAIRY_FREE_BONES] : []),
  ];

/** One condition: what plans do, what to eat more of and limit, with the sources. `heading`: on the page about conditions. */
export function ConditionBox({ condition, heading = false }: { condition: string; heading?: boolean }) {
  return (
    <section id={heading ? condition : undefined} className="condition-box" data-condition={condition} aria-label={label(condition)}>
      {heading ? <h3 className="condition-name">{label(condition)}</h3> : <p className="condition-name">{label(condition)}</p>}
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
  );
}

/** The boxes of the chosen conditions, then what holds for all of them. */
export function ConditionNotes({ conditions }: { conditions: readonly string[] }) {
  const known = shownConditions(conditions);
  return (
    <div className="condition-notes" data-condition-notes>
      {known.map((condition) => <ConditionBox key={condition} condition={condition} />)}
      {generalNotes(known).map((sentence) => <p key={sentence} className="small">{t(sentence)}</p>)}
    </div>
  );
}

/** The same notes as plain lines, for the downloaded files. */
export const conditionNoteTexts = (conditions: readonly string[]): string[] => {
  const known = shownConditions(conditions);
  return [
    ...doctorWarningTexts(conditions),
    ...known.flatMap((condition) => rows(CONDITIONS[condition])
      .map(([name, sentences]) => `${label(condition)}, ${name}: ${sentences.map((sentence) => t(sentence)).join(' ')}`)),
    ...generalNotes(known).map((sentence) => t(sentence)),
  ];
};

/** Ch.129: must match POTASSIUM_LIMIT_MG in Backend health-conditions.ts. Only against typing errors, not advice. */
export const POTASSIUM_LIMIT_MG = { min: 1000, max: 5000 };

/** In the body metrics form: nothing is chosen at first, and each choice says what it does. */
export function ConditionsField({ value, onChange, potassiumLimitMg = null, onPotassiumLimit }: {
  value: string[]; onChange: (next: string[]) => void;
  potassiumLimitMg?: number | null; onPotassiumLimit?: (next: number | null) => void;
}) {
  // A stage or a type goes away with its condition.
  const choose = (next: string[]) => onChange(next.filter((condition) => {
    const parent = PARENT.get(condition) ?? ADVISED.get(condition);
    return parent === undefined || next.includes(parent);
  }));
  return (
    <div data-conditions-field>
      <FieldGroup label={t('Health conditions (optional)')} hint={t(NOT_MEDICAL)}>
        <ChipSelect options={Object.keys(CONDITIONS).filter((condition) => !PARENT.has(condition) && !ADVISED.has(condition))} value={value} onChange={choose} />
      </FieldGroup>
      {value.some((condition) => SUBTYPES[condition]) && (
        <div className="condition-subtypes">
          {Object.entries(SUBTYPES).filter(([parent]) => value.includes(parent)).map(([parent, { question, unknown, hint, options }]) => (
            <Field key={parent} label={t(question)} hint={t(hint)}>
              <select value={options.find(([key]) => value.includes(key))?.[0] ?? ''}
                onChange={(e) => {
                  const next = [...value.filter((condition) => PARENT.get(condition) !== parent), ...(e.target.value ? [e.target.value] : [])];
                  // No plan is made, so there is nothing left to tick below.
                  onChange(noPlanFor(next) ? next.filter((condition) => ADVISED.get(condition) !== parent) : next);
                }}>
                <option value="">{t(unknown)}</option>
                {options.map(([key, text]) => <option key={key} value={key}>{t(text)}</option>)}
              </select>
            </Field>
          ))}
        </div>
      )}
      {Object.entries(ADVICE).filter(([parent]) => value.includes(parent) && !noPlanFor(value)).map(([parent, { question, options }]) => (
        <fieldset key={parent} className="condition-advice">
          <legend>{t(question)}</legend>
          {options.map(([key, text]) => (
            <label key={key} className="inline">
              <input type="checkbox" checked={value.includes(key)}
                onChange={(e) => onChange(e.target.checked ? [...value, key] : value.filter((condition) => condition !== key))} />
              <span>{t(text)}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {onPotassiumLimit && value.includes('ckd_limit_potassium') && (
        <div className="condition-subtypes">
          <Field label={t('Most potassium a day, from your doctor (mg, optional)')}
            hint={t('From {min} to {max}. Leave it empty if your doctor gave no amount.', { min: num(POTASSIUM_LIMIT_MG.min), max: num(POTASSIUM_LIMIT_MG.max) })}>
            <input type="number" inputMode="numeric" min={POTASSIUM_LIMIT_MG.min} max={POTASSIUM_LIMIT_MG.max} value={potassiumLimitMg ?? ''}
              onChange={(e) => onPotassiumLimit(e.target.value === '' ? null : Number(e.target.value))} />
          </Field>
        </div>
      )}
      {/* A new tab: the form may hold values that are not saved yet. */}
      <p className="small conditions-guide"><a href="/conditions" target="_blank" rel="noopener">{t('Read about each condition')}</a></p>
      <DoctorWarning conditions={value} />
      {value.length > 0 && <ConditionNotes conditions={value} />}
    </div>
  );
}

const RED_MEAT = ['Pork', 'Beef', 'Lamb or game', 'Organ meats'];

/** Ch.127: foods in one dish that a source says to limit with a chosen condition, under its name. */
export function DishLimitedFoods({ limited, recipeId }: { limited: readonly LimitedFoods[]; recipeId: number }) {
  const found = limited.filter((entry) => entry.recipeId === recipeId);
  if (found.length === 0) return null;
  return (
    <div className="small dish-limited" data-limited-foods>
      {found.map(({ condition, foods }) => (
        <p key={condition}>
          {t('{condition}, eat less: {foods}', {
            // Red meat with kidney disease is limited only together with anaemia.
            condition: condition === 'chronic_kidney_disease' && foods.some((food) => RED_MEAT.includes(food)) ? `${label('iron_deficiency')} + ${label(condition)}` : label(condition),
            foods: foods.map((food) => t(food)).join(', '),
          })}
        </p>
      ))}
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
