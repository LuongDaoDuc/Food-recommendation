import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  conditionExclusions, HEALTH_CONDITIONS, HealthCondition, healthConditions, KIDNEY_DISEASE_SODIUM_MAX_MG, refusesPlans, withConditionExclusions, potassiumLimit, POTASSIUM_LIMIT_MG,
} from './health-conditions';
import { allowedSideFoods } from '../meal-plans/side-foods';
import { calculateHealthMetrics, HealthInput } from './nutrition.calculator';

const person: HealthInput = {
  gender: 'male', age: 40, heightCm: 170, weightKg: 70, activityLevel: 'moderate', goal: 'maintain',
};
const metrics = (conditions: HealthCondition[], extra: Partial<HealthInput> = {}) =>
  calculateHealthMetrics({ ...person, ...extra, conditions });

describe('health conditions (ch.122)', () => {
  const base = metrics([]);
  const kcal = base.targetDailyCalories;

  it('changes nothing without a condition, and never the calories', () => {
    expect(calculateHealthMetrics(person)).toEqual(base);
    expect(base.conditions).toEqual([]);
    for (const condition of HEALTH_CONDITIONS) expect(metrics([condition]).targetDailyCalories).toBe(kcal);
  });

  it('lowers sodium with hypertension, also in the table of needs', () => {
    const m = metrics(['hypertension']);
    expect(m.macroTargets).toEqual({ ...base.macroTargets, sodiumMaxMg: 1500 });
    expect(m.micronutrientTargets.targets.find((t) => t.nutrient === 'sodium'))
      .toMatchObject({ upperLimit: 1500, upperLimitScope: 'condition_limit' });
    // The shared table is not changed for the next person.
    expect(metrics([]).micronutrientTargets).toEqual(base.micronutrientTargets);
  });

  it('lowers saturated fat to 6 % of energy with high blood lipids, and both with cardiovascular disease', () => {
    const saturatedFatMaxG = Math.round((0.06 * kcal) / 9);
    expect(metrics(['high_blood_lipids']).macroTargets).toEqual({ ...base.macroTargets, saturatedFatMaxG });
    expect(metrics(['cardiovascular']).macroTargets)
      .toEqual({ ...base.macroTargets, saturatedFatMaxG, sodiumMaxMg: 1500 });
  });

  it('uses the ranges of Decision 5481 with type 2 diabetes, also for a weight-loss goal', () => {
    const m = metrics(['type2_diabetes'], { weightKg: 95, goal: 'lose_weight' });
    const t = m.macroTargets;
    const share = (grams: number, perG: number) => Math.round((grams * perG * 100) / m.targetDailyCalories);
    expect([share(t.proteinG.min, 4), share(t.proteinG.max, 4), share(t.proteinUpperLimitG, 4)]).toEqual([15, 20, 20]);
    expect([share(t.fatG.min, 9), share(t.fatG.max, 9)]).toEqual([20, 25]);
    expect([share(t.carbohydrateG.min, 4), share(t.carbohydrateG.max, 4)]).toEqual([50, 60]);
    expect(t).toMatchObject({ proteinBasis: 'body_weight', adjustedBodyWeightKg: null, sodiumMaxMg: 2000 });
  });

  it('keeps the strictest limits when conditions combine', () => {
    const all = metrics([...HEALTH_CONDITIONS]).macroTargets;
    expect(all.sodiumMaxMg).toBe(1500);
    expect(all.saturatedFatMaxG).toBe(Math.round((0.06 * kcal) / 9));
    expect(all.fiberMinG).toBe(base.macroTargets.fiberMinG);
    // The ranges leave room for 100 % of the energy.
    const low = all.proteinG.min * 4 + all.fatG.min * 9 + all.carbohydrateG.min * 4;
    const high = all.proteinUpperLimitG * 4 + all.fatG.max * 9 + all.carbohydrateG.max * 4;
    expect(low).toBeLessThan(kcal);
    expect(high).toBeGreaterThan(kcal);
  });

  it.each(['gout', 'fatty_liver', 'reflux_gastritis'] as const)(
    'changes no target and excludes nothing with %s', (condition) => {
      expect(metrics([condition]).macroTargets).toEqual(base.macroTargets);
      expect(conditionExclusions([condition])).toEqual([]);
    });

  const room = (t: ReturnType<typeof metrics>['macroTargets'], calories: number) => {
    expect(t.proteinG.min * 4 + t.fatG.min * 9 + t.carbohydrateG.min * 4).toBeLessThan(calories);
    expect(t.proteinUpperLimitG * 4 + t.fatG.max * 9 + t.carbohydrateG.max * 4).toBeGreaterThan(calories);
  };

  it('sets protein by the stage of kidney disease, whatever the goal (ch.128)', () => {
    for (const extra of [{}, { weightKg: 95, goal: 'lose_weight' }, { weightKg: 52, goal: 'gain_weight' }] as Array<Partial<HealthInput>>) {
      const kg = extra.weightKg ?? 70;
      const late = metrics(['chronic_kidney_disease', 'ckd_stage_3_5'], extra);
      expect(late.macroTargets).toMatchObject({
        proteinG: { min: Math.round(0.7 * kg), max: Math.round(0.8 * kg) }, proteinUpperLimitG: Math.round(0.8 * kg), sodiumMaxMg: 2000,
      });
      room(late.macroTargets, late.targetDailyCalories);
      for (const stage of [[], ['ckd_stage_1_2']] as HealthCondition[][]) {
        const early = metrics(['chronic_kidney_disease', ...stage], extra);
        expect(early.macroTargets.proteinUpperLimitG).toBe(Math.round(1.3 * kg));
        expect(early.macroTargets.proteinG.min).toBeLessThanOrEqual(Math.round(0.8 * kg));
        room(early.macroTargets, early.targetDailyCalories);
      }
    }
  });

  it('lets kidney disease decide the protein of diabetes, with room for the energy (ch.128)', () => {
    const m = metrics(['type2_diabetes', 'chronic_kidney_disease', 'ckd_stage_3_5']);
    expect(m.macroTargets.proteinUpperLimitG).toBe(56);
    room(m.macroTargets, m.targetDailyCalories);
  });

  it('keeps protein at 0.8-1.0 g/kg of normal weight with kidney stones (ch.128)', () => {
    expect(metrics(['kidney_stones']).macroTargets).toMatchObject({ proteinG: { min: 56, max: 70 }, proteinUpperLimitG: 70 });
    // 170 cm: normal weight ends at 72.25 kg (BMI 25).
    expect(metrics(['kidney_stones'], { weightKg: 110, goal: 'lose_weight' }).macroTargets.proteinG).toEqual({ min: 58, max: 72 });
  });

  it('makes no plan for a person on dialysis only (ch.128)', () => {
    expect(HEALTH_CONDITIONS.filter((condition) => refusesPlans([condition]))).toEqual(['ckd_dialysis']);
  });

  it('leaves out the foods of NIDDK after calcium oxalate stones, not for another type (ch.127)', () => {
    expect(conditionExclusions(['kidney_stones'])).toEqual([]);
    expect(conditionExclusions(['kidney_stones', 'calcium_oxalate_stones'])).toEqual(expect.arrayContaining(['spinach', 'rhubarb', 'nuts', 'wheat bran']));
    const left = allowedSideFoods({ excludedIngredients: conditionExclusions(['calcium_oxalate_stones']) }).map((food) => food.name);
    expect(left.filter((name) => /spinach|chard|almond|cashew|walnut|hazelnut|peanut/i.test(name))).toEqual([]);
    expect(left.length).toBeGreaterThan(60);
  });

  it('leaves out dairy and nuts only when a doctor asked for less phosphorus (ch.128)', () => {
    expect(conditionExclusions(['chronic_kidney_disease', 'ckd_stage_3_5'])).toEqual([]);
    expect(conditionExclusions(['chronic_kidney_disease', 'ckd_limit_phosphorus'])).toEqual(['dairy', 'nuts']);
    expect(metrics(['chronic_kidney_disease', 'ckd_limit_potassium', 'ckd_limit_phosphorus']).macroTargets)
      .toEqual(metrics(['chronic_kidney_disease']).macroTargets);
  });

  it('takes a potassium limit only with the advice of a doctor to eat less of it (ch.129)', () => {
    expect(potassiumLimit(2000, ['chronic_kidney_disease', 'ckd_limit_potassium'])).toBe(2000);
    expect(potassiumLimit(2000, ['chronic_kidney_disease'])).toBeNull();
    expect(potassiumLimit(null, ['chronic_kidney_disease', 'ckd_limit_potassium'])).toBeNull();
    expect(potassiumLimit(undefined, ['chronic_kidney_disease', 'ckd_limit_potassium'])).toBeNull();
    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20261219230000_potassium_limit/migration.sql'), 'utf8');
    expect(sql).toContain(`BETWEEN ${POTASSIUM_LIMIT_MG.min} AND ${POTASSIUM_LIMIT_MG.max}`);
  });

  it('never lets sodium above the limit for kidney disease (ch.127)', () => {
    expect(metrics(['chronic_kidney_disease']).macroTargets.sodiumMaxMg).toBeLessThanOrEqual(KIDNEY_DISEASE_SODIUM_MAX_MG);
  });

  it('leaves dairy out with lactose intolerance and keeps the other exclusions', () => {
    expect(withConditionExclusions({ excludedIngredients: ['egg', 'dairy'] }, ['lactose_intolerance']))
      .toEqual({ excludedIngredients: ['egg', 'dairy'] });
    expect(withConditionExclusions({}, ['lactose_intolerance'])).toEqual({ excludedIngredients: ['dairy'] });
    expect(withConditionExclusions({ excludedIngredients: ['egg'] }, [])).toEqual({ excludedIngredients: ['egg'] });
  });

  it('drops unknown stored values', () => {
    expect(healthConditions(['gout', 'x', 'hypertension', 'gout'])).toEqual(['hypertension', 'gout']);
    expect(healthConditions(null)).toEqual([]);
  });

  it('has the same list as the database constraint', () => {
    const dir = join(__dirname, '../../prisma/migrations');
    const name = readdirSync(dir).find((entry) => entry.endsWith('_kidney_potassium_and_phosphorus'))!;
    const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8').split('<@ ARRAY[')[1].split(']')[0];
    expect([...sql.matchAll(/'(\w+)'/g)].map((match) => match[1]).sort()).toEqual([...HEALTH_CONDITIONS].sort());
  });
});
