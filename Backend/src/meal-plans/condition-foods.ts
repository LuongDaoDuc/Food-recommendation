/**
 * Ch.127-128: foods to limit with some health conditions, found among the
 * ingredient names of a dish. Only foods the sources name (full entries:
 * Report/nguon_tham_khao_calo_dinh_duong.txt, section 18):
 *
 *   gout         NIAMS: alcohol (nonalcoholic beer too), red meat, organ meats,
 *                shellfish, sardines, anchovies, sugar-sweetened drinks.
 *   fatty_liver  EASL-EASD-EASO 2024: processed meat, sugar-sweetened drinks,
 *                alcohol. "Ultra-processed food" cannot be told from names.
 *
 *   chronic_kidney_disease  KDIGO 2024: less ultra-processed food; Decision 2388: no or
 *                little alcohol, less processed meat and sugary drinks.
 *   kidney_stones  NIDDK: animal protein, "especially organ meats" (its amount is
 *                limited by the protein target). Siener 2021, table 1, lists alcohol and
 *                sugar-sweetened soft drinks as unsuitable for every type; tea and
 *                coffee may be up to 0.5 L a day, so dishes with them stay.
 *   uric_acid_stones  Siener 2021: less purine; the purine-rich foods as for gout.
 *   hypertension, high_blood_lipids, cardiovascular  AHA/ACC 2013 (Eckel): red meat
 *                and sugary drinks; hypertension also alcohol (AHA/ACC 2025).
 *   type2_diabetes  ADA 2027, 5.13: red and processed meat, sugary drinks;
 *                Decision 5481: soft drinks with little or no sugar, at most 1-2
 *                units of alcohol.
 *   iron_deficiency  NHLBI: black tea, which can reduce how much iron is absorbed.
 *   reflux_gastritis  NIDDK: foods commonly linked to reflux: citrus fruit,
 *                tomatoes, alcohol, chocolate, coffee and other caffeine, mint,
 *                spicy food (REFLUX_RULES). High-fat food: plans already keep
 *                fat at 30 % of energy. People differ, which the app says.
 *
 * Osteoporosis has no food here: BHOF 2022 names only more than 2-3 alcoholic
 * drinks a day.
 *
 * Iron-deficiency anaemia with chronic kidney disease: red and organ meats are
 * limited too, so the plan takes its iron from other dishes. This is our own
 * way to settle the two: KDIGO 2024 advises against a lot of protein and for
 * more food from plants than from animals, but does not name red meat.
 *
 * Names carry no amounts, so a splash of wine counts as much as a steak, and
 * purines are not counted (no data). Stocks, sauces and seasonings are left
 * out: the sources do not name them.
 */
import type { HealthCondition } from '../nutrition/health-conditions';
import type { SideFood } from './side-foods';
import { LOW_POTASSIUM_SIDE_FOODS } from './side-foods.data';

type FoodGroup = 'alcohol' | 'red_meat' | 'organ_meat' | 'processed_meat' | 'shellfish' | 'small_fish' | 'sugary_drink'
  | 'black_tea' | 'reflux';

const LIMITED_GROUPS: Partial<Record<HealthCondition, readonly FoodGroup[]>> = {
  hypertension: ['red_meat', 'alcohol', 'sugary_drink'],
  high_blood_lipids: ['red_meat', 'sugary_drink'],
  cardiovascular: ['red_meat', 'sugary_drink'],
  type2_diabetes: ['red_meat', 'processed_meat', 'alcohol', 'sugary_drink'],
  iron_deficiency: ['black_tea'],
  gout: ['alcohol', 'red_meat', 'organ_meat', 'shellfish', 'small_fish', 'sugary_drink'],
  fatty_liver: ['processed_meat', 'alcohol', 'sugary_drink'],
  chronic_kidney_disease: ['processed_meat', 'alcohol', 'sugary_drink'],
  kidney_stones: ['organ_meat', 'alcohol', 'sugary_drink'],
  uric_acid_stones: ['organ_meat', 'red_meat', 'shellfish', 'small_fish'],
  reflux_gastritis: ['alcohol', 'reflux'],
};
const RED_AND_ORGAN_MEAT: readonly FoodGroup[] = ['red_meat', 'organ_meat'];

function limitedGroups(conditions: readonly HealthCondition[]): Set<FoodGroup> {
  const groups = new Set(conditions.flatMap((condition) => LIMITED_GROUPS[condition] ?? []));
  if (conditions.includes('iron_deficiency') && conditions.includes('chronic_kidney_disease')) {
    for (const group of RED_AND_ORGAN_MEAT) groups.add(group);
  }
  return groups;
}

interface Rule { food: string | null; groups: readonly FoodGroup[]; pattern: RegExp }
const word = (body: string) => new RegExp(`\\b(?:${body})\\b`);
/** A look-alike: the name stands for another food. */
const not = (body: string): Rule => ({ food: null, groups: [], pattern: word(body) });
const food = (name: string, groups: readonly FoodGroup[], body: string): Rule => ({ food: name, groups, pattern: word(body) });

/** The first rule that matches an ingredient name decides. Names: LIMITED_FOOD_NAMES in Frontend conditions.tsx. */
export const LIMITED_FOOD_RULES: readonly Rule[] = [
  not('soup|broth|stock|bouillon|consomme|gravy|seasoning|extract|flavou?r(?:ed|ing)?|vinegar|base|drippings|(?:bacon|beef|pork|ham|duck|goose|chicken) (?:fat|bones?|grease)|lard|tallow|suet|rub|relish|stuffing|boil|diet'),
  not('(?:oyster|clam|fish|shrimp|steak|worcestershire|hot dog|marinara|beer) (?:sauce|paste|juice|batter)|clamato'),
  not('(?:vegetarian|veggie|vegan|meatless|meat-free|imitation|soy|tofu) .+|seitan|tempeh'),
  not('(?:hot ?dog|hamburger|steak|sandwich|sausage) (?:buns?|rolls?)|oyster (?:crackers?|mushrooms?)|beefsteak tomato(?:es)?|kidney beans?|crab ?apples?|lamb\'?s (?:lettuce|quarters)'),
  not('goat\'?s? (?:cheese|milk|yogh?urt|butter)|port salut|ginger (?:root|juice)|(?:baking|bicarbonate of|club) soda|soda (?:crackers?|bread|water)|ginger beer bread|beer bread mix|wine (?:gums?|crackers?|leaves)|ale yeast|scotch bonnets?|(?:shrimp|prawn) crackers?|wine-cured'),
  not('(?:non-?alcoholic|alcohol-free|dealcoholized) (?!beers?\\b).*'),

  food('Alcohol', ['alcohol'], '(?<!\\b(?:root|ginger) )beers?|lagers?|stout|guinness|(?<!ginger )ales?|wines?|champagne|prosecco|burgundy|cabernet(?: sauvignon)?|merlot|chardonnay|sherry|(?:ruby|tawny|white) port|vermouth|marsala|madeira|sake|mirin|shaoxing|brandy|cognac|bourbon|whisk(?:e)?y|(?<!pork )scotch|rum|vodka|tequila|gin|liqueurs?|schnapps|kahlua|amaretto|cointreau|curacao|grand marnier|triple sec|frangelico|limoncello|baileys?(?: irish cream)?|irish cream|hard cider|kirsch|calvados'),
  { food: 'Alcohol', groups: ['alcohol'], pattern: /^port$/ },
  food('Sugary drinks', ['sugary_drink'], 'cola|coca-cola|coke|pepsi|dr\\.? pepper|sprite|7-?up|mountain dew|root beer|ginger ale|ginger beer|(?:lemon-lime|orange|grape|cream|strawberry|cherry|lemon|lime) soda|soda pop|soft drinks?|kool-aid|lemonade|limeade|fruit punch|hawaiian punch|sweetened (?:iced )?tea|energy drinks?'),
  // "Tea" alone is black tea; green and herbal teas are not named by the source.
  { food: 'Black tea', groups: ['black_tea'], pattern: /^(?:(?:strong|brewed|iced|instant|loose|cold|hot|unsweetened) )*(?:(?:black|earl grey|english breakfast|darjeeling|assam|ceylon|chai|orange pekoe) )?tea(?: ?bags?| leaves| powder)?$/ },
  food('Organ meats', ['organ_meat'], 'livers?|kidneys?|sweetbreads?|tongues?|brains?|gizzards?|giblets?|tripe|chicken hearts?|beef hearts?|liverwurst|foie gras|haggis'),
  food('Sardines or anchovies', ['small_fish'], 'sardines?|anchov(?:y|ies)'),
  food('Shellfish', ['shellfish'], 'shrimps?|prawns?|lobsters?|(?:lump |king |snow |dungeness |soft-shell )?crabs?|crab ?meat|crayfish|crawfish|langoustines?|clams?|mussels?|oysters?|(?<!veal )scallops|(?:sea|bay) scallops?|conch|squid|calamari|octopus|shellfish|mixed seafood|seafood mix'),
  // Poultry is not red meat, but its sausage, bacon and ham are processed.
  food('Processed meat', ['processed_meat'], '(?:chicken|turkey) (?:\\w+ )?(?:hot ?dogs?|frankfurters?|franks|\\w*sausages?|bacon|ham|pepperoni|bologna|salami|lunch ?meat|kielbasa)|(?:smoked|deli|lunch) (?:chicken|turkey)'),
  food('Processed meat', ['processed_meat', 'red_meat'], 'bacon|pancetta|lardons?|hot ?dogs?|frankfurters?|wieners?|franks|\\w*sausages?|salami|pepperoni|ham|hams|hamhocks?|bologna|mortadella|prosciutto|chorizo|kielbasa|bratwursts?|knockwurst|andouille|linguica|pastrami|corned beef|beef jerky|jerky|lunch ?meats?|deli meats?|spam|capicola|soppressata|dried beef'),
  not('(?:chicken|turkey|tuna|salmon|swordfish|halibut|cod|fish|cauliflower|portabella|ostrich|duck) (?:\\w+ )?(?:steaks?|burgers?|meatballs?|ribs?|chops?)|ground (?:chicken|turkey)'),
  food('Pork', ['red_meat'], 'pork|spare ?ribs?|baby[ -]back ribs?|carnitas|rack of ribs'),
  food('Beef', ['red_meat'], 'beef|steaks?|tri-tip|hamburgers?|sirloin|brisket|ground (?:chuck|round|meat|sirloin)|chuck(?: roast)?|(?:round|rump|pot|rib) roast|short ribs?|filet mignon|london broil|prime rib|meatballs?|meatloaf(?: mix)?|stew(?:ing)? meat|oxtails?|veal'),
  food('Lamb or game', ['red_meat'], 'lamb|mutton|venison|bison|buffalo meat|ground buffalo|goat(?: meat)?|elk|rabbit'),
];

/** Reflux, apart from the rules above: a sauce or a juice of these foods counts too. */
export const REFLUX_RULES: readonly Rule[] = [
  not('lemon ?grass|lemon (?:balm|verbena|thyme|basil)|lime leaves|curry leaves|lemon[- ]pepper seasoning|(?:orange|lemon) (?:bell |sweet )?peppers?|sweet potato(?:es)?|coffee (?:creamer|filters?|cake)|tea ?(?:biscuits?|cakes?|towels?)|tea tree|decaf\\w*(?: \\w+)*|herbal tea|rooibos|chamomile'),
  food('Citrus fruit', ['reflux'], '(?:lemon|lime|orange|grapefruit|tangerine|clementine|mandarin|kumquat|citrus|citron|yuzu|satsuma|pomelo)s?|lemonade|limeade|marmalade|mandarin oranges?'),
  food('Tomatoes', ['reflux'], '(?:\\w*tomato(?:es)?)|marinara(?: sauce)?|ketchup|catsup|passata|pizza sauce|spaghetti sauce|pasta sauce|salsa|rotel\\w*|clamato|v8(?: juice)?|(?:seafood )?cocktail sauce|sofrito(?: sauce)?|pico de gallo'),
  food('Chocolate', ['reflux'], 'chocolates?|cocoa|cacao|nutella|oreos?|fudge|brownie mix'),
  food('Coffee or tea', ['reflux'], 'coffee|espresso|cappuccino|(?:black|green|earl grey|iced|instant|chai|jasmine|oolong|strong) tea|tea ?bags?|tea leaves|tea|kahlua|matcha|cola|coca-cola|coke|pepsi|energy drinks?'),
  food('Mint', ['reflux'], 'mint|mints|peppermints?|spearmint|mint leaves|creme de menthe'),
  food('Spicy food', ['reflux'], 'chil(?:i|e|li|ie|es|is|lies|ies)(?: (?:powder|flakes?|sauce|paste|oil))?|jalapenos?|habaneros?|serranos?|chipotles?|poblanos?|cayenne(?: pepper)?|hot (?:pepper )?sauce|tabasco(?: sauce)?|sriracha|harissa|sambal(?: oelek)?|gochujang|wasabi|horseradish|(?:crushed )?red pepper flakes?|crushed red peppers?|hot (?:red |green |banana )?peppers?|hot paprika|cajun seasoning|creole seasoning|curry(?: (?:powder|paste))?|thai peppers?|scotch bonnets?|pepper ?jack(?: cheese)?|jack pepper cheese|ground red pepper|(?:red )?pepper sauce|picante sauce|(?:green |red )?enchilada sauce|taco (?:sauce|seasoning)(?: mix)?|mole|(?:cajun|creole) spices|jerk seasoning|aleppo pepper|new mexico peppers?|pepperoncini(?: peppers?)?|(?:hot|spicy) (?:\\w+ )*(?:sausages?|mustard|links?)|ro-?tel'),
];

function ruleOf(ingredient: string, rules: readonly Rule[] = LIMITED_FOOD_RULES): Rule | null {
  const name = ingredient.toLowerCase().replace(/\s+/g, ' ').trim();
  return rules.find((rule) => rule.pattern.test(name)) ?? null;
}

function foodsOf(ingredients: readonly string[], groups: ReadonlySet<FoodGroup>): string[] {
  const found = new Set<string>();
  for (const ingredient of ingredients) {
    for (const rule of [ruleOf(ingredient), groups.has('reflux') ? ruleOf(ingredient, REFLUX_RULES) : null]) {
      if (rule?.food && rule.groups.some((group) => groups.has(group))) found.add(rule.food);
    }
  }
  return [...found];
}

/** True when these conditions have foods to limit. */
export function conditionsLimitFoods(conditions: readonly HealthCondition[]): boolean {
  return limitedGroups(conditions).size > 0;
}

/** Foods to limit in a dish for these conditions, each once. */
export function limitedFoods(ingredients: readonly string[], conditions: readonly HealthCondition[]): string[] {
  const groups = limitedGroups(conditions);
  return groups.size === 0 ? [] : foodsOf(ingredients, groups);
}

/**
 * The same foods with the condition that limits them, for the plan page. Red
 * and organ meat for anaemia with kidney disease go with the kidney disease.
 */
export function limitedFoodsByCondition(ingredients: readonly string[], conditions: readonly HealthCondition[]) {
  return conditions.flatMap((condition) => {
    const pair: HealthCondition[] = condition === 'chronic_kidney_disease' && conditions.includes('iron_deficiency')
      ? ['iron_deficiency', condition] : [condition];
    const foods = limitedFoods(ingredients, pair);
    return foods.length > 0 ? [{ condition, foods }] : [];
  });
}

const MEAT_WITH_IRON: ReadonlySet<FoodGroup> = new Set(RED_AND_ORGAN_MEAT);
/** Red or organ meat in a dish (counted by the experiments). */
export function hasRedOrOrganMeat(ingredients: readonly string[]): boolean {
  return foodsOf(ingredients, MEAT_WITH_IRON).length > 0;
}

/**
 * Ch.128, National Kidney Foundation ("Potassium and Your CKD Diet", 2011): above
 * this much in a portion a food is high in potassium, and "more than 1 portion can
 * make a lower potassium food into a higher potassium food", so the portions of a
 * side food together stay within it too.
 */
export const HIGH_POTASSIUM_MG = 200;
/**
 * Side foods under that amount by USDA values which the list of high-potassium
 * foods names at about this portion: nuts and seeds (1 ounce), raw carrots, dried fruit.
 */
const NAMED_HIGH_POTASSIUM: ReadonlySet<string> = new Set([
  'cashews', 'hazelnuts', 'peanuts', 'walnuts', 'chia_seeds', 'carrot', 'dried_figs',
]);

/**
 * Fruit over 200 mg in the table's portion (1 cup, 1 medium) which the list of
 * low-potassium foods names at about half of it (1/2 cup, 1 small): half a portion is offered.
 */
const LOW_POTASSIUM_AT_HALF: ReadonlySet<string> = new Set(['grapes', 'strawberries', 'peach', 'pear']);

/** The side foods a plan may start from: five low-potassium foods are added only on a doctor's advice (user's tick). */
export function sideFoodTableFor(conditions: readonly HealthCondition[], table: readonly SideFood[]): readonly SideFood[] {
  return conditions.includes('ckd_limit_potassium') ? [...table, ...LOW_POTASSIUM_SIDE_FOODS] : table;
}

/** Side foods without a food to limit: 95 foods leave enough others, so here they are left out, not only preferred less. */
export function sideFoodsForConditions<T extends { key: string; name: string; micronutrients: { potassium: number | null }; maxPortions?: number }>(
  foods: readonly T[], conditions: readonly HealthCondition[],
): T[] {
  const allowed = foods.filter((side) => limitedFoods([side.name], conditions).length === 0);
  if (!conditions.includes('ckd_limit_potassium')) return allowed;
  return allowed
    .filter(({ key, micronutrients: { potassium } }) =>
      potassium !== null && !NAMED_HIGH_POTASSIUM.has(key)
      && potassium * (LOW_POTASSIUM_AT_HALF.has(key) ? 0.5 : 1) <= HIGH_POTASSIUM_MG)
    .map((side) => ({ ...side, maxPortions: HIGH_POTASSIUM_MG / Math.max(1, side.micronutrients.potassium!) }));
}
