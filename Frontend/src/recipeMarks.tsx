/**
 * Ch.124 (accounts): saving a recipe, asking not to be suggested it, and a
 * private note. A recipe is saved or "not suggested", never both; neither is a
 * rating. Stored meal plans do not change.
 */
import { FormEvent, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MyRecipe, myRecipesApi, RecipeMark } from './api/endpoints';
import { t } from './i18n';
import { ErrorBox } from './ui';

export const NOTE_MAX = 1000;

/** The mark and note of one recipe, with the changes that keep every list of them in step. */
export function useMyRecipe(id: number, enabled = true) {
  const queryClient = useQueryClient();
  const key = ['my-recipe', id];
  const query = useQuery({ queryKey: key, queryFn: () => myRecipesApi.one(id), enabled: enabled && Number.isInteger(id) });
  const changed = () => {
    void queryClient.invalidateQueries({ queryKey: ['my-recipes'] });
    void queryClient.invalidateQueries({ queryKey: ['recommendations'] });
    void queryClient.invalidateQueries({ queryKey: ['overview'] });
  };
  const mark = useMutation({
    mutationFn: async (kind: RecipeMark | null): Promise<MyRecipe> => {
      if (kind !== null) return myRecipesApi.mark(id, kind);
      await myRecipesApi.unmark(id);
      return { recipeId: id, note: queryClient.getQueryData<MyRecipe>(key)?.note ?? null, mark: null };
    },
    onSuccess: (mine) => { queryClient.setQueryData(key, mine); changed(); },
  });
  const note = useMutation({
    mutationFn: async (text: string): Promise<string | null> => {
      if (text) return (await myRecipesApi.setNote(id, text)).note;
      await myRecipesApi.removeNote(id);
      return null;
    },
    onSuccess: (text) => {
      queryClient.setQueryData<MyRecipe>(key, (old) => (old ? { ...old, note: text } : old));
      changed();
    },
  });
  return { query, mark, note };
}

/** A drawn bookmark; filled when the recipe is saved, so the state is not only a colour. */
function BookmarkIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M3.5 1.75h9v12.5L8 10.75l-4.5 3.5z" fill={filled ? 'currentColor' : 'none'}
        stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** Save / not suggested, as two buttons and one sentence about the current state. */
export function RecipeMarkButtons({ recipeId, children }: {
  recipeId: number;
  /** Buttons placed between the two (the recipe page: "Add to a meal plan"). */
  children?: React.ReactNode;
}) {
  const { query, mark } = useMyRecipe(recipeId);
  const kind = query.data?.mark ?? null;
  const busy = !query.data || mark.isPending;
  return (
    <div className="recipe-marks" data-recipe-mark={kind ?? 'none'}>
      <div className="recipe-actions">
        <button type="button" aria-pressed={kind === 'favourite'} disabled={busy}
          className={kind === 'favourite' ? 'save-recipe on' : 'save-recipe'}
          onClick={() => mark.mutate(kind === 'favourite' ? null : 'favourite')}>
          <BookmarkIcon filled={kind === 'favourite'} /> {kind === 'favourite' ? t('Saved') : t('Save recipe')}
        </button>
        {children}
        {kind !== 'blocked' && (
          <button type="button" className="link" disabled={busy} onClick={() => mark.mutate('blocked')}>
            {t('Do not suggest this recipe')}
          </button>
        )}
      </div>
      {kind === 'blocked' && (
        <p className="small recipe-blocked" role="status">
          {t('This recipe, and recipes with the same name, are no longer suggested. Meal plans you already have stay as they are.')}{' '}
          <button type="button" className="link" disabled={busy} onClick={() => mark.mutate(null)}>{t('Suggest it again')}</button>
        </p>
      )}
      <ErrorBox error={query.error ?? mark.error} />
    </div>
  );
}

/** The private note of a recipe: one line to add it, the text once there is one, a small form to change it. */
export function RecipeNote({ recipeId }: { recipeId: number }) {
  const { query, note } = useMyRecipe(recipeId);
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  if (!query.data) return null;
  const stored = query.data.note;
  const save = (event: FormEvent) => {
    event.preventDefault();
    const text = (draft ?? '').trim();
    if (text === (stored ?? '')) setDraft(null);
    else note.mutate(text, { onSuccess: () => setDraft(null) });
  };
  if (draft === null) {
    return stored === null ? (
      <button type="button" className="link small" onClick={() => setDraft('')}>{t('Add a private note')}</button>
    ) : (
      <div className="recipe-note" data-recipe-note>
        <p className="recipe-note-title">{t('Your note')}</p>
        <p className="recipe-note-text">{stored}</p>
        <button type="button" className="link small" onClick={() => setDraft(stored)}>{t('Edit note')}</button>
      </div>
    );
  }
  return (
    <form className="recipe-note" onSubmit={save}>
      <label className="field" htmlFor={id}>
        <span>{t('Your note')}</span>
        <textarea id={id} rows={3} maxLength={NOTE_MAX} value={draft} autoFocus
          onChange={(e) => setDraft(e.target.value)} />
        <small>{t('Only you can see it. Save it empty to delete it.')}</small>
      </label>
      <ErrorBox error={note.error} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={note.isPending}>{t('Save note')}</button>
        <button type="button" disabled={note.isPending} onClick={() => { note.reset(); setDraft(null); }}>{t('Cancel')}</button>
      </div>
    </form>
  );
}
