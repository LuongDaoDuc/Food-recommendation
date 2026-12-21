import { KeyboardEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { RecipeDetail } from './api/endpoints';
import { t } from './i18n';
import { portionIngredientText } from './planExport';
import type { RecipeText } from './recipeText';
import { servingsText } from './ui';

interface WakeLockSentinelLike { release(): Promise<void> }
type WakeLockNavigator = Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };

/**
 * Ch.149 (U21): keep the screen on while cooking, where the browser can (Screen Wake Lock API). The browser drops the
 * lock when the tab is hidden, so it is asked for again when the tab comes back. true / false / null (not supported).
 */
export function useWakeLock(): boolean | null {
  const [awake, setAwake] = useState<boolean | null>(() => ((navigator as WakeLockNavigator).wakeLock ? false : null));
  useEffect(() => {
    const wakeLock = (navigator as WakeLockNavigator).wakeLock;
    if (!wakeLock) return;
    let lock: WakeLockSentinelLike | null = null;
    let closed = false;
    const ask = () => {
      wakeLock.request('screen').then((l) => {
        if (closed) void l.release();
        else { lock = l; setAwake(true); }
      }).catch(() => setAwake(false));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') ask(); };
    ask();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      closed = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, []);
  return awake;
}

/**
 * Ch.149 (U21, user's choice 2026-12-21): one step per screen in large text, Previous/Next and the arrow keys, the
 * ingredients first at the servings of the meal plan it was opened from (else the whole recipe), the screen kept on.
 * No timers.
 */
export function CookingMode({ recipe, name, text, servings, onClose }: {
  recipe: RecipeDetail; name: string; text?: RecipeText; servings: number | null; onClose: () => void;
}) {
  const steps = recipe.steps.map((step) => text?.text(step) ?? step);
  const pages = 1 + steps.length;
  const [page, setPage] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const awake = useWakeLock();
  const ingredients = portionIngredientText(recipe, servings ?? recipe.servings ?? 1, text);
  const go = (next: number) => setPage(Math.min(pages - 1, Math.max(0, next)));

  // Ch.152: the page behind is inert (no focus, no screen-reader browsing) while cooking mode is open, and focus goes
  // back to the button that opened it. The dialog is drawn outside #root so that #root can be made inert.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    box.current?.focus();
    document.body.classList.add('cooking-open');
    root?.setAttribute('inert', '');
    return () => {
      document.body.classList.remove('cooking-open');
      root?.removeAttribute('inert');
      before?.focus?.();
    };
  }, []);

  // Ch.152: Tab and Shift+Tab stay inside the dialog, also where inert is not supported.
  const trapTab = (e: KeyboardEvent<HTMLDivElement>) => {
    const focusable = [...(box.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input, [tabindex="0"]') ?? [])];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === box.current)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  };
  const lastPage = page === pages - 1;

  return createPortal(
    <div className="cooking" role="dialog" aria-modal="true" aria-labelledby="cooking-title" tabIndex={-1} ref={box}
      data-cooking-page={page}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); go(page + 1); }
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(page - 1); }
        else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
        else if (e.key === 'Tab') trapTab(e);
      }}>
      <header className="cooking-head">
        <p id="cooking-title" className="cooking-name">{name}</p>
        <p className="cooking-count" aria-live="polite">
          {page === 0 ? t('Ingredients') : t('Step {n} of {all}', { n: page, all: steps.length })}
        </p>
        <button type="button" onClick={onClose}>{t('Close')}</button>
      </header>
      <div className="cooking-body">
        {page === 0 ? (
          <>
            <p className="cooking-note">{ingredients.note}{servings !== null ? '' : ` ${t('Not opened from a meal plan.')}`}</p>
            <ul className="cooking-ingredients">{ingredients.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>
            {ingredients.wholeRecipe && (
              <>
                <p className="cooking-note">{ingredients.wholeRecipeNote}</p>
                <ul className="cooking-ingredients">{ingredients.wholeRecipe.map((line, i) => <li key={i}>{line}</li>)}</ul>
              </>
            )}
            {steps.length === 0 && <p className="cooking-note">{t('This recipe has no step-by-step instructions.')}</p>}
          </>
        ) : (
          <p className="cooking-step">{steps[page - 1]}</p>
        )}
      </div>
      <footer className="cooking-foot">
        <button type="button" disabled={page === 0} onClick={() => go(page - 1)}>{t('Previous')}</button>
        <span className="cooking-awake small">
          {awake === true ? t('The screen stays on.') : awake === false ? t('The screen may turn off.') : t('This browser cannot keep the screen on.')}
          {' '}{t('Arrow keys move between steps.')}
        </span>
        {/* Ch.152: the last step ends cooking mode instead of a Next that does nothing. */}
        {lastPage
          ? <button type="button" className="primary" onClick={onClose} data-cooking-done>{t('Done')}</button>
          : <button type="button" className="primary" onClick={() => go(page + 1)}>{t('Next')}</button>}
      </footer>
    </div>,
    document.body,
  );
}

/** The button on a recipe; servings come from the meal plan it was opened from. */
export function CookingModeButton(props: Omit<Parameters<typeof CookingMode>[0], 'onClose'>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-cooking-open onClick={() => setOpen(true)}
        title={props.servings !== null ? t('Ingredients for {servings}', { servings: servingsText(props.servings) }) : undefined}>
        {t('Cooking mode')}
      </button>
      {open && <CookingMode {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
