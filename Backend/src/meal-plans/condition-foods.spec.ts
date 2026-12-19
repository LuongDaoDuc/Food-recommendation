import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conditionsLimitFoods, hasRedOrOrganMeat, LIMITED_FOOD_RULES, limitedFoods, REFLUX_RULES, limitedFoodsByCondition, sideFoodsForConditions, sideFoodTableFor } from './condition-foods';
import { chooseSideFoods, sideFoodRecipe, sideFoodTable } from './side-foods';

const gout = (...names: string[]) => limitedFoods(names, ['gout']);
const liver = (...names: string[]) => limitedFoods(names, ['fatty_liver']);

describe('foods to limit with gout and fatty liver (ch.127)', () => {
  it('finds the foods NIAMS names for gout, each once', () => {
    expect(gout('Beef liver', 'ground beef', 'sirloin steak', 'shrimp', 'anchovy fillets', 'dry white wine', 'cola'))
      .toEqual(['Organ meats', 'Beef', 'Shellfish', 'Sardines or anchovies', 'Alcohol', 'Sugary drinks']);
    expect(gout('lamb chops', 'pork tenderloin', 'bacon', 'nonalcoholic beer')).toEqual(['Lamb or game', 'Pork', 'Processed meat', 'Alcohol']);
    expect(gout('chicken breast', 'salmon', 'canned tuna', 'turkey sausage', 'tofu', 'lentils')).toEqual([]);
  });

  it('finds processed meat, alcohol and sugary drinks for fatty liver, but not fresh meat', () => {
    expect(liver('turkey bacon', 'hot italian sausage', 'rum', 'root beer')).toEqual(['Processed meat', 'Alcohol', 'Sugary drinks']);
    expect(liver('ground beef', 'pork chops', 'shrimp', 'chicken liver')).toEqual([]);
  });

  it('leaves look-alikes alone', () => {
    expect(limitedFoods([
      'beef broth', 'red wine vinegar', 'oyster sauce', 'oyster mushrooms', 'kidney beans', 'goat cheese', 'baking soda', 'club soda',
      'ginger root', 'beefsteak tomato', 'hamburger buns', 'steak sauce', 'salmon steaks', 'ground turkey', 'vegetarian ground beef',
      'scotch bonnet peppers', 'imitation crabmeat', 'diet cola', 'nonalcoholic wine', 'worcestershire sauce', 'celery ribs', 'rum extract',
      'ham bone', 'chicken stock', 'portabella mushrooms',
    ], ['gout', 'fatty_liver'])).toEqual([]);
  });

  it('finds what NIDDK links to reflux, also in sauces (ch.128)', () => {
    const reflux = (...names: string[]) => limitedFoods(names, ['reflux_gastritis']);
    expect(reflux('lemon juice', 'tomato sauce', 'cocoa powder', 'instant coffee', 'fresh mint leaves', 'chili powder', 'red wine'))
      .toEqual(['Citrus fruit', 'Tomatoes', 'Chocolate', 'Coffee or tea', 'Mint', 'Spicy food', 'Alcohol']);
    expect(reflux('lemongrass', 'orange bell pepper', 'black pepper', 'red pepper', 'decaffeinated coffee', 'steak', 'rice')).toEqual([]);
    expect(gout('lemon juice', 'tomatoes')).toEqual([]);
  });

  it('limits organ meats with stones, and purine-rich food with uric acid stones (ch.128)', () => {
    expect(limitedFoods(['chicken livers', 'beef', 'shrimp'], ['kidney_stones'])).toEqual(['Organ meats']);
    expect(limitedFoods(['red wine', 'cola', 'black tea', 'coffee'], ['kidney_stones'])).toEqual(['Alcohol', 'Sugary drinks']);
    expect(limitedFoods(['chicken livers', 'beef', 'shrimp'], ['kidney_stones', 'uric_acid_stones'])).toEqual(['Organ meats', 'Beef', 'Shellfish']);
  });

  it('limits what the sources name for blood pressure, lipids, heart disease, diabetes and anaemia (ch.128)', () => {
    const all = ['beef', 'turkey bacon', 'red wine', 'cola', 'black tea', 'chicken breast', 'salmon'];
    expect(limitedFoods(all, ['hypertension'])).toEqual(['Beef', 'Alcohol', 'Sugary drinks']);
    expect(limitedFoods(all, ['high_blood_lipids'])).toEqual(['Beef', 'Sugary drinks']);
    expect(limitedFoods(all, ['cardiovascular'])).toEqual(['Beef', 'Sugary drinks']);
    expect(limitedFoods(all, ['type2_diabetes'])).toEqual(['Beef', 'Processed meat', 'Alcohol', 'Sugary drinks']);
    expect(limitedFoods(all, ['iron_deficiency'])).toEqual(['Black tea']);
    expect(limitedFoods(['tea bags', 'tea', 'strong brewed tea'], ['iron_deficiency'])).toEqual(['Black tea']);
    expect(limitedFoods(['green tea', 'herbal tea', 'tea biscuits', 'steak'], ['iron_deficiency'])).toEqual([]);
  });

  it('is empty for the other conditions', () => {
    expect(conditionsLimitFoods(['osteoporosis', 'lactose_intolerance'])).toBe(false);
    expect(limitedFoods(['beef', 'wine'], ['osteoporosis', 'iron_deficiency'])).toEqual([]);
    // Anaemia with kidney disease: iron from other dishes than red and organ meat.
    expect(limitedFoods(['beef', 'shrimp', 'wine'], ['iron_deficiency', 'chronic_kidney_disease'])).toEqual(['Beef', 'Alcohol']);
    expect(limitedFoodsByCondition(['beef', 'wine'], ['iron_deficiency', 'chronic_kidney_disease', 'fatty_liver'])).toEqual([
      { condition: 'chronic_kidney_disease', foods: ['Beef', 'Alcohol'] }, { condition: 'fatty_liver', foods: ['Alcohol'] },
    ]);
    expect(limitedFoods(['beef', 'bacon'], ['chronic_kidney_disease'])).toEqual(['Processed meat']);
    expect(hasRedOrOrganMeat(['lean beef'])).toBe(true);
    expect(hasRedOrOrganMeat(['chicken thighs', 'spinach', 'shrimp'])).toBe(false);
  });

  it('leaves sardines and conch out of the side foods with gout only', () => {
    const all = sideFoodTable();
    const left = sideFoodsForConditions(all, ['gout']).map((food) => food.key);
    expect(all.filter((food) => !left.includes(food.key)).map((food) => food.name).sort()).toEqual(['Canned sardines in oil', 'Conch, cooked']);
    expect(sideFoodsForConditions(all, ['fatty_liver', 'iron_deficiency'])).toHaveLength(all.length);
  });

  it('keeps side foods under 200 mg of potassium a portion when a doctor asked for less (ch.128)', () => {
    const advised = ['chronic_kidney_disease', 'ckd_limit_potassium'] as const;
    const left = sideFoodsForConditions(sideFoodTableFor(advised, sideFoodTable()), advised);
    // Low-protein foods of the same list are added for this person only.
    expect(sideFoodTableFor(['chronic_kidney_disease'], sideFoodTable())).toHaveLength(95);
    expect(left.map((food) => food.key)).toEqual(expect.arrayContaining(['white_rice', 'rice_noodles', 'pasta', 'white_bread', 'applesauce', 'grapes']));
    expect(left.find((food) => food.key === 'grapes')!.maxPortions).toBeLessThan(1);
    const keys = left.map((food) => food.key);
    for (const key of ['banana', 'walnuts', 'carrot', 'dried_figs']) expect(keys).not.toContain(key);
    expect(left.length).toBeGreaterThan(12);
    // More than one portion may not go above it either.
    for (const food of left) expect(food.maxPortions! * food.micronutrients.potassium!).toBeLessThanOrEqual(200.001);
    const dish = sideFoodRecipe(left[0], 1);
    for (const dailyCalories of [150, 250, 400]) {
      const { sides } = chooseSideFoods({
        dishes: [dish], dailyCalories, foods: left,
        targets: { proteinG: { min: 0, max: 99 }, fatG: { min: 0, max: 99 }, carbohydrateG: { min: 0, max: 99 }, saturatedFatMaxG: 99, sodiumMaxMg: 9999 } as never,
      });
      expect(sides.length).toBeGreaterThan(0);
      for (const { food, portions } of sides) expect(food.micronutrients.potassium! * portions).toBeLessThanOrEqual(200.001);
    }
  });

  it('has a name for every food in the web app', () => {
    const web = readFileSync(join(__dirname, '../../../Frontend/src/conditions.tsx'), 'utf8')
      .split('LIMITED_FOOD_NAMES = [')[1].split(']')[0];
    const names = new Set([...LIMITED_FOOD_RULES, ...REFLUX_RULES].flatMap((rule) => rule.food ?? []));
    expect([...web.matchAll(/'([^']+)'/g)].map((match) => match[1]).sort()).toEqual([...names].sort());
  });
});
