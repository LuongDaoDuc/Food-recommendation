/**
 * Chip groups (dietary flags, cuisines) must not sit inside a <label>: the
 * label would name and activate only the first chip. Found by the journey test
 * (the first chip's accessible name was the whole group's text).
 */
import { expect, test } from '@playwright/test';
import { Facts } from './support';

const facts = new Facts('ui_a11y_chips');
test.afterAll(() => facts.save());

test('chip có tên đúng; bấm vào nhãn nhóm không bật chip nào', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /Try without an account/ }).click();
  await expect(page).toHaveURL(/\/meal-plans$/);
  const chips = page.locator('.chips button');
  const texts = (await chips.allTextContents()).map((t) => t.trim());
  const names = await chips.evaluateAll((els) => els.map((el) => {
    // Accessible name as the browser computes it for <button> inside <label>.
    const label = el.closest('label');
    return label && label.control === el ? (label.textContent ?? '').trim() : (el.textContent ?? '').trim();
  }));
  const mismatched = texts.filter((t, i) => names[i] !== t);
  await page.getByText('Diet', { exact: true }).click();
  await page.getByText('Favourite cuisines', { exact: true }).click();
  const pressed = await page.locator('.chips button[aria-pressed="true"]').allTextContents();
  facts.set('chips', texts.length);
  facts.set('chipsWithWrongName', mismatched);
  facts.set('pressedAfterClickingGroupLabels', pressed);
  // Clean up the guest session this test created (ch.79: the page asks first,
  // and Playwright dismisses dialogs that nobody handles).
  page.once('dialog', (d) => void d.dismiss());
  await page.getByRole('button', { name: 'End trial' }).click();
  await expect(page.getByRole('button', { name: 'End trial' })).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem('frs_guest_token'))).not.toBeNull();
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'End trial' }).click();
  await expect(page.locator('header .who').getByRole('link', { name: 'Register' })).toBeVisible();
  expect(mismatched).toEqual([]);
  expect(pressed).toEqual([]);
});
