/**
 * Chapter 86: effect of raising the sedentary and light activity multipliers
 * to 1.40 (FAO/WHO/UNU 2004), legacy vs new, on random profiles. No ML needed.
 *
 * For every profile (seeded PRNG, age 18-45, every BMI category, every activity
 * level, a goal allowed for the category) both multiplier sets are applied:
 * TDEE, daily target, calorie floor, and whether a weight-loss goal would be
 * refused (weight_loss_not_possible: target >= TDEE).
 *
 *   (Backend) npx ts-node --transpile-only scripts/activity-multiplier-check.ts <output.json> [seed] [perCell]
 */
import { writeFileSync } from 'node:fs';
import {
  ACTIVITY_LEVELS,
  ACTIVITY_MULTIPLIERS,
  ActivityLevel,
  ALLOWED_GOALS,
  BmiCategory,
  bmiCategory,
  calculateHealthMetrics,
  GENDERS,
  GOAL_ADJUSTMENTS,
  HealthInput,
  LEGACY_ACTIVITY_MULTIPLIERS,
} from '../src/nutrition/nutrition.calculator';

const [output, seedArg, perCellArg] = process.argv.slice(2);
if (!output) throw new Error('usage: activity-multiplier-check.ts <output.json> [seed] [perCell]');
const SEED = Number(seedArg ?? 20261206);
const PER_CELL = Number(perCellArg ?? 100);
const BMI_RANGES: Record<BmiCategory, [number, number]> = {
  Underweight: [16.0, 18.4],
  Normal: [18.5, 24.9],
  Overweight: [25.0, 29.9],
  Obese: [30.0, 60.0],
};

function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = prng(SEED);
const pick = <T>(items: readonly T[]) => items[Math.floor(rand() * items.length)];
const uniform = (min: number, max: number) => min + rand() * (max - min);
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null;
};

type Row = {
  activity: ActivityLevel; category: BmiCategory; input: HealthInput;
  legacy: { tdee: number; target: number; floor: boolean; refused: boolean };
  ch86: { tdee: number; target: number; floor: boolean; refused: boolean };
};
const rows: Row[] = [];
for (const activity of ACTIVITY_LEVELS) {
  for (const category of Object.keys(BMI_RANGES) as BmiCategory[]) {
    for (let i = 0; i < PER_CELL; i += 1) {
      const gender = pick(GENDERS);
      const heightCm = Math.round(gender === 'male' ? uniform(160, 190) : uniform(150, 178));
      const age = Math.floor(uniform(18, 46));
      const h = heightCm / 100;
      const [lo, hi] = BMI_RANGES[category];
      let weightKg = Math.round(uniform(lo, hi) * h * h * 10) / 10;
      while (bmiCategory(weightKg / (h * h)) !== category) {
        weightKg = Math.round((weightKg + (weightKg / (h * h) < lo ? 0.1 : -0.1)) * 10) / 10;
      }
      const input: HealthInput = { gender, age, heightCm, weightKg, activityLevel: activity, goal: pick(ALLOWED_GOALS[category]) };
      const view = (m: typeof ACTIVITY_MULTIPLIERS) => {
        const r = calculateHealthMetrics(input, m);
        return {
          tdee: r.tdeeKcal,
          target: r.targetDailyCalories,
          floor: r.calorieFloorApplied,
          refused: GOAL_ADJUSTMENTS[input.goal] < 0 && r.targetDailyCalories >= r.tdeeKcal,
        };
      };
      rows.push({ activity, category, input, legacy: view(LEGACY_ACTIVITY_MULTIPLIERS), ch86: view(ACTIVITY_MULTIPLIERS) });
    }
  }
}

const summarize = (group: Row[]) => {
  const loss = group.filter((r) => GOAL_ADJUSTMENTS[r.input.goal] < 0);
  const changed = group.filter((r) => r.legacy.target !== r.ch86.target);
  return {
    profiles: group.length,
    lossGoalProfiles: loss.length,
    medianTdee: { legacy: median(group.map((r) => r.legacy.tdee)), ch86: median(group.map((r) => r.ch86.tdee)) },
    medianTarget: { legacy: median(group.map((r) => r.legacy.target)), ch86: median(group.map((r) => r.ch86.target)) },
    targetChanged: changed.length,
    targetChangeKcal: {
      min: changed.length ? Math.min(...changed.map((r) => r.ch86.target - r.legacy.target)) : null,
      median: median(changed.map((r) => r.ch86.target - r.legacy.target)),
      max: changed.length ? Math.max(...changed.map((r) => r.ch86.target - r.legacy.target)) : null,
    },
    floorApplied: { legacy: group.filter((r) => r.legacy.floor).length, ch86: group.filter((r) => r.ch86.floor).length },
    lossRefused: { legacy: loss.filter((r) => r.legacy.refused).length, ch86: loss.filter((r) => r.ch86.refused).length },
  };
};

const result = {
  generatedUtc: new Date().toISOString(),
  seed: SEED,
  perCell: PER_CELL,
  multipliers: { legacy: LEGACY_ACTIVITY_MULTIPLIERS, ch86: ACTIVITY_MULTIPLIERS },
  note: 'Random profiles, age 18-45, BMI 16-60; goals drawn from those allowed per BMI category. Calculator only (no meal plans).',
  byActivity: Object.fromEntries(ACTIVITY_LEVELS.map((a) => [a, summarize(rows.filter((r) => r.activity === a))])),
  byActivityAndCategory: Object.fromEntries(
    ACTIVITY_LEVELS.filter((a) => a === 'sedentary' || a === 'light').map((a) => [
      a,
      Object.fromEntries((Object.keys(BMI_RANGES) as BmiCategory[]).map((c) => [c, summarize(rows.filter((r) => r.activity === a && r.category === c))])),
    ]),
  ),
  all: summarize(rows),
};
writeFileSync(output, JSON.stringify(result, null, 2), 'utf8');
for (const [a, s] of Object.entries(result.byActivity)) {
  console.log(a, JSON.stringify({ tdee: s.medianTdee, target: s.medianTarget, changed: s.targetChanged, change: s.targetChangeKcal, floor: s.floorApplied, refused: s.lossRefused, loss: s.lossGoalProfiles }));
}
console.log('Saved', output);
