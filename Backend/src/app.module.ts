import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { join } from 'node:path';
import { TranslationModule } from './translation/translation.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { validateEnvironment } from './config/environment.validation';
import { HealthModule } from './health/health.module';
import { MealPlansModule } from './meal-plans/meal-plans.module';
import { NutritionModule } from './nutrition/nutrition.module';
import { PrivacyModule } from './privacy/privacy.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProfilesModule } from './profiles/profiles.module';
import { RecipesModule } from './recipes/recipes.module';
import { RecipeReportsModule } from './recipe-reports/recipe-reports.module';
import { SupportModule } from './support/support.module';
import { NotificationsModule } from './notifications/notifications.module';
import { RecommendationsModule } from './recommendations/recommendations.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { PaymentsModule } from './payments/payments.module';
import { SponsoredModule } from './sponsored/sponsored.module';

const isLocalDevelopment =
  process.env.NODE_ENV === undefined ||
  process.env.NODE_ENV === 'development';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: join(__dirname, '..', '..', '.env'),
      ignoreEnvFile: !isLocalDevelopment,
      cache: true,
      validate: validateEnvironment,
    }),
    PrismaModule,
    AuthModule,
    HealthModule,
    NutritionModule,
    ProfilesModule,
    RecipesModule,
    RecipeReportsModule,
    SupportModule,
    NotificationsModule,
    SubscriptionsModule,
    PaymentsModule,
    SponsoredModule,
    RecommendationsModule,
    MealPlansModule,
    PrivacyModule,
    AdminModule,
    TranslationModule,
  ],
})
export class AppModule {}
