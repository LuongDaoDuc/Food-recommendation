import { InsufficientCandidatesError, KnownDayCheck, PlannedDay } from './meal-planner';
import { replanMissedDays } from './plan-builder';

/** Ch.166: a day is its dish ids; a day "meets" its targets when every id is even. */
const day = (dayIndex: number, ...ids: number[]) => ({
  dayIndex, items: ids.map((id) => ({ recipe: { id, name: `dish ${id}` } })),
}) as unknown as PlannedDay;
const idsOf = (days: PlannedDay[]) => days.map((d) => d.items.map((item) => item.recipe.id));
const check = (): KnownDayCheck => ({ meets: (d) => d.items.every((item) => item.recipe.id % 2 === 0), accept: () => undefined });

describe('chapter 166: days of a long plan that miss a target are planned again', () => {
  it('plans only those days again, without any dish used so far, and keeps the good days', async () => {
    const planDays = jest.fn(async () => [day(0, 10, 12)]);
    const days = await replanMissedDays([day(0, 2, 4), day(1, 1, 6)], planDays, check);
    expect(idsOf(days)).toEqual([[2, 4], [10, 12]]);
    expect(days.map((d) => d.dayIndex)).toEqual([0, 1]);
    expect(planDays).toHaveBeenCalledTimes(1);
    expect(planDays).toHaveBeenCalledWith([1], undefined, [2, 4, 1, 6]);
  });

  it('asks for nothing when every day meets its targets', async () => {
    const planDays = jest.fn();
    await replanMissedDays([day(0, 2), day(1, 4)], planDays, check);
    expect(planDays).not.toHaveBeenCalled();
  });

  it('takes a new day only when it meets every target, and stops when a round helps no day', async () => {
    const planDays = jest.fn(async () => [day(0, 11)]);
    expect(idsOf(await replanMissedDays([day(0, 1)], planDays, check))).toEqual([[1]]);
    expect(planDays).toHaveBeenCalledTimes(1);
  });

  it('goes on with the days still missed, never repeating a tried dish', async () => {
    const planDays = jest.fn()
      .mockResolvedValueOnce([day(0, 10), day(1, 13)])
      .mockResolvedValueOnce([day(0, 14)]);
    expect(idsOf(await replanMissedDays([day(0, 1), day(1, 3)], planDays, check))).toEqual([[10], [14]]);
    expect(planDays.mock.calls[1]).toEqual([[1], undefined, [1, 3, 10, 13]]);
  });

  it('leaves a dish that is already elsewhere in the plan under another id', async () => {
    const same = day(0, 10);
    (same.items[0].recipe as { name: string }).name = 'dish 2';
    expect(idsOf(await replanMissedDays([day(0, 2), day(1, 1)], async () => [same], check))).toEqual([[2], [1]]);
  });

  it('keeps the plan when no more dishes are left; another error is not hidden', async () => {
    const none = async () => { throw new InsufficientCandidatesError('lunch', 1); };
    expect(idsOf(await replanMissedDays([day(0, 1)], none, check))).toEqual([[1]]);
    await expect(replanMissedDays([day(0, 1)], async () => { throw new Error('down'); }, check)).rejects.toThrow('down');
  });
});
