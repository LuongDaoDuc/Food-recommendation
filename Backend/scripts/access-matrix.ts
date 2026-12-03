/**
 * Access matrix of every route, read from the @Access metadata that
 * AccessGuard enforces (no database needed).
 * Writes Report/report_assets/access_matrix.json.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/access-matrix.ts
 */
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AdminController } from '../src/admin/admin.controller';
import { ACCESS_KEY, AccessLevel } from '../src/auth/access';
import { AuthController } from '../src/auth/auth.controller';
import { GuestController } from '../src/auth/guest.controller';
import { HealthController } from '../src/health/health.controller';
import { MealPlansController } from '../src/meal-plans/meal-plans.controller';
import { NutritionController } from '../src/nutrition/nutrition.controller';
import { ProfilesController } from '../src/profiles/profiles.controller';
import { RecipesController } from '../src/recipes/recipes.controller';
import { RecommendationsController } from '../src/recommendations/recommendations.controller';

const CONTROLLERS = [
  HealthController, NutritionController, AuthController, GuestController, RecipesController,
  RecommendationsController, ProfilesController, MealPlansController, AdminController,
];

/** Who can call a route with the given levels (admin ⊂ user accounts). */
function callers(levels: AccessLevel[]) {
  const pub = levels.includes('public');
  return {
    anonymous: pub,
    guest: pub || levels.includes('guest'),
    user: pub || levels.includes('user'),
    admin: pub || levels.includes('user') || levels.includes('admin'),
  };
}

const routes: Array<{
  method: string;
  path: string;
  controller: string;
  levels: AccessLevel[];
  callers: ReturnType<typeof callers>;
}> = [];
for (const controller of CONTROLLERS) {
  const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
  const classLevels = Reflect.getMetadata(ACCESS_KEY, controller) as AccessLevel[] | undefined;
  for (const name of Object.getOwnPropertyNames(controller.prototype)) {
    const handler = (controller.prototype as unknown as Record<string, unknown>)[name];
    if (name === 'constructor' || typeof handler !== 'function') continue;
    const path = Reflect.getMetadata(PATH_METADATA, handler);
    if (path === undefined) continue;
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
    const levels = (Reflect.getMetadata(ACCESS_KEY, handler) ?? classLevels) as AccessLevel[];
    const full = ['/api/v1', base, String(path)].filter((s) => s && s !== '/').join('/').replace(/\/+/g, '/');
    routes.push({ method, path: full.replace(/:(\w+)/g, '{$1}'), controller: controller.name, levels, callers: callers(levels) });
  }
}

const count = (who: keyof ReturnType<typeof callers>) => routes.filter((r) => r.callers[who]).length;
const output = {
  generatedUtc: new Date().toISOString(),
  total: routes.length,
  byCaller: { anonymous: count('anonymous'), guest: count('guest'), user: count('user'), admin: count('admin') },
  routes,
};
const file = join(__dirname, '..', '..', 'Report', 'report_assets', 'access_matrix.json');
writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
console.log(`${routes.length} routes`, output.byCaller, '->', file);
