import { describe, expect, it } from 'vitest';
import { ApiError } from './api/client';
import { ERROR_TEXT, errorText, PLAN_NOTE_TEXT, planNotes } from './errors';

const api = (status: number, code: string, message = 'English text from the API', details?: unknown) =>
  new ApiError(status, code, message, details);

describe('errorText (UI text by code)', () => {
  it('never shows the English API message for a known code', () => {
    expect(errorText(api(404, 'meal_plan_not_found', 'Meal plan not found.'))).toBe(ERROR_TEXT.meal_plan_not_found);
    expect(errorText(api(503, 'ml_loading', 'Service Unavailable'))).toBe(ERROR_TEXT.ml_loading);
  });

  it('ch.166: plan_too_long says what the next plan gives, for Free and for Premium by the month', () => {
    expect(errorText(api(403, 'plan_too_long', 'x', { maxDays: 7, premiumMaxDays: 14, yearMaxDays: 28 })))
      .toBe('Free meal plans can have at most 7 days. Premium plans can have up to 14, or 28 with the 12-month plan.');
    expect(errorText(api(403, 'plan_too_long', 'x', { maxDays: 14, premiumMaxDays: 14, yearMaxDays: 28 })))
      .toBe('Your Premium plan makes meal plans of up to 14 days. With the 12-month plan they can have up to 28.');
    expect(errorText(api(403, 'plan_too_long'))).toBe(ERROR_TEXT.plan_too_long);
  });

  it('falls back to a text by status for an unknown code', () => {
    const text = errorText(api(409, 'some_new_code', 'Something in English'));
    expect(text).toBe(ERROR_TEXT.conflict);
    expect(errorText(api(500, 'internal_server_error'))).toContain('The server ran into a problem (500)');
  });

  it('names invalid fields and rules', () => {
    const text = errorText(api(400, 'validation_failed', 'Validation failed.', [
      { field: 'days', messages: ['days must not be greater than 7'], rules: ['max'] },
      { field: 'health.age', messages: ['age must be an integer number'], rules: ['isInt'] },
    ]));
    expect(text).toBe('Invalid data: Number of days is above the allowed maximum; Age must be a whole number.');
  });

  it('explains rules and fields that had no text (F5, ch.78)', () => {
    const invalid = (field: string, ...rules: string[]) =>
      errorText(api(400, 'validation_failed', 'x', [{ field, messages: [], rules }]));
    expect(invalid('excludedIngredients', 'isLength')).toBe('Invalid data: Excluded ingredients must each have 2 to 60 characters.');
    expect(invalid('preferences.favoriteIngredients', 'matches'))
      .toBe('Invalid data: Favourite ingredients can only have letters, numbers, spaces, hyphens and apostrophes.');
    expect(invalid('excludedIngredients', 'arrayMaxSize')).toBe('Invalid data: Excluded ingredients has too many items.');
    expect(invalid('password', 'isLength')).toBe('Invalid data: Password must have 8 to 128 characters.');
    expect(invalid('newPassword', 'matches')).toBe('Invalid data: New password must include a number and a special character.');
    expect(invalid('currentPassword', 'maxLength')).toBe('Invalid data: Current password is too long.');
    expect(invalid('cuisines', 'arrayUnique')).toBe('Invalid data: Cuisines has the same item more than once.');
    expect(invalid('timeZone', 'isTimeZone')).toBe('Invalid data: Time zone must be a valid time zone.');
    expect(invalid('userId', 'isUuid')).toBe('Invalid data: Account ID has an invalid format.');
  });
  it('uses details for goal, slot and retry time', () => {
    expect(errorText(api(422, 'goal_not_allowed', 'x', { bmiCategory: 'Underweight', allowedGoals: ['maintain', 'gain_weight'] })))
      .toBe('This goal is not suitable for your BMI (underweight). Suitable goals: Maintain weight, Gain weight.');
    expect(errorText(api(422, 'weight_loss_not_possible', 'x', { tdeeKcal: 1128, minimumCalories: 1200, allowedGoals: ['maintain'] })))
      .toBe('A weight-loss goal is not available: the minimum of 1200 kcal/day is not below your estimated energy use '
        + '(1128 kcal/day). Available goals: Maintain weight. Talk to a doctor or dietitian before eating less.');
    expect(errorText(api(422, 'unlikely_measurements', 'x', { bmi: 5.7 }))).toContain('Check your height and weight');
    expect(errorText(api(422, 'not_enough_recipes', 'x', { slot: 'breakfast' }))).toContain('Not enough breakfast recipes');
    expect(errorText(api(429, 'rate_limited', 'x', { retryAfterSeconds: 42 }))).toContain('42 seconds');
    expect(errorText(api(429, 'rate_limited', 'x', { retryAfterSeconds: 3000 }))).toContain('50 minutes');
  });

  it('words the e-mail outbox errors (ch.42)', () => {
    expect(errorText(api(409, 'outbox_recipient_ineligible', 'x', { reason: 'already_verified' })))
      .toBe('Cannot resend: the account has already verified its email.');
    expect(errorText(api(409, 'outbox_recipient_ineligible', 'x', { reason: 'new_reason' })))
      .toBe(ERROR_TEXT.outbox_recipient_ineligible);
    expect(errorText(api(409, 'outbox_superseded', 'x', { newerOutboxId: 'a', newerStatus: 'sent' })))
      .toBe(ERROR_TEXT.outbox_superseded);
    expect(errorText(api(503, 'email_delivery_unavailable'))).toBe(ERROR_TEXT.email_delivery_unavailable);
  });

  it('words a network failure', () => {
    expect(errorText(new TypeError('Failed to fetch'))).toContain('Cannot reach the server');
  });
});

describe('planNotes', () => {
  const notes = ['Calories come from …', 'This plan is general guidance …'];
  it('maps codes to UI text and keeps order', () => {
    expect(planNotes(['calorie_source', 'not_medical_advice'], notes))
      .toEqual([PLAN_NOTE_TEXT.calorie_source, PLAN_NOTE_TEXT.not_medical_advice]);
  });
  it('falls back to the API text for an unknown code or an older Backend', () => {
    expect(planNotes(['calorie_source', 'new_note'], notes)).toEqual([PLAN_NOTE_TEXT.calorie_source, notes[1]]);
    expect(planNotes(undefined, notes)).toEqual(notes);
  });
});
