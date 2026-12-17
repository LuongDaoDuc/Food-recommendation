import { describe, expect, it } from 'vitest';
import { RecipeTranslation } from './api/endpoints';
import { recipeText } from './recipeText';

const ready: RecipeTranslation = {
  id: 1, language: 'vi', status: 'ready', reason: null,
  content: {
    name: { en: 'garlic bread', vi: 'bánh mì bơ tỏi' },
    description: null,
    ingredients: [{ en: 'garlic', vi: 'tỏi' }],
    ingredientLines: [
      { en: '4 cloves garlic', vi: '4 tép tỏi', template: '{0} tép tỏi', numbers: ['4'] },
      { en: '1 (14 ounce) can beans', vi: '1 lon (14 ounce) đậu', template: '{0} lon ({1} ounce) đậu', numbers: ['1', '14'] },
      { en: '2 cups milk', vi: null, template: null, numbers: ['2'] },
    ],
    steps: [{ en: 'Bake.', vi: 'Nướng.' }],
  },
};

describe('recipe text in Vietnamese (ch.117)', () => {
  const text = recipeText(ready);

  it('uses a translation only next to the English text it was made for', () => {
    expect(text.text('garlic bread')).toBe('bánh mì bơ tỏi');
    expect(text.text('garlic bread with cheese')).toBeNull();
    expect(text.text('Bake.')).toBe('Nướng.');
  });

  it('puts the recalculated amount into the translated line', () => {
    expect(text.line('4 cloves garlic')).toBe('4 tép tỏi');
    expect(text.line('4 cloves garlic', 0.5)).toBe('2 tép tỏi');
  });

  it('keeps the whole-recipe amount when the line is not recalculated', () => {
    expect(text.line('1 (14 ounce) can beans', 0.5)).toBe('1 lon (14 ounce) đậu');
  });

  it('shows English for a line that could not be translated safely', () => {
    expect(text.line('2 cups milk')).toBeNull();
    expect(text.line('2 cups milk', 0.5)).toBeNull();
  });

  it('has nothing while pending or unavailable', () => {
    expect(recipeText({ ...ready, status: 'pending', content: null }).text('garlic bread')).toBeNull();
    const off = recipeText({ ...ready, status: 'unavailable', reason: 'daily_limit', content: null });
    expect(off).toMatchObject({ status: 'unavailable', reason: 'daily_limit' });
    expect(recipeText(undefined).status).toBe('pending');
  });
});
