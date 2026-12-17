// Usage (Backend built and running): node Backend/scripts/micronutrient-live-check.mjs http://localhost:3101 Report/report_assets/micronutrient_live_check_ch100.json
// Ch.100 live check: POST /api/v1/nutrition/calculate on the real built Backend, keep micronutrientTargets.
import { writeFileSync } from 'node:fs';
const [base, out] = process.argv.slice(2);
const cases = [
  { label: 'woman 25, very active, mild loss, BMI 22', body: { gender: 'female', age: 25, heightCm: 165, weightKg: 60, activityLevel: 'very_active', goal: 'lose_weight_mild' } },
  { label: 'man 40, sedentary, maintain, BMI 24.7', body: { gender: 'male', age: 40, heightCm: 180, weightKg: 80, activityLevel: 'sedentary', goal: 'maintain' } },
  { label: 'woman 18, light, maintain, BMI 18.0', body: { gender: 'female', age: 18, heightCm: 160, weightKg: 46, activityLevel: 'light', goal: 'maintain' } },
  { label: 'man 45, moderate, lose, BMI 33.3', body: { gender: 'male', age: 45, heightCm: 175, weightKg: 102, activityLevel: 'moderate', goal: 'lose_weight' } },
  { label: 'man 40, very active, lose, BMI 33.3 (same sex/age group as case 2, other body and activity)', body: { gender: 'male', age: 40, heightCm: 175, weightKg: 102, activityLevel: 'very_active', goal: 'lose_weight' } },
  // One profile per sex and DRI age group the system accepts (ages 18-45): rows of the report table.
  ...['male', 'female'].flatMap((gender) => [18, 25, 40].map((age) => ({
    label: `table: ${gender} ${age}`, table: true,
    body: { gender, age, heightCm: gender === 'male' ? 175 : 162, weightKg: gender === 'male' ? 70 : 56, activityLevel: 'moderate', goal: 'maintain' },
  }))),
];
for (let i = 0; i < 60; i++) {
  try { if ((await fetch(`${base}/api/v1/health`)).status < 500) break; } catch {}
  await new Promise((r) => setTimeout(r, 1000));
}
const results = [];
for (const c of cases) {
  const res = await fetch(`${base}/api/v1/nutrition/calculate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(c.body) });
  const json = await res.json();
  results.push({ label: c.label, table: !!c.table, input: c.body, status: res.status, bmi: json.bmi, targetDailyCalories: json.targetDailyCalories, micronutrientTargets: json.micronutrientTargets });
}
const same = JSON.stringify(results[1].micronutrientTargets.targets) === JSON.stringify(results[4].micronutrientTargets.targets);
const doc = { chapter: 'ch100', date: new Date().toISOString(), endpoint: 'POST /api/v1/nutrition/calculate', backend: 'Backend/dist/main.js (built ' + 'after ch100 change), port 3101, NODE_ENV=development', note: 'Values are whatever the API returned; nothing typed by hand.', targetsIdenticalForSameSexAndAgeGroup: same, results };
writeFileSync(out, JSON.stringify(doc, null, 1));
console.log(results.map((r) => `${r.status} ${r.label}: group ${r.micronutrientTargets?.ageGroup} notes=${r.micronutrientTargets?.notes.join(',')}`).join('\n'));
console.log('same targets case2 vs case5:', same);
