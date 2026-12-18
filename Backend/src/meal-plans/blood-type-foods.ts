/**
 * Ch.122 (requested for the thesis): an optional, off-by-default preference for
 * the foods of the "blood type diet" lists.
 *
 * There is NO evidence that eating by ABO blood type improves health:
 *   - Cusack et al. 2013 (systematic review, Am J Clin Nutr 98:99-104): no
 *     study of the health effects of ABO blood type diets was found.
 *   - Wang et al. 2014 (PLoS ONE 9(1):e84749, n = 1,455): associations with
 *     some of the diets did not depend on the person's blood type.
 * So this never wins over a target, a filter or an earlier planning step; it
 * only chooses between dishes the planner holds to be as good.
 *
 * Marks: Wang 2014, Appendix S1 (CC BY), in the order A, B, AB, O:
 * '+' recommended, '-' to avoid, '/' neutral. The paper gives +1/-1 per
 * serving eaten; here each listed food found among a dish's ingredient names
 * counts once, because the names have no amounts per person.
 *
 * Left out: foods neutral for every type, and finished dishes (pizza, sandwich,
 * pancakes, ...), which are not ingredients. Two entries are narrower than the
 * list: "milk" without a fat content is taken as 1-2 % milk, and bell peppers
 * count only when the name gives the colour.
 */
export const BLOOD_TYPES = ['A', 'B', 'AB', 'O'] as const;
export type BloodType = (typeof BLOOD_TYPES)[number];

export function isBloodType(value: unknown): value is BloodType {
  return typeof value === 'string' && (BLOOD_TYPES as readonly string[]).includes(value);
}

export interface BloodTypeRule {
  /** Name shown to the user; null = a look-alike that is not on the list. */
  food: string | null;
  /** Row of Appendix S1 the marks come from. */
  source?: string;
  /** A, B, AB, O. */
  marks?: string;
  /** The list recommends it for some type, but processed meat is never counted as recommended. */
  processedMeat?: boolean;
  pattern: RegExp;
}

const word = (body: string) => new RegExp(`\\b(?:${body})\\b`);
const not = (body: string): BloodTypeRule => ({ food: null, pattern: word(body) });
const food = (name: string, source: string, marks: string, body: string): BloodTypeRule =>
  ({ food: name, source, marks, pattern: word(body) });

/** The first rule that matches an ingredient name decides. */
export const BLOOD_TYPE_RULES: readonly BloodTypeRule[] = [
  // Not the food itself: seasonings, oils, stocks, flavourings, other products.
  not('(?:onion|garlic|celery|tomato|mustard|curry|chili|chile) (?:powder|salt|seeds?|flakes|bouillon)'),
  not('soup|broth|stock|bouillon|consomme|gravy|seasoning|extract|flavou?r(?:ed|ing)?|liqueur|vodka|base|(?<!\\b(?:in|with) (?:\\w+ ){0,3})oils?(?!-)|vinegar|zest|rind|peels?|starch|syrup|dressing|mix|ketchup|catsup|salsa|pesto|sprinkles|shortening|margarine|lard|drippings|(?:bacon|chicken|duck|goose|pork|beef) fat|pasta water'),
  not('(?:fish|oyster|soy|hoisin|shrimp|crab) (?:sauce|paste)|bread ?crumbs?|breadcrumbs?|panko|croutons?|stuffing|flour(?! tortillas?)|corn ?(?:starch|flour|meal|bread)|cornstarch|cornmeal|cornflour|cornbread'),
  not('(?:peanut|almond|cashew|apple|cocoa|nut|shea|body|pumpkin) butter|butter ?(?:beans?|lettuce|milk|scotch|nut|cup|fingers?)(?: \\w+)*|buttermilk|butternut(?: squash)?|butterscotch|buttercup squash'),
  not('(?:coconut|almond|rice|oat|condensed|evaporated|chocolate|malted|powdered|dry|goat\'?s?) milk|milk (?:chocolate|powder)|chocolate|half-and-half'),
  not('(?:red|black|white|cayenne|ground|crushed|dried|hot|chili|chile|jalapeno) pepper flakes|crushed red peppers?|ground red peppers?|hot red peppers?|dried red peppers?|red chili peppers?|red chile peppers?|green peppercorns?|green chil(?:i|e|ies|is|es)(?: peppers?)?'),
  not('(?:vanilla|coffee|espresso|cocoa|jelly|soya?|fermented black|mung) ?beans?|bean (?:sprouts?|paste|sauce|curd sheets?|threads?|thread noodles)|beansprouts?'),
  not('(?:green|spring|salad) onions?|scallions?|shallots?|chives?'),
  not('rice (?:noodles?|vermicelli|krispies?|paper|wine|wrappers?)|water chestnuts?|orange (?:bell )?peppers?|orange roughy|mandarin oranges?|mandarins?|kaffir lime|liver sausage|beef jerky'),
  // Found by reading the 1,126 ingredient names of the dishes planned for seed 20270133.
  not('(?:vegetarian|veggie|vegan|meatless|meat-free|imitation) .+|(?:hot ?dog|hamburger|steak|sandwich) (?:buns?|rolls?)|steak (?:sauce|seasoning|rub)|(?:pasta|spaghetti|pizza) sauce|spaghetti squash|marmalade|preserves|jams?|jelly|butter (?:spread|substitute)'),

  // Meat, fish and eggs.
  food('Chicken liver', 'Chicken liver', '/--/', '(?:chicken|turkey|duck) livers?'),
  food('Liver', 'Liver', '-//+', 'livers?'),
  food('Bacon', 'Bacon', '----', 'bacon|pancetta|lardons?'),
  food('Chicken or turkey hot dogs', 'Chicken/Turkey hotdogs', '/--/', '(?:chicken|turkey) (?:hot ?dogs?|frankfurters?|franks)'),
  { ...food('Hot dogs', 'Hotdogs', '-/-+', 'hot ?dogs?|frankfurters?|wieners?|franks'), processedMeat: true },
  { ...food('Processed meat', 'Processed meat', '-/-+', '\\w*sausages?|salami|pepperoni|ham|hams|bologna|prosciutto|chorizo|kielbasa|bratwursts?|pastrami|corned beef|lunch ?meats?|deli meats?|spam'), processedMeat: true },
  food('Pork', 'Pork', '----', 'pork|spareribs?|baby[ -]back ribs?'),
  food('Beef', 'Beef', '-/-+', 'beef|(?<!\\b(?:tuna|salmon|swordfish|halibut|cod|fish|lamb|venison|turkey|chicken|cauliflower) )steaks?|tri-tip|hamburgers?|sirloin|brisket|ground chuck|chuck roast|round roast|rump roast|filet mignon'),
  food('Chicken or turkey', 'Chicken/Turkey without skin', '/--/', 'chickens?|turkeys?'),
  food('Shrimp', 'Shrimp', '---/', 'shrimps?|prawns?'),
  food('Dark meat fish', 'Dark meat fish', '+++/', '(?:ahi|yellowfin|bluefin|fresh) tuna|tuna (?:steaks?|fillets?)|salmon|mackerels?|sardines?|bluefish|swordfish'),
  food('Canned tuna', 'Canned tuna', '//+/', 'tuna|tunafish'),
  food('White fish', 'Other fish', '++++', 'cod|codfish|haddock|halibut|tilapia|flounder|sole|red snapper|snapper|white fish|whitefish|fish (?:fillets?|steaks?)|pollock'),

  // Dairy and soy.
  food('Soy milk', 'Soy milk', '+-//', 'soy ?milk|soya milk'),
  food('Skim milk', 'Skim milk', '-+/-', '(?:skim|skimmed|nonfat|non-fat|fat-free|fat free) milk'),
  food('Whole milk', 'Whole milk', '-+--', 'whole milk'),
  food('Cottage cheese', 'Cottage cheese', '-++-', 'cottage cheese'),
  food('Cream cheese', 'Cream cheese', '-//-', 'cream cheese|neufchatel(?: cheese)?'),
  food('Cheese', 'Other cheese', '/++/', 'cheeses?|parmesan|mozzarella|cheddar|feta|gruyere|provolone|gouda|brie|romano|monterey jack|velveeta|ricotta|mascarpone|queso fresco|asiago|pecorino'),
  food('Yogurt', 'Plain yogurt', '/++-', 'yogh?urts?'),
  food('Tofu', 'Tofu', '+-+/', 'tofu|bean curd'),
  food('Butter', 'Butter', '-/-/', 'butter|ghee'),
  food('Milk', 'Milk 1-2%', '-+/-', 'milk'),

  // Vegetables and beans.
  food('Mixed vegetables', 'Mixed vegetables', '++++', 'mixed vegetables'),
  food('Green beans', 'String beans', '+///', '(?:green|string|french|runner|wax) beans?|haricots? verts?'),
  food('Beans', 'Beans', '+-/-', '(?:kidney|black|pinto|white|navy|cannellini|great northern|red|refried|baked|lima|borlotti|garbanzo|fava|broad) beans?|beans?'),
  food('Broccoli', 'Broccoli', '++++', 'broccoli|broccoli florets?'),
  food('Cauliflower', 'Cauliflower', '/++-', 'cauliflowers?'),
  food('Brussels sprouts', 'Brussels Sprouts', '/+//', 'brussels? sprouts?'),
  food('Cabbage', 'Cabbage', '-+//', 'cabbages?|coleslaw'),
  food('Kale', 'Kale', '++++', 'kale'),
  food('Spinach', 'Cooked spinach', '+//+', 'spinach(?! (?:pasta|linguine|fettuccine|noodles?|tortillas?))'),
  food('Romaine lettuce', 'Romaine lettuce', '+//+', 'romaine(?: lettuce)?'),
  food('Carrots', 'Cooked carrots', '++//', 'carrots?'),
  food('Celery', 'Celery', '+/+/', 'celery'),
  food('Green peppers', 'Green peppers', '-+-/', 'green (?:bell |sweet )?peppers?|green capsicums?'),
  food('Red peppers', 'Red peppers', '-+-+', 'red (?:bell |sweet )?peppers?|red capsicums?'),
  food('Tomatoes', 'Tomatoes', '--//', '\\w*tomato(?:es)?'),
  food('Onions', 'Onions', '+//+', 'onions?'),
  food('Okra', 'Okra', '+//+', 'okra'),
  food('Eggplant', 'Eggplant', '-++/', 'eggplants?|aubergines?'),
  food('Sweet potatoes or yams', 'Yams', '-++/', 'yams?|sweet potato(?:es)?'),
  food('Potato chips', 'Potato chips', '-//-', 'potato chips'),
  food('Potatoes', 'Potatoes (baked)', '-//-', 'potato(?:es)?|french fries|hash browns?'),
  food('Cucumber', 'Cucumber', '//+-', 'cucumbers?'),
  food('Olives', 'Olives', '----', 'olives?'),
  food('Beets', 'Beets', '/++/', 'beets?|beetroots?'),
  food('Avocado', 'Avocado', '/---', 'avocados?'),

  // Grains.
  food('Corn or tortilla chips', 'Corn chips', '/---', '(?:corn|tortilla) chips|doritos|fritos'),
  food('Tortillas', 'Tortillas', '///-', '(?:corn |flour )?tortillas?'),
  food('Cold cereal', 'Cold cereal', '/-/-', 'corn ?flakes(?: cereal)?|cereals?|cheerios|granola'),
  food('Corn', 'Corn', '/---', 'corn|corn kernels|sweetcorn'),
  food('Oatmeal', 'Cooked oatmeal', '+++/', 'oats?|oatmeal|rolled oats'),
  food('Oat bran', 'Cooked oat bran', '+++/', 'oat bran'),
  food('Rice', 'White rice', '//+/', 'rice'),
  food('Whole grain pasta', 'Whole grain pasta', '--/-', 'whole ?(?:wheat|grain)[a-z -]* (?:pasta|spaghetti|penne|macaroni|noodles?|linguine|fettuccine)'),
  food('Pasta', 'Pasta', '///-', 'pasta|spaghetti|spaghettini|conchiglie|macaroni|penne|linguine|fettuccine|fettucine|lasagnas?|lasagne(?: noodles)?|rigatoni|rotini|orzo|vermicelli|ravioli|tortellini|noodles?'),
  food('Barley', 'Barley', '///-', 'barley|pearl barley'),
  food('Bulgur', 'Bulgur', '/-/-', 'bulgh?[ua]r(?: wheat)?'),
  food('Other grains', 'Other grains', '///-', 'couscous|quinoa|millet'),
  food('Crackers', 'Crackers', '///-', '\\w* ?crackers?|saltines?'),
  food('Muffins', 'Muffins', '-//-', '(?:english )?muffins?'),
  food('Bagels', 'Bagel', '///-', 'bagels?'),
  food('Biscuits', 'Biscuits', '///-', 'biscuits?'),
  food('Dark bread', 'Dark bread', '/-//', '(?:whole ?wheat|wholemeal|brown|rye|pumpernickel) bread'),
  food('White bread', 'White bread', '///-', '(?:white|french|italian|sourdough) bread|baguettes?'),

  // Fruit.
  food('Grapefruit', 'Grapefruit', '+/+/', 'grapefruits?(?: juice)?'),
  food('Oranges', 'Orange', '-/--', 'oranges?|orange juice'),
  food('Grapes', 'Grapes', '/++/', 'grapes?'),
  food('Prunes', 'Prunes', '+//+', 'prunes?'),
  food('Bananas', 'Bananas', '-+-+', 'bananas?'),
  food('Cantaloupe', 'Cantaloupe', '///-', 'cantaloupes?'),
  food('Honeydew', 'Honeydew', '-//-', 'honeydews?(?: melon)?'),
  food('Watermelon', 'Watermelon', '/++/', 'watermelons?'),
  food('Blueberries', 'Blueberries', '+//+', 'blueberr(?:y|ies)'),
  food('Cranberries', 'Cranberries', '+++/', 'cranberr(?:y|ies)|craisins'),
  food('Dried apricots', 'Dried apricot', '+///', 'dried apricots?'),
  food('Tropical fruit', 'Tropical fruits', '-++/', 'pineapples?|mango(?:e?s)?|papayas?'),
];

/** The rule that decides an ingredient name; null = not on the list. */
export function bloodTypeRule(ingredient: string): BloodTypeRule | null {
  const name = ingredient.toLowerCase().replace(/\s+/g, ' ').trim();
  const rule = BLOOD_TYPE_RULES.find((candidate) => candidate.pattern.test(name));
  return rule && rule.food !== null ? rule : null;
}

export interface BloodTypeMatch {
  recommended: string[];
  avoid: string[];
}

/** Foods of the list in a dish, each once; processed meat is never "recommended". */
export function bloodTypeMatch(ingredients: readonly string[], type: BloodType): BloodTypeMatch {
  const column = BLOOD_TYPES.indexOf(type);
  const recommended = new Set<string>();
  const avoid = new Set<string>();
  for (const ingredient of ingredients) {
    const rule = bloodTypeRule(ingredient);
    if (!rule) continue;
    const mark = rule.marks![column];
    if (mark === '-') avoid.add(rule.food!);
    if (mark === '+' && !rule.processedMeat) recommended.add(rule.food!);
  }
  return { recommended: [...recommended], avoid: [...avoid] };
}

/** +1 per recommended food, -1 per food to avoid (as the paper scores servings). */
export function bloodTypePoints(ingredients: readonly string[], type: BloodType): number {
  const { recommended, avoid } = bloodTypeMatch(ingredients, type);
  return recommended.length - avoid.length;
}
