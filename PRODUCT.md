# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Primary: adults aged 18–45 who want day-by-day meal plans that meet a calorie and macro target worked out from their own body metrics (height, weight, age, sex, activity, goal). They arrive either as a Guest (3-day trial, plans up to 3 days, no account) or with an account (plans of 1–7 days, ratings that shape recommendations). Confirmed by the user (2026-12-15): UI decisions are judged for this end user first.

Secondary: the graduation-thesis committee (ĐATN, Thủy Lợi University), who look at the site as a real product during the demo. An Admin role exists for account management and operations only.

## Product Purpose

Turn body metrics into daily energy, protein, fat, carbohydrate, fibre and sodium targets, then fill 1–7 days with Food.com recipes that hit those targets within ±5 % calories. Users can swap one dish or change its servings without rebuilding the plan, search over 500,000 recipes, rate recipes, and get hybrid recommendations (ratings + content + popularity) that respect diets and excluded ingredients. Success: a plan the user would actually cook, whose numbers can be trusted and whose limits are stated.

## Positioning

The plan is checked, not just suggested: every day is scored against personal targets, the "how it is calculated" page (`/methods`) shows formulas, limits and sources, and estimated values are always labelled as estimates. Calories always come from body metrics; there is no typed-in calorie target for plans.

## Operating Context

- Flow: Home → Guest trial or account → Health profile (body metrics, BMI-aware goal choice) → Meal plan (days × meals, swap/servings, export to Excel/text) → Recipe detail (ingredients scaled to servings, steps, nutrition, estimated micronutrients) → Recommendations / Ratings.
- English and Vietnamese UI (default English; UK/VN flag switch). Recipe content itself is English only for now.
- Desktop-first demo on an 8 GB machine; must also work on mobile widths.

## Capabilities and Constraints

- React 19 + Vite SPA in `Frontend/`; NestJS API; Python ML service.
- Keep existing CSS class names (Playwright tests depend on them).
- UI strings are written in English and wrapped in `t()`; every new/changed string needs a Vietnamese entry in `src/locales/vi.ts`.
- Many recipes have no own photo; illustrations fill the gap and must always be marked as illustrations.
- Not medical advice; intended for adults 18–45.

## Brand Commitments

Name: Food Recommender. Inferred from project rules (ch56, user feedback 2026-12-15), not re-asked:
- Restrained, calm, credible: few colours, nothing flashy. The site must read clearly as a meal-plan recommender.
- No emoji, gradients, drop shadows, ALL-CAPS text or "·" separators.
- Self-hosted Libre Franklin is the typeface.
- The Nutrition Facts label style is reserved for nutrition content only.
- Improve through hierarchy, typography, spacing, layout and real content (food photos, clear plan structure), not decoration.

## Evidence on Hand

- Real Food.com recipe photos and labelled illustrations (`Frontend/public/dish-photos/`, ML API).
- Measured results and sources in `Report/report_assets/*.json` and `/methods` (16+ cited sources).
- No testimonials, user counts or endorsements exist; never invent them.

## Product Principles

1. Trust over persuasion: show how numbers are produced and where they stop being reliable.
2. Limits stay visible: "estimated", "illustration", "not medical advice" are never hidden or faded away.
3. The plan is the product: days, meals and target checks should be the clearest thing on screen.
4. Calm and familiar: patterns the user already knows beat novelty.

## Accessibility & Inclusion

Two languages (EN/VI) with layouts that survive longer Vietnamese strings. Inferred: keep WCAG AA contrast (existing layout audit checks low contrast and overflow).
