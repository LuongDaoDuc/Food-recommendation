import { ApiError } from './api/client';
import { locale, num, t } from './i18n';

/**
 * User-facing text for Backend error codes (ch.40; English UI since ch.55;
 * Vietnamese through t() and locales/vi.ts since ch.95, keyed by these English texts).
 * The Backend's `message` is written for API readers (Swagger, scripts); the
 * web never shows it and words every error from `code` (+ `details`) instead.
 */
export const ERROR_TEXT: Record<string, string> = {
  // access / session
  unauthorized: 'Please sign in to continue.',
  session_invalid: 'Your session has expired. Please sign in again.',
  // thrown by the web itself (api/client.ts), never sent by the Backend
  account_changed: 'Another account is now signed in on this browser. Check the current data before you try again.',
  invalid_credentials: 'Incorrect email or password, or the account is locked.',
  invalid_guest_token: 'This trial session is not valid. Please start a new trial session.',
  guest_expired: 'Your 3-day trial session has expired. Sign in, or start a new session.',
  account_required: 'This feature requires a signed-in account.',
  admin_required: 'This feature is for administrators only.',
  guest_only: 'This feature is only available in a trial session.',
  forbidden: 'You do not have permission to do this.',
  no_access_policy: 'You do not have permission to do this.',
  rate_limited: 'Too many requests. Please try again in a few minutes.',
  // health data sharing (ch.130)
  health_not_shared: 'This person does not share their health data with administrators.',
  consent_text_changed: 'The text about sharing has changed. Reload the page and read it again.',
  // recipe reports (ch.131)
  report_already_open: 'You already reported this recipe. Your report is still waiting for an administrator.',
  report_not_found: 'This report was not found.',
  report_closed: 'This report is already closed.',
  report_hide_needs_resolved: 'A recipe can only be hidden when the report is resolved.',
  recipe_already_hidden: 'This recipe is already hidden.',
  recipe_not_hidden: 'This recipe is not hidden.',
  hidden_recipes_full: 'The list of hidden recipes is full. Show some recipes again first.',
  // support questions (ch.132)
  guest_email_required: 'Give an email address: without an account, the answer is sent there.',
  support_too_many_open: 'You already have the most open questions at once. Close one you no longer need first.',
  support_ticket_not_found: 'This question was not found.',
  support_ticket_closed: 'This question is closed. Ask a new one instead.',
  too_many_announcements: 'The most announcements are already shown. Withdraw one first.',
  announcement_not_found: 'This announcement no longer exists. Reload the page.',
  announcement_not_active: 'This announcement is no longer shown. Reload the page.',
  feedback_reasons_not_allowed: 'Reasons can only be given when the plan did not suit you.',
  // Free and Premium (ch.136)
  // Ch.144: the number comes from `details` (errorText); this is the text when they are missing.
  plan_limit_reached: 'Free accounts have a monthly limit on meal plans. You can make more next month; swapping a dish still works.',
  // Ch.158: a trial makes 2 plans; an account cannot be deleted while a payment is open.
  guest_plan_limit_reached: 'A trial makes 2 meal plans. Create a free account to make more.',
  account_delete_payment_pending: 'A payment of this account is still open at VNPay. Finish it, or wait up to 15 minutes for it to expire, then delete the account.',
  service_plan_not_found: 'This plan does not exist. Reload the page.',
  service_plan_no_change: 'Change the price or turn the plan on or off first.',
  discount_code_exists: 'This discount code already exists. Choose another code.',
  discount_code_not_found: 'This discount code no longer exists. Reload the page.',
  discount_code_not_active: 'This code can no longer be used. Reload the page.',
  // ch.137: payment through VNPay
  payments_closed: 'Payment is not set up on this server.',
  premium_too_far_ahead: 'You already have 2 Premium periods bought ahead or waiting to be paid. You can buy again once the next one starts.',
  payment_too_many_pending: 'You have 3 payments waiting. Finish one, or wait 15 minutes for them to expire.',
  payment_amount_too_low: 'The payment gateway takes at least 5,000 VND; this code makes the price lower than that.',
  payment_signature_invalid: 'This payment result was not signed by VNPay, so it was not recorded.',
  payment_not_found: 'Payment not found.',
  payment_gateway_unavailable: 'VNPay did not answer. Try again in a few minutes.',
  payment_not_refundable: 'Only a paid payment can be refunded, once. Reload the page.',
  refund_amount_invalid: 'The refund must be at least 1 dong and at most what was paid.',
  payment_refund_failed: 'VNPay did not refund this payment. Nothing was changed.',
  payment_refund_unknown: 'VNPay gave no reliable answer, so it may or may not have refunded. The payment stays "Refund in progress": check it in the VNPay portal, then record the result here.',
  payment_not_refunding: 'This payment is no longer waiting to be settled. Reload the page.',
  payment_refund_in_progress: 'This refund is still being asked of VNPay. Wait a moment and reload the page.',
  discount_code_invalid: 'This discount code cannot be used.',
  discount_code_already_used: 'You have already used this code, or a payment with it is waiting.',
  service_plan_not_on_sale: 'This plan is not on sale now.',
  // Ch.138: sponsored products
  sponsor_not_found: 'Sponsor not found.',
  sponsored_product_not_found: 'Product not found.',
  sponsor_campaign_not_found: 'Campaign not found.',
  sponsored_no_change: 'It already has this state.',
  sponsored_product_food_unknown: 'Choose one of the USDA side foods.',
  sponsored_product_amounts_invalid: 'A supplement needs a dose and at least one amount of a listed nutrient (vitamin K is not accepted).',
  sponsor_campaign_dates_invalid: 'The campaign must end on or after its first day.',
  sponsor_campaign_products_invalid: 'Every product must exist and belong to the sponsor.',
  sponsor_campaign_already_disabled: 'This campaign is already stopped.',
  // Ch.142: pictures, coupon
  sponsor_image_missing: 'Choose a picture file.',
  sponsor_image_too_large: 'The picture is larger than 512 KB.',
  sponsor_image_type_invalid: 'The picture must be a JPEG, PNG or WebP file.',
  sponsor_image_not_found: 'Picture not found.',
  sponsor_coupon_incomplete: 'A coupon needs both its code and the text of the offer; the 12-month coupon also needs a percentage.',
  sponsor_year_coupon_not_deeper: 'The 12-month coupon needs a higher percentage than the ordinary coupon and a code of its own.',
  sponsored_placement_not_allowed: 'Sponsored products are not shown here for your plan.',
  sponsored_offer_not_running: 'This product is not in a running campaign.',
  // step-up (ch.46)
  step_up_required: 'Please re-enter your password to confirm this admin action.',
  step_up_cancelled: 'Password confirmation was cancelled. The action was not performed.',
  // e-mail tokens / password
  email_not_verified: 'Verify your email first: open the link we sent you, or use “Verify email” below to get a new one.',
  verification_password_mismatch: 'This is not the password of the latest registration for this email. If you did not register or forgot the password, register again with this email to choose a new one.',
  invalid_verification_token: 'The verification code is wrong, already used or expired. Please resend the verification email.',
  invalid_reset_token: 'The password reset code is wrong, already used or expired (valid for 30 minutes).',
  invalid_current_password: 'Your current password is incorrect.',
  password_unchanged: 'The new password must be different from the old one.',
  // devices (ch.43)
  current_session: 'This is the device you are using. Use the "Sign out" button to leave.',
  session_not_found: 'This device has already signed out or its session has expired.',
  // meal plans / recipes / profile
  calorie_target_required: 'Enter your body metrics (or save a health profile) so a calorie target can be calculated before creating a meal plan.',
  plan_too_long: 'This meal plan has more days than your service plan allows. Premium plans can be longer.',
  guest_plan_too_long: 'A trial meal plan can have at most 3 days. Create an account to plan up to 7 days.',
  guest_fields_for_account: 'Accounts use the saved health profile and preferences. Please update them on the Profile page.',
  not_enough_recipes: 'Not enough recipes match your preferences. Try relaxing the diet, excluded ingredients or cooking time.',
  no_alternative_recipe: 'No suitable replacement recipe matches your preferences.',
  no_alternative_side_food: 'No other side food keeps this day within its targets. Swap a dish or change servings first.',
  meal_plan_not_found: 'Meal plan not found (it may have been deleted).',
  admin_no_meal_plans: 'Administrator accounts have no meal plans, so they get no reminders.',
  share_link_not_found: 'This link does not work: it has expired, or its owner stopped sharing the meal plan.',
  meal_plan_item_not_found: 'This dish was not found in the meal plan.',
  meal_plan_filters_missing: 'This plan was made before food restrictions were saved with each plan. Create a new meal plan to swap dishes.',
  no_dish_keeps_targets: 'No other dish keeps this day on every target. Keep this dish, or change servings.',
  dish_choice_unavailable: 'This dish no longer keeps the day on target. The list has been updated: choose again.',
  meal_plan_changed: 'This meal plan was changed elsewhere, for example in another tab. Check the latest version below and try again.',
  invalid_servings: 'Servings can only be 0.5, 1, 1.5 or 2.',
  recipe_not_found: 'Recipe not found.',
  recipe_rated_low: 'You rated this recipe 1–2 stars, so it is not suggested. Change the rating before you save it.',
  recipe_list_full: 'This list is full (1,000 recipes). Remove some recipes first.',
  recipe_note_not_found: 'This recipe has no note any more.',
  nothing_to_rebuild: 'Every dish is kept, so there is nothing to rebuild. Leave out at least one dish.',
  dialysis_needs_dietitian: 'No meal plan is made for people on dialysis. Please follow the diet of your kidney care team.',
  no_rebuild_keeps_targets: 'No other dishes around the ones you kept meet every target. Keep fewer dishes and try again.',
  meal_plan_targets_missing: 'This plan has no stored targets, so it cannot be rebuilt. Create a new meal plan.',
  dish_not_allowed: 'This recipe cannot go into this meal plan.',
  dish_breaks_targets: 'With this recipe the day would miss its targets. Choose another meal.',
  rating_not_found: 'You have not rated this recipe yet.',
  health_profile_not_found: 'You do not have a health profile yet.',
  goal_not_allowed: 'This goal is not suitable for your BMI.',
  weight_loss_not_possible: 'A weight-loss goal is not available: the minimum daily intake is not below your estimated energy use. Choose another goal, and talk to a doctor or dietitian before eating less.',
  unlikely_measurements: 'Check your height and weight: together they give an unlikely BMI.',
  invalid_id: 'Invalid ID.',
  // admin
  user_not_found: 'Account not found.',
  cannot_disable_self: 'You cannot disable your own account.',
  cannot_demote_self: 'You cannot remove your own admin role.',
  last_admin: 'This is the last administrator who can sign in. The account cannot be disabled, demoted or deleted.',
  admin_ineligible: 'Only an active account with a verified email can become an administrator.',
  concurrent_change: 'The data was just changed elsewhere. Please try again.',
  outbox_not_found: 'Email not found in the outbox.',
  outbox_not_resendable: 'Only failed (dead_letter) or expired emails can be resent.',
  outbox_superseded: 'The user already has a newer email of this type. This one does not need resending.',
  outbox_recipient_ineligible: 'This account can no longer receive this type of email.',
  email_delivery_unavailable: 'Email sending is not enabled on the server, so no email can be sent.',
  // services
  ml_loading: 'The recommendation engine is starting up (about 1–2 minutes). Please try again shortly.',
  ml_unavailable: 'The recommendation engine is temporarily unavailable. Please try again later.',
  ml_error: 'The recommendation engine ran into an error. Please try again later.',
  service_unavailable: 'The service is temporarily unavailable. Please try again later.',
  not_found: 'The requested data was not found.',
  conflict: 'This action conflicts with existing data. Please try again.',
};

/** Plan disclaimers by MealPlan.noteCodes. */
export const PLAN_NOTE_TEXT: Record<string, string> = {
  calorie_source: 'Calories come from the Food.com recipe data (per serving as published, multiplied by the servings shown next to each dish) and are estimates.',
  macro_estimate: 'Protein, fat and carbohydrate grams are the per-serving amounts published by Food.com. For recipes without them they are estimated from %DV (US FDA Daily Values, pre-2016).',
  dietary_flags_screening:
    'Diet labels are screened by ingredient names and do not guarantee allergy safety. Please check the ingredients yourself.',
  not_medical_advice: 'This meal plan is general guidance only and does not replace medical or clinical nutrition advice.',
};

/** Field names in validation errors (dotted paths use the last segment). */
const FIELD_TEXT: Record<string, string> = {
  email: 'Email', password: 'Password', currentPassword: 'Current password', newPassword: 'New password',
  token: 'Code', reason: 'Reason', role: 'Role', isActive: 'Status',
  message: 'Details', reply: 'Reply', hideRecipe: 'Hide the recipe', chosenRecipeId: 'Chosen dish', subject: 'Subject',
  titleEn: 'English title', bodyEn: 'English text', titleVi: 'Vietnamese title', bodyVi: 'Vietnamese text',
  notificationIds: 'Notifications', announcementIds: 'Announcements',
  potassiumLimitMg: 'Potassium limit', sharesHealth: 'Shares health data', textVersion: 'Text version',
  gender: 'Gender', age: 'Age', heightCm: 'Height', weightKg: 'Weight', activityLevel: 'Activity level',
  goal: 'Goal', days: 'Number of days', mealsPerDay: 'Meals per day', targetDailyCalories: 'Calorie target',
  timeZone: 'Time zone', startDate: 'Start date', rating: 'Rating', limit: 'Limit', q: 'Keyword',
  cuisines: 'Cuisines', dietaryFlags: 'Diet', excludedIngredients: 'Excluded ingredients',
  bloodType: 'Blood type', conditions: 'Health conditions',
  maxCookMinutes: 'Maximum cooking time', includedIngredients: 'Wanted ingredients',
  status: 'Status', type: 'Type', userId: 'Account ID', page: 'Page', offset: 'Result position',
  favoriteIngredients: 'Favourite ingredients', displayName: 'Display name', servings: 'Servings',
  recipeId: 'Recipe', category: 'Category', calorieAware: 'Calorie matching',
  targetCaloriesPerMeal: 'Calories per meal', health: 'Body metrics', preferences: 'Preferences',
  refreshToken: 'Session', language: 'Language', adjustOthers: 'Adjust other dishes',
  dayIndex: 'Day', key: 'Side food', note: 'Note', name: 'Name', kind: 'List', ingredients: 'Ingredients', keepItemIds: 'Dishes to keep',
  newRecipeId: 'Recipe', ids: 'Recipes', lang: 'Language',
};

/**
 * class-validator rule names, exactly as the API sends them (isUuid, not isUUID).
 * Backend/scripts/validation-text-audit.js lists every field and rule in use.
 */
const RULE_TEXT: Record<string, string> = {
  otherNeedsText: 'needs at least 5 characters when you choose “Something else”',
  isLength: 'is too short or too long', arrayUnique: 'has the same item more than once',
  isTimeZone: 'must be a valid time zone', nestedValidation: 'has an invalid format',
  isNotEmpty: 'must not be empty', isDefined: 'is required', isEmail: 'must be a valid email',
  isString: 'must be text', isInt: 'must be a whole number', isNumber: 'must be a number', isBoolean: 'must be true/false',
  isIn: 'has an unsupported value', isEnum: 'has an unsupported value', min: 'is below the allowed minimum',
  max: 'is above the allowed maximum', minLength: 'is too short', maxLength: 'is too long', isArray: 'must be a list',
  arrayMaxSize: 'has too many items', arrayMinSize: 'has too few items', isDateString: 'must be a valid date',
  isISO8601: 'must be a valid date', isUuid: 'has an invalid format', matches: 'has an invalid format',
  whitelistValidation: 'is not allowed',
};

/** Clearer texts for the comma-separated ingredient lists (limits: UserPreferences in user-profile.dto.ts). */
const INGREDIENT_RULE_TEXT: Record<string, string> = {
  isLength: 'must each have 2 to 60 characters',
  matches: 'can only have letters, numbers, spaces, hyphens and apostrophes',
};

/** New passwords (limits: Backend/src/auth/password-policy.ts). Login sends no such rule. */
const PASSWORD_RULE_TEXT: Record<string, string> = {
  isLength: 'must have 8 to 128 characters',
  matches: 'must include a number and a special character',
};

const BMI_TEXT: Record<string, string> = {
  Underweight: 'underweight', Normal: 'normal', Overweight: 'overweight', Obese: 'obese',
};

const GOAL_TEXT: Record<string, string> = {
  lose_weight: 'Lose weight', lose_weight_mild: 'Lose weight (mild)', maintain: 'Maintain weight',
  gain_weight_mild: 'Gain weight (mild)', gain_weight: 'Gain weight',
};

const SLOT_TEXT: Record<string, string> = {
  breakfast: 'breakfast', lunch: 'lunch', dinner: 'dinner', snack: 'snack',
};

const INELIGIBLE_TEXT: Record<string, string> = {
  account_disabled: 'the account is disabled',
  already_verified: 'the account has already verified its email',
  not_verified: 'the account has not verified its email, so it cannot receive password reset emails',
};

/** Why a recipe cannot go anywhere in a plan (ch.125); also shown by the "Add to a meal plan" panel. */
export const REFUSAL_TEXT: Record<string, string> = {
  in_plan: 'This recipe is already in this meal plan.',
  blocked: 'You asked not to be suggested this recipe, or rated it 1–2 stars. Change that first.',
  hidden: 'An administrator hid this recipe after a report, so it cannot go into a meal plan.',
  no_calories: 'This recipe has no calorie data, so it cannot be checked against your targets.',
  not_a_meal: 'This kind of recipe, such as a drink or a sauce, does not count as a meal of a plan.',
  restrictions: 'This recipe does not fit the food restrictions of this plan (diet, ingredients to avoid or cooking time).',
};

interface FieldError { field?: string; rules?: string[] }

function fieldText(path: string | undefined): string {
  if (!path) return '?';
  const last = path.split('.').pop() ?? path;
  return FIELD_TEXT[last] ? t(FIELD_TEXT[last]) : last;
}

function ruleText(path: string | undefined, rule: string): string | undefined {
  let text = RULE_TEXT[rule];
  if (path && /(^|\.)(favorite|excluded)Ingredients$/.test(path)) text = INGREDIENT_RULE_TEXT[rule] ?? text;
  else if (path === 'password' || path === 'newPassword') text = PASSWORD_RULE_TEXT[rule] ?? text;
  return text === undefined ? undefined : t(text);
}

function byStatus(status: number): string {
  if (status === 400) return t('Invalid request.');
  if (status === 401) return t(ERROR_TEXT.unauthorized);
  if (status === 403) return t(ERROR_TEXT.forbidden);
  if (status === 404) return t(ERROR_TEXT.not_found);
  if (status === 409) return t(ERROR_TEXT.conflict);
  if (status === 422) return t('The request cannot be completed with the current data.');
  if (status === 429) return t(ERROR_TEXT.rate_limited);
  if (status === 503) return t(ERROR_TEXT.service_unavailable);
  if (status >= 500) return t('The server ran into a problem ({status}). Please try again later.', { status });
  return t('Something went wrong.');
}

/** "YYYY-MM-DD" as ui.tsx dateText does (ui.tsx imports this file, so it is not imported back). */
function resetDate(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(locale('date'), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** User-facing text for any error the web can meet. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    const details = error.details as Record<string, unknown> | FieldError[] | undefined;
    if (error.code === 'validation_failed' && Array.isArray(details)) {
      const parts = details.map((d) => {
        const rules = (d.rules ?? []).map((r) => ruleText(d.field, r)).filter(Boolean);
        return `${fieldText(d.field)}${rules.length ? ` ${[...new Set(rules)].join(', ')}` : ''}`;
      });
      return t('Invalid data: {parts}.', { parts: parts.join('; ') });
    }
    if (error.code === 'rate_limited' && details && !Array.isArray(details)) {
      const seconds = Number(details.retryAfterSeconds);
      if (Number.isFinite(seconds) && seconds > 0) {
        const minutes = Math.ceil(seconds / 60);
        const wait = seconds < 60
          ? t(seconds === 1 ? '{n} second' : '{n} seconds', { n: seconds })
          : t(minutes === 1 ? '{n} minute' : '{n} minutes', { n: minutes });
        return t('Too many requests. Please try again in {wait}.', { wait });
      }
    }
    if (error.code === 'plan_limit_reached' && details && !Array.isArray(details)) {
      const limit = Number(details.limit);
      const resetsOn = typeof details.resetsOn === 'string' ? details.resetsOn : null;
      if (Number.isInteger(limit) && limit > 0 && resetsOn) {
        return t('Free accounts can make {n} meal plans a month. You can make more from {date}; swapping a dish still works. Premium has no monthly limit.', {
          n: num(limit), date: resetDate(resetsOn),
        });
      }
    }
    if (error.code === 'plan_too_long' && details && !Array.isArray(details)) {
      const maxDays = Number(details.maxDays);
      const premiumMaxDays = Number(details.premiumMaxDays);
      const yearMaxDays = Number(details.yearMaxDays);
      if (Number.isInteger(maxDays) && maxDays > 0 && premiumMaxDays > maxDays && yearMaxDays > maxDays) {
        return t('Free meal plans can have at most {n} days. Premium plans can have up to {m}, or {y} with the 12-month plan.', {
          n: num(maxDays), m: num(premiumMaxDays), y: num(yearMaxDays),
        });
      }
      // Ch.166: Premium by the month.
      if (Number.isInteger(maxDays) && maxDays > 0 && yearMaxDays > maxDays) {
        return t('Your Premium plan makes meal plans of up to {n} days. With the 12-month plan they can have up to {y}.', {
          n: num(maxDays), y: num(yearMaxDays),
        });
      }
    }
    if (error.code === 'goal_not_allowed' && details && !Array.isArray(details)) {
      const bmi = BMI_TEXT[String(details.bmiCategory)] ? t(BMI_TEXT[String(details.bmiCategory)]) : String(details.bmiCategory ?? '');
      const allowed = Array.isArray(details.allowedGoals)
        ? details.allowedGoals.map((g) => t(GOAL_TEXT[String(g)] ?? String(g))).join(', ')
        : '';
      return t('This goal is not suitable for your BMI ({bmi}).', { bmi })
        + (allowed ? ` ${t('Suitable goals: {goals}.', { goals: allowed })}` : '');
    }
    if (error.code === 'weight_loss_not_possible' && details && !Array.isArray(details)) {
      const allowed = Array.isArray(details.allowedGoals)
        ? details.allowedGoals.map((g) => t(GOAL_TEXT[String(g)] ?? String(g))).join(', ')
        : '';
      return t('A weight-loss goal is not available: the minimum of {min} kcal/day is not below your estimated energy use ({tdee} kcal/day).',
        { min: Number(details.minimumCalories), tdee: Number(details.tdeeKcal) })
        + ` ${allowed ? `${t('Available goals: {goals}.', { goals: allowed })} ` : ''}`
        + t('Talk to a doctor or dietitian before eating less.');
    }
    if (error.code === 'outbox_recipient_ineligible' && details && !Array.isArray(details)) {
      const why = INELIGIBLE_TEXT[String(details.reason)];
      if (why) return t('Cannot resend: {why}.', { why: t(why) });
    }
    if (error.code === 'not_enough_recipes' && details && !Array.isArray(details) && details.slot) {
      const slot = SLOT_TEXT[String(details.slot)] ? t(SLOT_TEXT[String(details.slot)]) : String(details.slot);
      return t('Not enough {slot} recipes match your preferences. Try relaxing the diet, excluded ingredients or cooking time.', { slot });
    }
    if (error.code === 'dish_not_allowed' && details && !Array.isArray(details) && REFUSAL_TEXT[String(details.reason)]) {
      return t(REFUSAL_TEXT[String(details.reason)]);
    }
    return ERROR_TEXT[error.code] ? t(ERROR_TEXT[error.code]) : byStatus(error.status);
  }
  if (error instanceof TypeError) return t('Cannot reach the server. Check your connection and try again.');
  if (error instanceof Error) return t(error.message);
  return t('Something went wrong.');
}

/** Notes of a plan in the UI language; unknown codes fall back to the API text. */
export function planNotes(noteCodes: string[] | undefined, notes: string[]): string[] {
  if (!noteCodes || noteCodes.length !== notes.length) return notes;
  return noteCodes.map((code, i) => (PLAN_NOTE_TEXT[code] ? t(PLAN_NOTE_TEXT[code]) : notes[i]));
}
