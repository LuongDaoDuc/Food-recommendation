import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  conditionExclusions, HEALTH_CONDITIONS, HealthCondition, healthConditions, withConditionExclusions,
} from './health-conditions';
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

  it.each(['chronic_kidney_disease', 'gout', 'fatty_liver', 'reflux_gastritis', 'kidney_stones'] as const)(
    'only adds a note with %s', (condition) => {
      expect(metrics([condition]).macroTargets).toEqual(base.macroTargets);
      expect(conditionExclusions([condition])).toEqual([]);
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
    const name = readdirSync(dir).find((entry) => entry.endsWith('_health_profile_conditions'))!;
    const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8').split('<@ ARRAY[')[1].split(']')[0];
    expect([...sql.matchAll(/'(\w+)'/g)].map((match) => match[1]).sort()).toEqual([...HEALTH_CONDITIONS].sort());
  });
});
