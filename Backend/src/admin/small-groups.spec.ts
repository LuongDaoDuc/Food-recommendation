import { hideSmallGroups, MIN_GROUP, shownCount } from './small-groups';

describe('chapter 130: counts of people', () => {
  it('shows a count only from MIN_GROUP people on', () => {
    expect([0, 1, MIN_GROUP - 1, MIN_GROUP].map(shownCount)).toEqual([null, null, null, MIN_GROUP]);
  });

  it('shows every group when none is small', () => {
    expect(hideSmallGroups({ a: 5, b: 20 })).toEqual({ a: 5, b: 20 });
  });

  it('hides the next smallest group too, so the total does not give the small one back', () => {
    expect(hideSmallGroups({ a: 1, b: 9, c: 30 })).toEqual({ a: null, b: null, c: 30 });
    // An empty group is small too: the rest adds up to everyone.
    expect(hideSmallGroups({ a: 0, b: 12 })).toEqual({ a: null, b: null });
  });

  it('for every split of up to 14 people into 4 groups, the hidden part is 0 groups or at least MIN_GROUP people', () => {
    for (let a = 0; a <= 14; a += 1) for (let b = 0; a + b <= 14; b += 1) for (let c = 0; a + b + c <= 14; c += 1) {
      for (let d = 0; a + b + c + d <= 14; d += 1) {
        const groups = { a, b, c, d };
        const shown = hideSmallGroups(groups);
        const hidden = (Object.keys(groups) as Array<keyof typeof groups>).filter((key) => shown[key] === null);
        const people = hidden.reduce((sum, key) => sum + groups[key], 0);
        // Fewer than MIN_GROUP people in all: everything is hidden, and so is the total.
        expect(hidden.length === 0 || people >= MIN_GROUP || hidden.length === 4).toBe(true);
        for (const key of ['a', 'b', 'c', 'd'] as const) if (groups[key] < MIN_GROUP) expect(shown[key]).toBeNull();
      }
    }
  });
});
