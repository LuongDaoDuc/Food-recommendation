import { buildContent, parseContent, recipeSource, textsToSend } from './recipe-segments';

const recipe = {
  name: 'easy garlic bread',
  description: '',
  ingredients: ['garlic', 'butter'],
  ingredientLines: ['2 cloves garlic', '1/2 cup butter'],
  steps: ['Bake at 350° for 10 minutes.'],
};

/** A pretend translator: keeps the tags, prefixes the words. */
const fake = (xml: string) => `VI ${xml}`;

describe('recipe segments (ch.117)', () => {
  it('sends every non-empty text once, in order, and counts its characters', () => {
    const source = recipeSource(recipe);
    const sent = textsToSend(source);
    expect(sent).toHaveLength(6); // empty description not sent
    expect(sent[3]).toBe('<x i="0">2</x> cloves garlic');
    expect(source.chars).toBe([recipe.name, ...recipe.ingredients, ...recipe.ingredientLines, ...recipe.steps]
      .reduce((n, t) => n + t.length, 0));
  });

  it('builds segments with their English source and line templates', () => {
    const source = recipeSource(recipe);
    const content = buildContent(recipe, source, textsToSend(source).map(fake));
    expect(content.name).toEqual({ en: 'easy garlic bread', vi: 'VI easy garlic bread' });
    expect(content.description).toBeNull();
    expect(content.ingredients.map((s) => s.en)).toEqual(['garlic', 'butter']);
    expect(content.ingredientLines?.[1]).toEqual({ en: '1/2 cup butter', vi: 'VI 1/2 cup butter', template: 'VI {0} cup butter', numbers: ['1/2'] });
    expect(content.steps[0].vi).toBe('VI Bake at 350° for 10 minutes.');
  });

  it('keeps a segment English (vi null) when its numbers did not come back', () => {
    const source = recipeSource(recipe);
    const xml = textsToSend(source).map(fake);
    xml[4] = 'VI 3/4 cốc bơ'; // number tag lost and another number written
    const content = buildContent(recipe, source, xml);
    expect(content.ingredientLines?.[1]).toMatchObject({ vi: null, template: null });
    expect(content.ingredientLines?.[0].vi).toBe('VI 2 cloves garlic');
  });

  it('refuses an answer with another number of texts', () => {
    const source = recipeSource(recipe);
    expect(() => buildContent(recipe, source, textsToSend(source).slice(1))).toThrow();
  });

  it('reads stored content back and rejects malformed rows', () => {
    const source = recipeSource(recipe);
    const content = buildContent(recipe, source, textsToSend(source).map(fake));
    expect(parseContent(JSON.parse(JSON.stringify(content)))).toEqual(content);
    expect(parseContent({ ...content, steps: [{ en: 1 }] })).toBeNull();
    expect(parseContent(null)).toBeNull();
  });
});
