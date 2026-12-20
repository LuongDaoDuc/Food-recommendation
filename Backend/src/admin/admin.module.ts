import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { MealPlansModule } from '../meal-plans/meal-plans.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProfilesModule } from '../profiles/profiles.module';
import { RecipeReportsModule } from '../recipe-reports/recipe-reports.module';
import { SupportModule } from '../support/support.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { PaymentsModule } from '../payments/payments.module';
import { SponsoredModule } from '../sponsored/sponsored.module';
import { AdminController } from './admin.controller';
import { AdminActivityService } from './admin-activity.service';
import { AdminEmailService } from './admin-email.service';
import { AdminFeedbackService } from './admin-feedback.service';
import { AdminHealthService } from './admin-health.service';
import { AdminRevenueService } from './admin-revenue.service';
import { AdminService } from './admin.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule, ProfilesModule, MealPlansModule, RecipeReportsModule, SupportModule, NotificationsModule, SubscriptionsModule, PaymentsModule, SponsoredModule],
  controllers: [AdminController],
  providers: [AdminService, AdminEmailService, AdminHealthService, AdminFeedbackService, AdminActivityService, AdminRevenueService],
})
export class AdminModule {}
