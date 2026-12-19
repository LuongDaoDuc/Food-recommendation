/**
 * Chapter 130: counts of people are shown only from this many on, so that a
 * number never points at one person. Our own choice: the sources read for this
 * chapter ask for protection of health data but give no number.
 */
export const MIN_GROUP = 5;

/** A count of its own (groups may overlap). Null = hidden. */
export function shownCount(count: number): number | null {
  return count >= MIN_GROUP ? count : null;
}

/**
 * Counts of groups that add up to a total the reader can know. Hiding one small
 * group is not enough: the total minus the others gives it back. So the next
 * smallest groups are hidden too, until at least MIN_GROUP people are in the
 * hidden part. A group of 0 is hidden like any other small one.
 */
export function hideSmallGroups<K extends string>(groups: Record<K, number>): Record<K, number | null> {
  const keys = Object.keys(groups) as K[];
  const hidden = new Set(keys.filter((key) => groups[key] < MIN_GROUP));
  const hiddenPeople = () => [...hidden].reduce((sum, key) => sum + groups[key], 0);
  const rest = keys.filter((key) => !hidden.has(key)).sort((a, b) => groups[a] - groups[b]);
  while (hidden.size > 0 && hiddenPeople() < MIN_GROUP && rest.length > 0) hidden.add(rest.shift()!);
  return Object.fromEntries(keys.map((key) => [key, hidden.has(key) ? null : groups[key]])) as Record<K, number | null>;
}
