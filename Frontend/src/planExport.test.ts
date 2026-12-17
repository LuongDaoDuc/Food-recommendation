import { describe, expect, it } from 'vitest';
import type { MealPlan } from './api/endpoints';
import { recipeText } from './recipeText';
import { columnName, crc32, exportFileName, planSheets, planToText, planToXlsx, targetStatus } from './planExport';

const nutrition = {
  proteinG: 80, fatG: 60, carbohydrateG: 250, saturatedFatG: 25, sodiumMg: 1800,
  proteinPct: 16, fatPct: 27, carbohydratePct: 50,
  withinTargets: false, offTargets: [{ nutrient: 'saturatedFat', direction: 'above' }],
};
const plan = {
  id: 'p1', startDate: '2026-12-12', days: 2, mealsPerDay: 2, targetDailyCalories: 2000, goal: 'maintain',
  strategy: 'slot-greedy', swapAvailable: true, createdAt: '2026-12-12T00:00:00.000Z', notes: [], noteCodes: [],
  nutritionTargets: {
    proteinG: { min: 50, max: 93 }, fatG: { min: 45, max: 67 }, carbohydrateG: { min: 226, max: 327 },
    saturatedFatMaxG: 22, sodiumMaxMg: 2000,
  },
  dayPlans: [
    {
      dayIndex: 0, date: '2026-12-12', targetCalories: 2000, totalCalories: 1950, deviationPct: -2.5,
      withinTolerance: true, estimatedProteinG: null, nutrition,
      items: [
        { id: 'a', position: 0, slot: 'breakfast', targetCalories: 500, recipeId: 11, recipeName: 'Oats & <berries>',
          category: 'breakfast', calories: 450.4, caloriesPerServing: 300.2, servings: 1.5, suggestedServings: 1, score: 1,
          nutrition: { proteinG: 20.1, fatG: 10, saturatedFatG: 3.2, carbohydrateG: 70.5, sodiumMg: 300 },
          fiberG: 6, sugarG: 12 },
        { id: 'b', position: 1, slot: 'dinner', targetCalories: 1500, recipeId: 12, recipeName: '=HYPERLINK("x")',
          category: 'main_dish', calories: 1500, caloriesPerServing: 1500, servings: 1, suggestedServings: 1, score: 1,
          nutrition: { proteinG: 59.9, fatG: 50, saturatedFatG: 21.8, carbohydrateG: 179.5, sodiumMg: 1500 } },
      ],
    },
    {
      dayIndex: 1, date: '2026-12-13', targetCalories: 2000, totalCalories: 1500, deviationPct: -25,
      withinTolerance: false, estimatedProteinG: null, nutrition: null,
      items: [
        { id: 'c', position: 0, slot: 'lunch', targetCalories: 1000, recipeId: 13, recipeName: 'Phở bò',
          category: 'soup', calories: null, caloriesPerServing: null, servings: 2, score: 1 },
      ],
    },
  ],
} as unknown as MealPlan;

/** Reads a stored (uncompressed) zip back, checking every CRC. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  const decoder = new TextDecoder();
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + view.getUint16(local + 26, true);
    const data = bytes.subarray(start, start + size);
    expect(crc32(data)).toBe(view.getUint32(at + 16, true));
    files.set(name, decoder.decode(data));
    at += 46 + nameLength;
  }
  return files;
}

describe('plan export (ch.94)', () => {
  it('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('names columns like Excel', () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  });

  it('names files by the start date', () => {
    expect(exportFileName(plan, 'xlsx')).toBe('meal-plan-2026-12-12.xlsx');
  });

  it('writes every day and dish in the text file', () => {
    const text = planToText(plan);
    expect(text).toContain('Meal plan from 2026-12-12');
    expect(text).toContain('Day 1 (2026-12-12): 1,950 kcal of 2,000 kcal (-2.5%)');
    expect(text).toContain('  Breakfast: Oats & <berries>, 1.5 servings, 450 kcal');
    // Ch.108: no links; each dish has its nutrition as eaten, readable without the web.
    expect(text).not.toMatch(/https?:|\/recipes\//);
    expect(text).toContain('    Protein 20.1 g, fat 10 g, saturated fat 3.2 g, carbohydrate 70.5 g, sodium 300 mg, Fibre 6 g, sugar 12 g');
    expect(text).toContain('    Protein, fat, carbohydrate, sodium: no data');
    expect(text).toContain('  Servings changed from the suggestion: Breakfast Oats & <berries> 1 → 1.5 servings. ');
    expect(text).toContain('saturated fat 25 g (limit 22 g)');
    expect(text).toContain('Not met: saturated fat too high');
    expect(text).toContain('  Lunch: Phở bò, 2 servings, —');
    expect(text).toContain('Not checked: a dish has incomplete nutrition data');
    expect(text.split('\r\n').filter((line) => line.startsWith('Day '))).toHaveLength(2);
  });

  it('says why a day is not checked or met', () => {
    expect(targetStatus(plan.dayPlans[0])).toBe('Not met: saturated fat too high');
    const ok = { ...plan.dayPlans[0], nutrition: { ...nutrition, withinTargets: true, offTargets: [] } };
    expect(targetStatus(ok as never)).toBe('All targets met');
  });

  it('has one row per dish and per day in the workbook', () => {
    const [about, dishes, days] = planSheets(plan);
    expect(about.rows[0]).toEqual(['From', '2026-12-12']);
    expect(dishes.rows).toHaveLength(3);
    expect(dishes.header).not.toContain('Link');
    expect(dishes.rows[0]).toEqual(
      [1, '2026-12-12', 'Breakfast', 'Oats & <berries>', 1.5, 1, 450, 300, 20.1, 10, 3.2, 70.5, 300, 6, 12],
    );
    expect(dishes.rows[2].slice(5)).toEqual([null, null, null, null, null, null, null, null, null, null]);
    expect(days.rows[0][21]).toMatch(/^Breakfast Oats & <berries> 1 → 1.5 servings\. /);
    expect(days.rows[1][21]).toBeNull();
    expect(days.rows).toHaveLength(2);
    expect(days.rows[0].slice(0, 7)).toEqual([1, '2026-12-12', 1950, 2000, -2.5, 80, '50-93']);
  });

  it('writes a valid xlsx package with text that Excel will not run', () => {
    const files = unzip(planToXlsx(plan));
    expect([...files.keys()]).toEqual([
      '[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml',
      'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml',
    ]);
    for (const [name, body] of files) {
      const doc = new DOMParser().parseFromString(body, 'application/xml');
      expect(doc.getElementsByTagName('parsererror'), name).toHaveLength(0);
    }
    const sheet = files.get('xl/worksheets/sheet2.xml') ?? '';
    expect(sheet).toContain('<t xml:space="preserve">Oats &amp; &lt;berries&gt;</t>');
    // A name that looks like a formula is an inline string, never <f>.
    expect(sheet).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(&quot;x&quot;)</t>');
    expect(sheet).not.toContain('<f>');
    expect(sheet).toContain('<c r="E2"><v>1.5</v></c>');
    expect(files.get('xl/workbook.xml')).toContain('<sheet name="Daily totals" sheetId="3" r:id="rId3"/>');
  });
});

describe('side foods in the export (ch.111)', () => {
  const side = {
    key: 'greek_yogurt', fdcId: 170894, name: 'Plain nonfat Greek yogurt', portion: '1 container (170 g)', portions: 1,
    grams: 170, calories: 100, proteinG: 17.3, fatG: 0.7, carbohydrateG: 6.1, saturatedFatG: 0.2, sodiumMg: 61,
    fiberG: 0, sugarG: 5.5,
    alternatives: [{ key: 'yogurt_lowfat', fdcId: 170886, name: 'Plain low-fat yogurt', portion: '1 container (6 oz)',
      portions: 1, grams: 170, calories: 107 }],
  };
  const withSides = {
    ...plan, sideFoodShare: 0.1,
    dayPlans: [{ ...plan.dayPlans[0], sideFoods: [side] }, plan.dayPlans[1]],
  } as unknown as MealPlan;

  it('writes each side food with its nutrients and alternatives in the text', () => {
    const text = planToText(withSides);
    expect(text).toContain('Side food: Plain nonfat Greek yogurt, 1 × 1 container (170 g), 100 kcal');
    expect(text).toContain('Or instead: Plain low-fat yogurt (1 × 1 container (6 oz), 107 kcal)');
  });

  it('writes an alternative that needs more of the other side food (ch.112)', () => {
    const adjusted = {
      ...side,
      alternatives: [{ ...side.alternatives[0],
        adjust: { key: 'almonds', name: 'Almonds', portion: '1 oz (23 almonds)', portions: 2, grams: 56.7, calories: 328 } }],
    };
    const text = planToText({ ...withSides, dayPlans: [{ ...plan.dayPlans[0], sideFoods: [adjusted] }, plan.dayPlans[1]] } as unknown as MealPlan);
    expect(text).toContain('Or instead: Plain low-fat yogurt (1 × 1 container (6 oz), 107 kcal), with Almonds raised to 2 × 1 oz (23 almonds)');
  });

  it('adds side foods to the dishes sheet and a sheet of alternatives', () => {
    const sheets = planSheets(withSides);
    const dishes = sheets.find((s) => s.name === 'Dishes')!;
    const row = dishes.rows.find((r) => r[2] === 'Side food')!;
    expect(row.slice(3, 9)).toEqual(['Plain nonfat Greek yogurt (1 × 1 container (170 g))', 1, 1, 100, 100, 17.3]);
    const sides = sheets.find((s) => s.name === 'Side foods')!;
    expect(sides.rows).toEqual([[1, '2026-12-12', 'Plain nonfat Greek yogurt (1 × 1 container (170 g))',
      'Plain low-fat yogurt (1 × 1 container (6 oz), 107 kcal)']]);
    expect(planSheets(plan).some((s) => s.name === 'Side foods')).toBe(false);
  });
});

describe('ingredients and steps in the export (ch.114)', () => {
  const recipe = (id: number, extra: object) => ({
    id, name: `r${id}`, minutes: 10, calories: 300, category: 'x', ingredients: ['oats', 'berries'], tags: [],
    dietary: {}, ratingsCount: 0, description: '', steps: ['boil the water', 'add the oats & stir'],
    yieldText: null, ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
    nutrition: null, estimatedMicronutrients: null, ...extra,
  });
  const recipes = new Map([
    [11, recipe(11, { servings: 1, ingredientLines: ['2 cups oats', '1 cup berries', '3 large eggs, or to taste'] })],
    [12, recipe(12, { servings: null, steps: [] })],
    [13, null],
  ]) as never;

  it('writes each dish with its ingredients for the servings eaten and its numbered steps', () => {
    const text = planToText(plan, recipes);
    expect(text).toContain('    Ingredients:\r\n      For your 1.5 servings, calculated from a recipe that makes 1 serving and rounded.\r\n      - 3 cups oats');
    expect(text).toContain('    Steps:\r\n      1. boil the water\r\n      2. add the oats & stir');
    // no ingredient lines: names only, said so
    expect(text).toContain('      The amounts of these ingredients are not known.\r\n      - oats');
    expect(text).toContain('    Steps:\r\n      No steps in the data.');
    expect(text).toContain('    The ingredients and steps of this dish could not be loaded.');
    // without details (an older caller), nothing is added
    expect(planToText(plan)).not.toContain('Steps:');
  });

  it('adds a sheet with one wrapped row per dish', () => {
    const sheets = planSheets(plan, recipes);
    const sheet = sheets[sheets.length - 1];
    expect(sheet.name).toBe('Recipes');
    expect(sheet.header).toEqual(['Day', 'Date', 'Meal', 'Dish', 'Servings', 'Ingredients', 'Steps']);
    expect(sheet.rows).toHaveLength(3);
    expect(sheet.rows[0].slice(0, 5)).toEqual([1, '2026-12-12', 'Breakfast', 'Oats & <berries>', 1.5]);
    expect(String(sheet.rows[0][6])).toBe('1. boil the water\n2. add the oats & stir');
    expect(sheet.rows[2].slice(5)).toEqual(['The ingredients and steps of this dish could not be loaded.', null]);
    expect(planSheets(plan).some((s) => s.name === 'Recipes')).toBe(false);

    const files = unzip(planToXlsx(plan, recipes));
    const xml = files.get('xl/worksheets/sheet4.xml') ?? '';
    expect(xml).toContain('<c r="G2" s="2" t="inlineStr"><is><t xml:space="preserve">1. boil the water\n2. add the oats &amp; stir</t>');
    expect(files.get('xl/styles.xml')).toContain('<alignment vertical="top" wrapText="1"/>');
    for (const [name, body] of files) {
      const doc = new DOMParser().parseFromString(body, 'application/xml');
      expect(doc.getElementsByTagName('parsererror'), name).toHaveLength(0);
    }
  });

  it('writes translated dish names, ingredient lines with their English line, and steps (ch.117)', () => {
    const texts = new Map([[11, recipeText({
      id: 11, language: 'vi', status: 'ready', reason: null,
      content: {
        name: { en: 'Oats & <berries>', vi: 'Yến mạch & <quả mọng>' },
        description: null,
        ingredients: [],
        ingredientLines: [
          { en: '2 cups oats', vi: '2 cốc yến mạch', template: '{0} cốc yến mạch', numbers: ['2'] },
          { en: '1 cup berries', vi: null, template: null, numbers: ['1'] },
        ],
        steps: [{ en: 'boil the water', vi: 'đun sôi nước' }],
      },
    })]]);
    const text = planToText(plan, recipes, texts);
    expect(text).toContain('  Breakfast: Yến mạch & <quả mọng>, ');
    // recalculated amount (1.5 servings of 1) in the translated line, English line kept
    expect(text).toContain('      - 3 cốc yến mạch (3 cups oats)');
    // not translated safely: English only
    expect(text).toMatch(/      - 1 1\/2 cups? berries\r\n/);
    expect(text).toContain('      1. đun sôi nước\r\n      2. add the oats & stir');
    // dishes without a translation stay English
    expect(text).toContain('=HYPERLINK("x")');
    const sheets = planSheets(plan, recipes, texts);
    expect(sheets.find((sheet) => sheet.name === 'Dishes')?.rows[0][3]).toBe('Yến mạch & <quả mọng>');
    expect(sheets[sheets.length - 1].rows[0][3]).toBe('Yến mạch & <quả mọng>');
  });
});
