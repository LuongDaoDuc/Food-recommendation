import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RecipeDetail } from '../api/endpoints';

vi.mock('../auth/AuthProvider', () => ({ useAuth: () => ({ role: 'anonymous' }) }));
import type { RecipeIllustration } from '../api/endpoints';
import { ExtendedCatalogueNote, IllustrationFigure, photoSite, IngredientList, NutritionTable, RecipeCard } from './RecipesPage';

afterEach(cleanup);

const base: RecipeDetail = {
  id: 1, name: 'test soup', minutes: 30, category: 'soup', calories: 512.3,
  nutritionPdv: { protein_pdv: 91, total_fat_pdv: 53, carbohydrates_pdv: 16, saturated_fat_pdv: 75, sodium_pdv: 38, sugar_pdv: 39 },
  dietary: {}, ingredients: [], tags: [], ratingsCount: 3,
  description: '', steps: [], yieldText: null, nutrition: null,
  ingredientLines: null, ingredientLinesMayOmitChoices: false, otherIngredientNames: [],
  estimatedMicronutrients: null,
};

const cell = (rowName: string) =>
  within(screen.getByRole('row', { name: new RegExp(`^${rowName}`) })).getAllByRole('cell')[0].textContent;

describe('NutritionTable', () => {
  it('shows published grams with fibre, sugar and cholesterol', () => {
    render(<NutritionTable recipe={{
      ...base,
      nutrition: {
        source: 'foodcom_grams', proteinG: 46, fatG: 34.2, carbohydrateG: 47.7, saturatedFatG: 15.1,
        sodiumMg: 903, fiberG: 3.3, sugarG: 9, cholesterolMg: 120,
      },
    }} />);
    expect(cell('Protein')).toBe('46 g');
    expect(cell('of which fibre')).toBe('3.3 g');
    expect(cell('of which sugar')).toBe('9 g');
    expect(cell('Cholesterol')).toBe('120 mg');
    expect(document.querySelector('[data-nutrition-source="foodcom_grams"]')).not.toBeNull();
  });

  it('marks %DV estimates and leaves unknown nutrients empty', () => {
    render(<NutritionTable recipe={{
      ...base,
      nutrition: {
        source: 'pdv_estimate', proteinG: 45.5, fatG: 34.5, carbohydrateG: 48, saturatedFatG: 15,
        sodiumMg: 912, fiberG: null, sugarG: null, cholesterolMg: null,
      },
    }} />);
    expect(cell('Protein')).toBe('45.5 g');
    expect(cell('of which fibre')).toBe('—');
    expect(document.querySelector('[data-nutrition-source="pdv_estimate"]')).not.toBeNull();
  });
});

describe('NutritionTable % Daily Value (#4)', () => {
  const grams = {
    source: 'foodcom_grams' as const, proteinG: 46, fatG: 34.2, carbohydrateG: 47.7, saturatedFatG: 15.1,
    sodiumMg: 0.1, fiberG: 3.3, sugarG: 21.5, cholesterolMg: 120,
  };
  const pdvCell = (rowName: string) =>
    within(screen.getByRole('row', { name: new RegExp(`^${rowName}`) })).getAllByRole('cell')[1].textContent;

  it('rounds unrounded Kaggle values to whole percentages and shows "<1%" below one', () => {
    render(<NutritionTable recipe={{
      ...base, catalogue: 'foodcom_kaggle', nutrition: grams,
      nutritionPdv: {
        protein_pdv: 92, total_fat_pdv: 52.61538461538462, carbohydrates_pdv: 15.9, saturated_fat_pdv: 0,
        sodium_pdv: 0.0041666666666666675, sugar_pdv: 85.04746835443038,
      },
    }} />);
    expect(pdvCell('of which sugar')).toBe('85%');
    expect(pdvCell('Fat')).toBe('53%');
    expect(pdvCell('Protein')).toBe('92%');
    expect(pdvCell('of which saturated fat')).toBe('0%');
    expect(pdvCell('Sodium')).toBe('<1%');
    expect(pdvCell('of which fibre')).toBe('—');
  });

  it('says Kaggle % Daily Values are calculated, not published by Food.com', () => {
    render(<NutritionTable recipe={{ ...base, catalogue: 'foodcom_kaggle', nutrition: grams }} />);
    const note = document.querySelector('[data-pdv-source="calculated"]');
    expect(note?.textContent).toMatch(/calculated from these grams/);
    expect(note?.textContent).toMatch(/its 100% here is 25\.28 g/);
    expect(note?.textContent).not.toMatch(/also from Food\.com/);
  });

  it('keeps crediting Food.com for recipes of the original dataset', () => {
    render(<NutritionTable recipe={{ ...base, catalogue: 'foodcom_raw', nutrition: grams }} />);
    expect(document.querySelector('[data-pdv-source="foodcom"]')?.textContent).toMatch(/also from Food\.com/);
    expect(pdvCell('Protein')).toBe('91%');
  });
});

describe('ExtendedCatalogueNote', () => {
  it('warns that the ingredient list may be incomplete and no diet is assigned', () => {
    render(<ExtendedCatalogueNote />);
    const note = document.querySelector('[data-catalogue="foodcom_kaggle"]');
    expect(note?.textContent).toMatch(/may be incomplete/);
    expect(note?.textContent).toMatch(/does not assign it to any diet/);
    expect(document.querySelector('[data-missing-lines]')).toBeNull();
  });

  it('says how many ingredient lines were lost and that exclusions skip the recipe', () => {
    render(<ExtendedCatalogueNote missingLines={3} />);
    const warning = document.querySelector('p.warn[data-missing-lines="3"]');
    expect(warning?.textContent).toMatch(/has 3 ingredients not named in this dataset/);
    expect(warning?.textContent).toMatch(/never recommended when you exclude ingredients/);
  });
});

describe('RecipeCard', () => {
  it('shows servings and hides the photo after a load error', () => {
    render(<MemoryRouter><RecipeCard recipe={{ ...base, servings: 4, imageUrl: 'https://img.sndimg.com/a.jpg' }} /></MemoryRouter>);
    expect(screen.getByText(/4 servings/)).toBeTruthy();
    const img = document.querySelector('img.recipe-thumb') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://img.sndimg.com/a.jpg');
    fireEvent.error(img);
    expect(document.querySelector('img.recipe-thumb')).toBeNull();
  });
});

describe('IngredientList (ch.72)', () => {
  const items = () => screen.getAllByRole('listitem').map((li) => li.textContent);

  it('shows the lines with amounts and says they are for the whole recipe', () => {
    render(<IngredientList recipe={{
      ...base, servings: 8, ingredients: ['water', 'grits'], ingredientLines: ['4 cups water', '1 cup grits', 'salt'],
    }} />);
    expect(screen.getByRole('heading', { name: 'Ingredients (3)' })).toBeTruthy();
    expect(items()).toEqual(['4 cups water', '1 cup grits', 'salt']);
    expect(screen.getByText('Amounts are for the whole recipe (8 servings), not for one serving.')).toBeTruthy();
    expect(screen.getByText(/data files © original authors/)).toBeTruthy();
    expect(document.querySelector('[data-ingredient-choices]')).toBeNull();
  });

  it('does not invent a number of servings', () => {
    render(<IngredientList recipe={{ ...base, servings: null, ingredientLines: ['1 egg'] }} />);
    expect(screen.getByText('Amounts are for the whole recipe, not for one serving.')).toBeTruthy();
  });

  it('warns about choices and keeps names that no line has', () => {
    render(<IngredientList recipe={{
      ...base, ingredientLines: ['1 tablespoon margarine or 1 tablespoon vegetable oil'],
      ingredientLinesMayOmitChoices: true, otherIngredientNames: ['butter'],
    }} />);
    const warning = document.querySelector('p.warn[data-ingredient-choices]');
    expect(warning?.textContent).toMatch(/can leave out other options\. The recipe’s other ingredient list also names: butter\. Check/);
  });

  it('shows only the names, without notes, when there are no lines', () => {
    render(<IngredientList recipe={{ ...base, ingredients: ['rice', 'rice'] }} />);
    expect(items()).toEqual(['rice', 'rice']);
    expect(screen.queryByText(/Amounts are for/)).toBeNull();
    expect(screen.queryByText(/Kaggle dataset/)).toBeNull();
  });

  it('does not call a list with lines complete when ingredients are missing', () => {
    render(<ExtendedCatalogueNote missingLines={1} hasLines />);
    const warning = document.querySelector('p.warn[data-missing-lines="1"]');
    expect(warning?.textContent).toMatch(/1 ingredient not named in this dataset, and the list below, from another dataset, did not pass every check/);
    expect(warning?.textContent).toMatch(/never recommended when you exclude ingredients/);
  });
});

describe('Illustrations (ch.74)', () => {
  const sameName: RecipeIllustration = {
    url: 'https://img.sndimg.com/b.jpg', kind: 'same_name', title: 'Test Soup', author: null, license: null,
    licenseUrl: null, pageUrl: '/recipes/9',
  };
  const dishType: RecipeIllustration = {
    url: '/dish-photos/soup.jpg', kind: 'dish_type', title: 'Soup bowl', author: 'A. Author', license: 'CC BY-SA 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0', pageUrl: 'https://commons.wikimedia.org/wiki/File:Soup.jpg',
  };
  const card = (recipe: object) =>
    render(<MemoryRouter><RecipeCard recipe={{ ...base, ...recipe }} /></MemoryRouter>);

  it('marks a stand-in photo on the card, and drops it after a load error', () => {
    card({ illustration: dishType });
    const img = document.querySelector('img.recipe-thumb') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('/dish-photos/soup.jpg');
    expect(screen.getByText('Illustration')).toBeTruthy();
    fireEvent.error(img);
    expect(screen.queryByText('Illustration')).toBeNull();
    expect(screen.getByText('No photo')).toBeTruthy();
  });

  it('prefers the own photo and does not call it an illustration', () => {
    card({ imageUrl: 'https://img.sndimg.com/a.jpg', illustration: sameName });
    expect(document.querySelector('img.recipe-thumb')?.getAttribute('src')).toBe('https://img.sndimg.com/a.jpg');
    expect(screen.queryByText('Illustration')).toBeNull();
  });

  it('names the recipe a same-name photo comes from', () => {
    render(<MemoryRouter><IllustrationFigure photo={sameName} /></MemoryRouter>);
    expect(screen.getByText(/not a photo of this recipe/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Test Soup' }).getAttribute('href')).toBe('/recipes/9');
  });

  it('says a similar-name photo is of another recipe and links it (ch.92)', () => {
    const similar = { ...sameName, kind: 'similar_name' as const, title: 'Veggie Soup', pageUrl: '/recipes/6' };
    render(<MemoryRouter><IllustrationFigure photo={similar} /></MemoryRouter>);
    const caption = document.querySelector('figcaption')!;
    expect(caption.textContent).toMatch(/Illustration, not a photo of this recipe. Ingredients may differ\./);
    expect(caption.textContent).toMatch(/Food\.com photo of another recipe with a similar name: Veggie Soup\./);
    expect(document.querySelector('figure')!.getAttribute('data-illustration')).toBe('similar_name');
    expect(screen.getByRole('link', { name: 'Veggie Soup' }).getAttribute('href')).toBe('/recipes/6');
  });

  it('credits a Commons photo with author, licence, source and changes', () => {
    render(<MemoryRouter><IllustrationFigure photo={dishType} /></MemoryRouter>);
    const caption = document.querySelector('figcaption')!;
    expect(caption.textContent).toMatch(/Illustration of this kind of dish, not a photo of this recipe/);
    expect(caption.textContent).toMatch(/Soup bowl by A\. Author, CC BY-SA 4\.0, via Wikimedia Commons, cropped and resized\./);
    expect(screen.getByRole('link', { name: 'Soup bowl' }).getAttribute('href')).toBe(dishType.pageUrl);
    expect(screen.getByRole('link', { name: 'CC BY-SA 4.0' }).getAttribute('href')).toBe(dishType.licenseUrl);
  });

  it('names the site of an Openverse photo from its page (ch.90)', () => {
    const flickr = { ...dishType, pageUrl: 'https://www.flickr.com/photos/1@N00/2' };
    render(<MemoryRouter><IllustrationFigure photo={flickr} /></MemoryRouter>);
    expect(document.querySelector('figcaption')!.textContent).toMatch(/CC BY-SA 4\.0, via Flickr, cropped and resized\./);
  });

  it('leaves out the site when the page is unknown', () => {
    expect(photoSite(null)).toBeNull();
    expect(photoSite('not a url')).toBeNull();
    expect(photoSite('https://www.example.org/a')).toBe('example.org');
  });
});
