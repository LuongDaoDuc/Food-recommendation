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
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(dialog, { key: 'ArrowLeft' });
    expect(screen.getByText('Rinse the lentils.')).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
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
