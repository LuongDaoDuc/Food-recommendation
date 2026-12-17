import { describe, expect, it } from 'vitest';
import { formatAmounts, portionLines, scaledAmount, scaleLine } from './amounts';

// 1.5 servings of a recipe that makes 8.
const FACTOR = 1.5 / 8;

describe('scaleLine (ch.75)', () => {
  it.each([
    ['4 cups water', '3/4 cups water'],
    ['1 1/2 cups flour, sifted', '0.28 cups flour, sifted'],
    ['1/8 teaspoon salt, to taste', '0.023 teaspoon salt, to taste'],
    ['8 eggs', '1 1/2 eggs'],
    ['400 g tomatoes', '75 g tomatoes'],
    ['100 g feta', '18.8 g feta'],
    ['2 cups half-and-half', '3/8 cups half-and-half'],
    ['2 dozen mussels', '3/8 dozen mussels'],
    ['4 -8 slices bacon', '3/4 to 1 1/2 slices bacon'],
    ['1 -2 teaspoon oil', '0.19 to 0.38 teaspoon oil'],
  ])('recalculates "%s"', (line, expected) => {
    expect(scaleLine(line, FACTOR)).toBe(expected);
  });

  it.each([
    // A size, not an amount, or a second number.
    '1 (14 ounce) can tomatoes', '1 9" unbaked pie shell', '9 inch pie crust', '6 ounce can tomato paste',
    '4 ounce salmon fillets', '4 -5 ounce chicken breasts', '1 -14 ounce can beans',
    '1 lb potato, cut into 1/4-inch slices', '1 large shallot, minced (about 1/4 cup)', '1 (6 1/2 ounce) jar olives',
    // A choice or a second amount.
    '1 tablespoon margarine or 1 tablespoon vegetable oil', '1 cup sugar, plus two tablespoons',
    '1 cup milk and a splash of cream', '1 cup milk, ½ warm', '2 cups stock, divided in half', '1 slice ham per sandwich',
    // The number is part of a name or a ratio.
    '80/20 ground beef', '00 flour', '5 spice powder', '1% milk', '7-up', '0 cups water', '1/0 cup water', '3/2 cups rice',
    // Equipment, and nothing to recalculate.
    '8 wooden skewers', 'salt', 'one onion', 'about 8 cups water', '',
  ])('keeps "%s"', (line) => {
    expect(scaleLine(line, FACTOR)).toBeNull();
  });
});

describe('formatAmounts', () => {
  it('uses the nearest kitchen fraction only when it is within 1 %', () => {
    expect(formatAmounts([1 / 3])).toBe('1/3');
    expect(formatAmounts([187.5])).toBe('187 1/2');
    expect(formatAmounts([2.999])).toBe('3');
    expect(formatAmounts([0.2])).toBe('0.2');
    expect(formatAmounts([0.03125])).toBe('0.031');
  });

  it('does not mix fractions and decimals in a range, and uses decimals for metric units', () => {
    expect(formatAmounts([0.1875, 0.375])).toBe('0.19 to 0.38');
    expect(formatAmounts([0.5, 0.75])).toBe('1/2 to 3/4');
    expect(formatAmounts([12.5], true)).toBe('12.5');
  });
});

describe('portionLines', () => {
  it('keeps every line once: for the portion, without an amount, or still for the whole recipe', () => {
    const lines = ['8 cups stock', '1 (14 ounce) can beans', 'salt', 'pinch of saffron', '1 cup cream or 1 cup milk'];
    expect(portionLines(lines, 2, 8)).toEqual({
      portion: ['2 cups stock', 'salt'],
      wholeRecipe: ['1 (14 ounce) can beans', 'pinch of saffron', '1 cup cream or 1 cup milk'],
      scaled: 1,
      portionFrom: ['8 cups stock', 'salt'],
    });
  });

  it('gives only the recalculated amount for a translated line (ch.117)', () => {
    expect(scaledAmount('1 1/2 cups flour', 2)).toBe('3');
    expect(scaledAmount('1 -2 teaspoon oil', 0.5)).toBe('1/2 to 1');
    expect(scaledAmount('1 (14 ounce) can beans', 2)).toBeNull();
  });
});
