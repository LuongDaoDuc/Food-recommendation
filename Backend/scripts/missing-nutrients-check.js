/**
 * Missing nutrients in dayPenalty (B2, ch.78): pure functions of the built
 * Backend (dist/); no server, no database, no .env. The dishes are made up.
 *
 *   node scripts/missing-nutrients-check.js <output.json>
 */
const fs = require('fs');
const path = require('path');

if (!process.argv[2]) throw new Error('Give an output file.');
const base = path.join(__dirname, '..', 'dist');
const file = ['meal-plans/meal-planner.js', 'src/meal-plans/meal-planner.js']
  .map((p) => path.join(base, p)).find((p) => fs.existsSync(p));
const planner = require(file);

const targets = {
  proteinG: { min: 60, max: 100 }, proteinUpperLimitG: 175, fatG: { min: 44, max: 67 },
  carbohydrateG: { min: 225, max: 325 }, saturatedFatMaxG: 22, sodiumMaxMg: 2000,
};
const dish = (id, calories, pdv) => ({
  id, name: `Dish ${id}`, calories, nutrition: null,
  nutritionPdv: {
    protein_pdv: pdv[0], total_fat_pdv: pdv[1], carbohydrates_pdv: pdv[2], saturated_fat_pdv: pdv[3], sodium_pdv: pdv[4],
  },
});
// The dish of the review (ra_soat_phan_probe/nutrition_probe.js), eaten as the whole day.
const bad = dish(1, 2000, [20, 200, 50, 300, 300]);
const badWithoutSodium = dish(2, 2000, [20, 200, 50, 300, null]);
// One free slot: a dish without its sodium number, or one that puts the day a little over the sodium limit.
const others = [dish(10, 700, [50, 30, 30, 20, 20]), dish(11, 800, [50, 30, 35, 20, 20])];
const unchecked = dish(3, 500, [50, 20, 20, 20, null]);
// A little too much sodium: penalty above 0, so missing data used to win.
const slightlyOff = dish(4, 490, [50, 20, 20, 20, 50]);

const result = {
  wholeDay: {
    allNumbers: planner.dayPenalty([bad], 2000, targets),
    sodiumMissing: planner.dayPenalty([badWithoutSodium], 2000, targets),
  },
  swap: {
    penaltyUnchecked: planner.dayPenalty([...others, unchecked], 2000, targets),
    penaltySlightlyOff: planner.dayPenalty([...others, slightlyOff], 2000, targets),
    chosen: planner.chooseReplacement([unchecked, slightlyOff], 500, 1500, 2000, new Set(), { otherRecipes: others, targets })
      .recipe.id === 3 ? 'unchecked' : 'slightlyOff',
  },
};
console.log(JSON.stringify(result, null, 1));
fs.writeFileSync(process.argv[2], JSON.stringify(result, null, 1));
