import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProfilesModule } from '../profiles/profiles.module';
import { RecipesModule } from '../recipes/recipes.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { MealPlansController } from './meal-plans.controller';
import { MealPlansService } from './meal-plans.service';
import { OverviewController } from './overview.controller';
import { OverviewService } from './overview.service';
import { PlanFeedbackController } from './plan-feedback.controller';
import { PlanFeedbackService } from './plan-feedback.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule, ProfilesModule, RecipesModule, SubscriptionsModule],
  controllers: [MealPlansController, OverviewController, PlanFeedbackController],
  providers: [MealPlansService, OverviewService, PlanFeedbackService],
  exports: [MealPlansService, OverviewService],
})
export class MealPlansModule {}
