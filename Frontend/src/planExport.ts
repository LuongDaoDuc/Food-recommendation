/**
 * Meal plan export (ch.94): a plain-text summary and an Excel workbook, both
 * built in the browser from the plan on screen, so Guests and accounts get the
 * same file and nothing new is asked of the Backend.
 *
 * The workbook is a minimal Office Open XML file (.xlsx) written by hand:
 * inline-string cells cannot be read as formulas, unlike a CSV opened in Excel.
 * Both files are written in the language of the page (ch.95).
 * Ch.108: no links; every dish carries its own nutrition, so the file can be
 * read without the web.
 * Ch.114 (user request): with the recipe details loaded, every dish also has
 * its ingredients (for the servings in the plan, as "Show ingredients" gives
 * them) and its cooking steps.
 */
import { portionLines } from './amounts';
import {
  DayFiberSugar, MealPlan, MealPlanDay, OffTarget, RecipeDetail, SideFood, SideFoodAlternative,
} from './api/endpoints';
import { conditionNoteTexts } from './conditions';
import { planNotes } from './errors';
import { locale, t } from './i18n';
import { RecipeText } from './recipeText';
import { sideText } from './sideFoodText';
import { kcal, label, servingsText } from './ui';

const NUTRIENT_TEXT: Record<OffTarget['nutrient'], string> = {
  protein: 'protein', fat: 'fat', carbohydrate: 'carbohydrate', saturatedFat: 'saturated fat', sodium: 'sodium',
  fiber: 'fibre',
};
const tooText = (direction: OffTarget['direction']) => (direction === 'below' ? t('too low') : t('too high'));

/** Every target the day misses, calories (withinTolerance from the API) included. */
export function missedTargets(day: MealPlanDay): string[] {
  const missed = (day.nutrition?.offTargets ?? [])
    .map((o) => `${t(NUTRIENT_TEXT[o.nutrient])} ${tooText(o.direction)}`);
  return day.withinTolerance
    ? missed
    : [`${t('calories')} ${tooText(day.totalCalories < day.targetCalories ? 'below' : 'above')}`, ...missed];
}

/** Dishes of a day whose servings differ from what the planner suggested (ch.108, from the saved plan). */
export function changedServings(day: MealPlanDay) {
  return day.items.filter((item) => item.suggestedServings !== undefined && item.suggestedServings !== item.servings);
}

/** "Breakfast Oats 1.5 → 2 servings; …" */
export function changedServingsText(
  day: MealPlanDay, nameOf: (item: { recipeId: number; recipeName: string }) => string = (item) => item.recipeName,
): string {
  return changedServings(day)
    .map((item) => `${label(item.slot)} ${nameOf(item)} ${item.suggestedServings!.toLocaleString(locale())} → ${servingsText(item.servings)}`)
    .join('; ');
}

/** The user asked for this warning (ch.94): matching the calories is not the same as eating well. */
export const ADJUSTED_PORTIONS_WARNING =
  'Servings changed from the suggestion only help the day match its calorie target. Eating like this is not recommended.';

/** "Targets met", "Not met: …" or why the day can't be checked. */
export function targetStatus(day: MealPlanDay): string {
  const missed = missedTargets(day);
  if (!day.nutrition) return t('Not checked: a dish has incomplete nutrition data');
  const notMet = () => t('Not met: {targets}', { targets: missed.join(', ') });
  if (day.nutrition.withinTargets === null) return missed.length ? notMet() : t('No nutrition targets');
  return missed.length ? notMet() : t('All targets met');
}

/** The advice still shown as advice: fibre is left out when it is a plan target (ch.99, in targetStatus). */
export function shownAdvice(fs: DayFiberSugar, fiberTarget: boolean): DayFiberSugar['advice'] {
  return fs.advice.filter((a) => !(fiberTarget && a === 'more_fiber'));
}

/** Ch.98: the day's fibre and sugar, fibre named a target when it is one (ch.99). */
export function fiberSugarLine(
  fs: DayFiberSugar, fiberTarget: boolean, format: (g: number | null | undefined) => string = grams,
): string {
  const values = { fiber: format(fs.fiberG), min: fs.fiberMinG, sugar: format(fs.sugarG), max: fs.sugarMaxG };
  return fiberTarget
    ? t('Fibre {fiber} (target: at least {min} g). Sugar {sugar} (advice: below {max} g).', values)
    : t('Fibre {fiber} (advice: at least {min} g). Sugar {sugar} (advice: below {max} g).', values);
}

/** The advice sentences and what they count for ('' when there is none). */
export function adviceText(fs: DayFiberSugar, fiberTarget: boolean): string {
  const advice = shownAdvice(fs, fiberTarget);
  if (advice.length === 0) return '';
  const sentences = advice.map((a) => (a === 'more_fiber' ? t('Less fibre than advised.') : t('More sugar than advised.')));
  return [...sentences, fiberTarget
    ? t('Sugar is advice only and does not count in the targets.')
    : t('This is advice only and does not count in the targets.')].join(' ');
}

/** Ch.98: fibre and sugar advice of a day ('' when it has none), never part of targetStatus. */
export function fiberSugarAdvice(day: MealPlanDay, fiberTarget = false): string {
  const fs = day.fiberSugar;
  if (!fs) return '';
  return shownAdvice(fs, fiberTarget)
    .map((a) => (a === 'more_fiber' ? t('Less fibre than advised.') : t('More sugar than advised.')))
    .join(' ');
}

const plural = (n: number, one: string, many: string) => t(n === 1 ? one : many, { n });
const grams = (g: number | null | undefined) => (g == null ? t('no data') : `${g} g`);

/** Ch.111: "2 × 1 cup"; ch.117: names and USDA portions in Vietnamese too (translated by hand). */
const sideAmount = (food: Pick<SideFood, 'portions' | 'portion'>) =>
  `${food.portions.toLocaleString(locale())} × ${sideText(food.portion).text}`;
const sideName = (name: string) => sideText(name).text;
const alternativesText = (alternatives: SideFoodAlternative[]) =>
  alternatives.map((alt) => {
    const text = `${sideName(alt.name)} (${sideAmount(alt)}, ${kcal(alt.calories)})`;
    // Ch.112: the alternative also needs more of the day's other side food.
    return alt.adjust
      ? t('{alternative}, with {food} raised to {amount}', {
        alternative: text, food: sideName(alt.adjust.name), amount: sideAmount(alt.adjust),
      })
      : text;
  }).join('; ');
const signed = (pct: number) => `${pct > 0 ? '+' : ''}${pct}%`;
const NUTRITION_NOTE =
  'Food.com nutrition is per serving. Errors can be large for recipes with missing data. A plan is not medical advice.';

export const exportFileName = (plan: MealPlan, extension: 'txt' | 'xlsx') =>
  `meal-plan-${plan.startDate}.${extension}`;

/** One dish's nutrition as eaten, for the text file. */
function dishNutritionText(item: Pick<MealPlanDay['items'][number], 'nutrition' | 'fiberG' | 'sugarG'>): string {
  const n = item.nutrition;
  const parts = n
    ? [`${t('Protein')} ${n.proteinG} g`, `${t('fat')} ${n.fatG} g`, `${t('saturated fat')} ${n.saturatedFatG} g`,
      `${t('carbohydrate')} ${n.carbohydrateG} g`, `${t('sodium')} ${n.sodiumMg} mg`]
    : [t('Protein, fat, carbohydrate, sodium: no data')];
  if (item.fiberG != null || item.sugarG != null) {
    parts.push(t('Fibre {fiber}, sugar {sugar}', { fiber: grams(item.fiberG), sugar: grams(item.sugarG) }));
  }
  return parts.join(', ');
}

/** Ch.114: recipe details by id; null = could not be loaded. */
export type PlanRecipes = ReadonlyMap<number, RecipeDetail | null>;

/** Ch.117: Vietnamese recipe text by recipe id (only recipes already translated); absent = English. */
export type PlanTexts = ReadonlyMap<number, RecipeText>;

/** A dish name in Vietnamese when it is translated. */
export function dishName(item: { recipeId: number; recipeName: string }, texts?: PlanTexts): string {
  return texts?.get(item.recipeId)?.text(item.recipeName) ?? item.recipeName;
}

/** Ch.117: a translated ingredient line keeps its English line, as on the page (allergies). */
const withEnglish = (vi: string | null | undefined, en: string) => (vi ? `${vi} (${en})` : en);

export interface PortionIngredientText {
  /** What the amounts are for (same sentences as on the meal plan page, DishIngredients.tsx). */
  note: string;
  lines: string[];
  /** Lines whose amounts are still for the whole recipe, with their note. */
  wholeRecipeNote?: string;
  wholeRecipe?: string[];
}

/** Ch.114: a dish's ingredients for the servings in the plan, as PortionIngredients shows them. */
export function portionIngredientText(recipe: RecipeDetail, servings: number, text?: RecipeText): PortionIngredientText {
  const asIs = (ls: string[]) => ls.map((line) => withEnglish(text?.line(line), line));
  const lines = recipe.ingredientLines;
  if (!lines) {
    const incomplete = recipe.catalogue === 'foodcom_kaggle' && !recipe.missingIngredientLines
      ? ` ${t('This ingredient list may be incomplete.')}` : '';
    return {
      note: t('The amounts of these ingredients are not known.') + incomplete,
      lines: recipe.ingredients.map((name) => withEnglish(text?.text(name), name)),
    };
  }
  if (!recipe.servings) {
    return {
      note: `${t('For the whole recipe, not for your {servings}.', { servings: servingsText(servings) })} `
        + t('The data does not say how many servings the recipe makes.'),
      lines: asIs(lines),
    };
  }
  const whole = t('the whole recipe ({servings})', { servings: servingsText(recipe.servings) });
  if (servings === recipe.servings) {
    return { note: t('For {servings}', { servings: servingsText(servings) }) + t(', which is the whole recipe.'), lines: asIs(lines) };
  }
  const split = portionLines(lines, servings, recipe.servings);
  if (split.scaled === 0) {
    return {
      note: `${t('For {whole}, not for your {servings}.', { whole, servings: servingsText(servings) })} `
        + t('These amounts could not be recalculated.'),
      lines: asIs(lines),
    };
  }
  return {
    note: t('For your {servings}', { servings: servingsText(servings) })
      + t(', calculated from a recipe that makes {servings} and rounded.', { servings: servingsText(recipe.servings) }),
    lines: split.portion.map((line, i) =>
      withEnglish(text?.line(split.portionFrom[i], servings / (recipe.servings as number)), line)),
    ...(split.wholeRecipe.length > 0 ? {
      wholeRecipeNote: `${t('Also needed, but not recalculated.')} ${t('These amounts are still for {whole}:', { whole })}`,
      wholeRecipe: asIs(split.wholeRecipe),
    } : {}),
  };
}

const NOT_LOADED = 'The ingredients and steps of this dish could not be loaded.';

/** Ch.114: ingredients as lines ("note", "- line", ...). */
function ingredientLinesOf(recipe: RecipeDetail, servings: number, text?: RecipeText): string[] {
  const p = portionIngredientText(recipe, servings, text);
  return [
    p.note, ...p.lines.map((line) => `- ${line}`),
    ...(p.wholeRecipe ? [p.wholeRecipeNote!, ...p.wholeRecipe.map((line) => `- ${line}`)] : []),
  ];
}

const stepLines = (recipe: RecipeDetail, text?: RecipeText) =>
  recipe.steps.length ? recipe.steps.map((step, i) => `${i + 1}. ${text?.text(step) ?? step}`) : [t('No steps in the data.')];

export function planToText(plan: MealPlan, recipes?: PlanRecipes, texts?: PlanTexts): string {
  const tg = plan.nutritionTargets;
  const lines = [
    t('Meal plan from {date}', { date: plan.startDate }),
    `${plural(plan.days, '{n} day', '{n} days')} x ${plural(plan.mealsPerDay, '{n} meal', '{n} meals')}, `
      + `${t('target {kcal}/day', { kcal: kcal(plan.targetDailyCalories) })}, ${label(plan.goal)}`,
  ];
  const notes = [...conditionNoteTexts(plan.healthConditions ?? []), ...planNotes(plan.noteCodes, plan.notes)];
  if (notes.length) lines.push('', t('Notes:'), ...notes.map((note) => `- ${note}`));
  for (const day of plan.dayPlans) {
    lines.push(
      '',
      t('Day {n} ({date}): {kcal} of {target} ({diff})', {
        n: day.dayIndex + 1, date: day.date, kcal: kcal(day.totalCalories), target: kcal(day.targetCalories),
        diff: signed(day.deviationPct),
      }),
    );
    for (const item of day.items) {
      lines.push(`  ${label(item.slot)}: ${dishName(item, texts)}, ${servingsText(item.servings)}, ${kcal(item.calories)}`);
      lines.push(`    ${dishNutritionText(item)}`);
      if (recipes) {
        const recipe = recipes.get(item.recipeId);
        if (!recipe) {
          lines.push(`    ${t(NOT_LOADED)}`);
        } else {
          lines.push(`    ${t('Ingredients')}:`, ...ingredientLinesOf(recipe, item.servings, texts?.get(item.recipeId)).map((line) => `      ${line}`));
          lines.push(`    ${t('Steps')}:`, ...stepLines(recipe, texts?.get(item.recipeId)).map((line) => `      ${line}`));
        }
      }
    }
    for (const side of day.sideFoods ?? []) {
      lines.push(`  ${t('Side food')}: ${sideName(side.name)}, ${sideAmount(side)}, ${kcal(side.calories)}`);
      lines.push(`    ${dishNutritionText({ nutrition: side, fiberG: side.fiberG, sugarG: side.sugarG })}`);
      if (side.alternatives.length) {
        lines.push(`    ${t('Or instead: {foods}', { foods: alternativesText(side.alternatives) })}`);
      }
    }
    const n = day.nutrition;
    if (n) {
      const range = (min?: number, max?: number, unit = 'g') =>
        min === undefined || max === undefined ? ''
          : min === 0 ? ` (${t('limit {max} {unit}', { max, unit })})` : ` (${t('target {min}-{max} {unit}', { min, max, unit })})`;
      lines.push(
        `  ${t('Protein')} ${n.proteinG} g${range(tg?.proteinG.min, tg?.proteinG.max)}, `
          + `${t('fat')} ${n.fatG} g${range(tg?.fatG.min, tg?.fatG.max)}, `
          + `${t('saturated fat')} ${n.saturatedFatG} g${range(tg ? 0 : undefined, tg?.saturatedFatMaxG)}, `
          + `${t('carbohydrate')} ${n.carbohydrateG} g${range(tg?.carbohydrateG.min, tg?.carbohydrateG.max)}, `
          + `${t('sodium')} ${n.sodiumMg} mg${range(tg ? 0 : undefined, tg?.sodiumMaxMg, 'mg')}`,
      );
    }
    lines.push(`  ${targetStatus(day)}`);
    if (changedServings(day).length > 0) {
      lines.push(`  ${t('Servings changed from the suggestion:')} ${changedServingsText(day, (item) => dishName(item, texts))}. ${t(ADJUSTED_PORTIONS_WARNING)}`);
    }
    const fs = day.fiberSugar;
    if (fs && (fs.fiberG !== null || fs.sugarG !== null)) {
      const fiberTarget = tg?.fiberMinG !== undefined;
      const advice = adviceText(fs, fiberTarget);
      lines.push(`  ${fiberSugarLine(fs, fiberTarget)}${advice ? ` ${advice}` : ''}`);
    }
  }
  lines.push('', t(NUTRITION_NOTE), '');
  // CRLF so Notepad on older Windows shows the lines too.
  return lines.join('\r\n');
}

// ---------------------------------------------------------------- workbook

type Cell = string | number | null;
/** `wrap`: columns whose cells keep their line breaks (ch.114). */
interface Sheet { name: string; header: string[]; rows: Cell[][]; widths: number[]; wrap?: number[] }

/** Excel keeps at most 32,767 characters in a cell. */
const MAX_CELL = 32000;
const cellText = (lines: string[]) => {
  const text = lines.join('\n');
  return text.length > MAX_CELL ? `${text.slice(0, MAX_CELL)}…` : text;
};

/** Ch.114: one row per dish with its ingredients and steps. */
function recipeSheet(plan: MealPlan, recipes: PlanRecipes, texts?: PlanTexts): Sheet {
  return {
    name: t('Recipes'),
    header: ['Day', 'Date', 'Meal', 'Dish', 'Servings', 'Ingredients', 'Steps'].map((h) => t(h)),
    widths: [6, 12, 11, 36, 9, 60, 90],
    wrap: [3, 5, 6],
    rows: plan.dayPlans.flatMap((day) => day.items.map((item): Cell[] => {
      const recipe = recipes.get(item.recipeId);
      const base: Cell[] = [day.dayIndex + 1, day.date, label(item.slot), dishName(item, texts), item.servings];
      const text = texts?.get(item.recipeId);
      return recipe
        ? [...base, cellText(ingredientLinesOf(recipe, item.servings, text)), cellText(stepLines(recipe, text))]
        : [...base, t(NOT_LOADED), null];
    })),
  };
}

export function planSheets(plan: MealPlan, recipes?: PlanRecipes, texts?: PlanTexts): Sheet[] {
  const tg = plan.nutritionTargets;
  const dishes: Sheet = {
    name: t('Dishes'),
    header: [
      'Day', 'Date', 'Meal', 'Dish', 'Servings', 'Suggested servings', 'kcal', 'kcal per serving',
      'Protein g', 'Fat g', 'Saturated fat g', 'Carbohydrate g', 'Sodium mg', 'Fibre g', 'Sugar g',
    ].map((h) => t(h)),
    widths: [6, 12, 11, 48, 9, 18, 8, 15, 10, 8, 15, 15, 10, 9, 9],
    rows: plan.dayPlans.flatMap((day) => day.items.map((item) => [
      day.dayIndex + 1, day.date, label(item.slot), dishName(item, texts), item.servings,
      item.suggestedServings ?? null,
      item.calories === null ? null : Math.round(item.calories),
      item.caloriesPerServing === null ? null : Math.round(item.caloriesPerServing),
      item.nutrition?.proteinG ?? null, item.nutrition?.fatG ?? null, item.nutrition?.saturatedFatG ?? null,
      item.nutrition?.carbohydrateG ?? null, item.nutrition?.sodiumMg ?? null,
      item.fiberG ?? null, item.sugarG ?? null,
    ]).concat((day.sideFoods ?? []).map((side): Cell[] => [
      day.dayIndex + 1, day.date, t('Side food'), `${sideName(side.name)} (${sideAmount(side)})`, side.portions,
      side.portions, side.calories, Math.round(side.calories / side.portions),
      side.proteinG, side.fatG, side.saturatedFatG, side.carbohydrateG, side.sodiumMg,
      side.fiberG, side.sugarG,
    ]))),
  };
  const days: Sheet = {
    name: t('Daily totals'),
    header: [
      'Day', 'Date', 'kcal', 'Target kcal', 'Difference %',
      'Protein g', 'Protein target g', 'Fat g', 'Fat target g', 'Saturated fat g', 'Saturated fat limit g',
      'Carbohydrate g', 'Carbohydrate target g', 'Sodium mg', 'Sodium limit mg', 'Result',
      'Fibre g', 'Fibre: at least g', 'Sugar g', 'Sugar advice: below g', 'Advice (not a target)',
      'Servings changed from the suggestion',
    ].map((h) => t(h)),
    widths: [6, 12, 8, 11, 12, 10, 16, 8, 12, 15, 20, 15, 21, 10, 15, 50, 9, 22, 9, 21, 40, 60],
    rows: plan.dayPlans.map((day) => {
      const n = day.nutrition;
      const range = (r?: { min: number; max: number }) => (r ? `${r.min}-${r.max}` : null);
      return [
        day.dayIndex + 1, day.date, Math.round(day.totalCalories), Math.round(day.targetCalories), day.deviationPct,
        n?.proteinG ?? null, range(tg?.proteinG), n?.fatG ?? null, range(tg?.fatG),
        n?.saturatedFatG ?? null, tg?.saturatedFatMaxG ?? null,
        n?.carbohydrateG ?? null, range(tg?.carbohydrateG), n?.sodiumMg ?? null, tg?.sodiumMaxMg ?? null,
        targetStatus(day),
        day.fiberSugar?.fiberG ?? null, day.fiberSugar?.fiberMinG ?? null,
        day.fiberSugar?.sugarG ?? null, day.fiberSugar?.sugarMaxG ?? null,
        fiberSugarAdvice(day, tg?.fiberMinG !== undefined) || null,
        changedServings(day).length > 0 ? `${changedServingsText(day, (item) => dishName(item, texts))}. ${t(ADJUSTED_PORTIONS_WARNING)}` : null,
      ];
    }),
  };
  const notes = [...conditionNoteTexts(plan.healthConditions ?? []), ...planNotes(plan.noteCodes, plan.notes)];
  const about: Sheet = {
    name: t('Plan'),
    header: [t('Meal plan'), ''],
    widths: [22, 80],
    rows: [
      [t('From'), plan.startDate],
      [t('Days'), plan.days],
      [t('Meals per day'), plan.mealsPerDay],
      [t('Target kcal per day'), Math.round(plan.targetDailyCalories)],
      [t('Goal'), label(plan.goal)],
      ...notes.map((note, i): Cell[] => [i === 0 ? t('Notes') : '', note]),
      ['', t(NUTRITION_NOTE)],
    ],
  };
  const sideRows = plan.dayPlans.flatMap((day) => (day.sideFoods ?? []).map((side): Cell[] => [
    day.dayIndex + 1, day.date, `${sideName(side.name)} (${sideAmount(side)})`, alternativesText(side.alternatives),
  ]));
  const sheets = [about, dishes, days];
  if (sideRows.length > 0) {
    sheets.push({
      name: t('Side foods'),
      header: ['Day', 'Date', 'Side food', 'Or instead'].map((h) => t(h)),
      widths: [6, 12, 48, 90],
      rows: sideRows,
    });
  }
  if (recipes) sheets.push(recipeSheet(plan, recipes, texts));
  return sheets;
}

export function planToXlsx(plan: MealPlan, recipes?: PlanRecipes, texts?: PlanTexts): Uint8Array {
  return workbook(planSheets(plan, recipes, texts));
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
// Characters XML 1.0 does not allow (control codes other than tab/newline/CR).
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const xml = (text: string) => text.replace(INVALID_XML, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 0 -> "A", 25 -> "Z", 26 -> "AA" */
export function columnName(index: number): string {
  let name = '';
  for (let i = index + 1; i > 0; i = Math.floor((i - 1) / 26)) name = String.fromCharCode(65 + ((i - 1) % 26)) + name;
  return name;
}

function cellXml(value: Cell, ref: string, style: number): string {
  const s = style ? ` s="${style}"` : '';
  if (value === null || value === '') return '';
  if (typeof value === 'number') return Number.isFinite(value) ? `<c r="${ref}"${s}><v>${value}</v></c>` : '';
  // Inline strings: Excel never evaluates them, so a name such as "=1+1" stays text.
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
}

function sheetXml(sheet: Sheet): string {
  const rows = [sheet.header, ...sheet.rows].map((row, r) => {
    const style = (c: number) => (r === 0 ? 1 : sheet.wrap?.includes(c) ? 2 : 0);
    const cells = row.map((value, c) => cellXml(value, `${columnName(c)}${r + 1}`, style(c))).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  const cols = sheet.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  return `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `<cols>${cols}</cols><sheetData>${rows}</sheetData></worksheet>`;
}

function workbook(sheets: Sheet[]): Uint8Array {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const files: [string, string][] = [
    ['[Content_Types].xml', `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" `
        + 'ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')
      + '</Types>'],
    ['_rels/.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${XML_HEAD}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets>`
      + sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
      + '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', `${XML_HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${rel}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
      + `<Relationship Id="rId${sheets.length + 1}" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    // Style 1 = bold, for the header row; style 2 = wrapped text at the top (ch.114, ingredients and steps).
    ['xl/styles.xml', `${XML_HEAD}<styleSheet xmlns="${main}">`
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1">'
      + '<alignment vertical="top" wrapText="1"/></xf></cellXfs>'
      + '</styleSheet>'],
    ...sheets.map((s, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]),
  ];
  const encoder = new TextEncoder();
  return zipStored(files.map(([name, text]) => [name, encoder.encode(text)]));
}

// ---------------------------------------------------------------- zip (stored, no compression)

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export function zipStored(files: [string, Uint8Array][]): Uint8Array {
  const encoder = new TextEncoder();
  const DOS_DATE = (1 << 5) | 1; // 1980-01-01: the file's content does not depend on the clock
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true); // version needed
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, 0, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true);
    entry.setUint16(4, 20, true); // made by
    entry.setUint16(6, 20, true);
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, 0, true);
    entry.setUint16(14, DOS_DATE, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, data.length, true);
    entry.setUint32(24, data.length, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);
    central.push(new Uint8Array(entry.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) { out.set(part, at); at += part.length; }
  return out;
}

/** Saves a file from the browser. */
export function download(fileName: string, content: Uint8Array | string, type: string) {
  const blob = new Blob([typeof content === 'string' ? content : content.slice().buffer], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Some browsers start the download after click() returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
