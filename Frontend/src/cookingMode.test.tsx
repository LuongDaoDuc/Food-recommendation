import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RecipeDetail } from './api/endpoints';
import { CookingMode, CookingModeButton } from './cookingMode';

const recipe = {
  id: 1, name: 'lentil soup', servings: 4, catalogue: 'foodcom', ingredients: ['lentils', 'water'],
  ingredientLines: ['2 cups lentils', '8 cups water'], steps: ['Rinse the lentils.', 'Boil for 30 minutes.'],
} as unknown as RecipeDetail;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('chapter 149 (U21): cooking mode', () => {
  it('starts with the ingredients at the plan servings, then one step per screen by button and arrow key', () => {
    const onClose = vi.fn();
    render(<CookingMode recipe={recipe} name="lentil soup" servings={2} onClose={onClose} />);
    const dialog = screen.getByRole('dialog');
    expect(document.activeElement).toBe(dialog);
    expect(screen.getByText('4 cups water')).toBeTruthy();
    expect(dialog.textContent).toContain('For your 2 servings');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Rinse the lentils.')).toBeTruthy();
    expect(dialog.textContent).toContain('Step 1 of 2');
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(screen.getByText('Boil for 30 minutes.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(screen.getByText('Rinse the lentils.')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('ch152: makes the page behind inert, keeps Tab inside, and Done on the last step closes it', () => {
    const root = document.createElement('div');
    root.id = 'root';
    const opener = document.createElement('button');
    root.appendChild(opener);
    document.body.appendChild(root);
    opener.focus();
    const onClose = vi.fn();
    const { unmount } = render(<CookingMode recipe={recipe} name="lentil soup" servings={2} onClose={onClose} />);
    const dialog = screen.getByRole('dialog');
    expect(root.hasAttribute('inert')).toBe(true);
    expect(root.contains(dialog)).toBe(false);
    const next = screen.getByRole('button', { name: 'Next' });
    next.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(next);
    fireEvent.click(next);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
    unmount();
    expect(root.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(opener);
    root.remove();
  });

  it('keeps the screen on where the browser can, and says so', async () => {
    const release = vi.fn().mockResolvedValue(undefined);
    const request = vi.fn().mockResolvedValue({ release });
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
    render(<CookingModeButton recipe={recipe} name="lentil soup" servings={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cooking mode' }));
    expect(request).toHaveBeenCalledWith('screen');
    expect(await screen.findByText(/The screen stays on\./)).toBeTruthy();
    expect(screen.getByRole('dialog').textContent).toContain('Not opened from a meal plan.');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(release).toHaveBeenCalled();
    delete (navigator as { wakeLock?: unknown }).wakeLock;
  });
});
