import { describe, expect, it } from 'vitest';
import { reviveRecipeNames, tidyRecipeName } from './recipeName';

describe('recipe names (ch.148)', () => {
  it('puts back apostrophes and capitalises roman numerals', () => {
    expect(tidyRecipeName('japanese mum s chicken')).toBe("japanese mum's chicken");
    expect(tidyRecipeName('tortilla soup ii')).toBe('tortilla soup II');
    expect(tidyRecipeName('don t skip the salad')).toBe("don't skip the salad");
    expect(tidyRecipeName("mum's chicken")).toBe("mum's chicken");
    expect(tidyRecipeName('peas and carrots')).toBe('peas and carrots');
    expect(tidyRecipeName('vitamin c s')).toBe('vitamin c s');
  });

  it('changes only recipe names in an API answer', () => {
    const parsed = JSON.parse(JSON.stringify({
      items: [{ id: 1, name: 'mum s stew', minutes: 30 }],
      plan: { name: 'mum s plan', items: [{ recipeId: 2, recipeName: 'soup ii' }] },
    }), reviveRecipeNames) as { items: { name: string }[]; plan: { name: string; items: { recipeName: string }[] } };
    expect(parsed.items[0].name).toBe("mum's stew");
    expect(parsed.plan.name).toBe('mum s plan');
    expect(parsed.plan.items[0].recipeName).toBe('soup II');
  });
});
