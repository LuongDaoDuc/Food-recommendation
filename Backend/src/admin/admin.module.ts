import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { MealPlansModule } from '../meal-plans/meal-plans.module';
import { PrismaModule } from '../prisma/prisma.module';
import { ProfilesModule } from '../profiles/profiles.module';
import { RecipeReportsModule } from '../recipe-reports/recipe-reports.module';
import { SupportModule } from '../support/support.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminController } from './admin.controller';
import { AdminEmailService } from './admin-email.service';
import { AdminHealthService } from './admin-health.service';
import { AdminService } from './admin.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule, ProfilesModule, MealPlansModule, RecipeReportsModule, SupportModule, NotificationsModule],
  controllers: [AdminController],
  providers: [AdminService, AdminEmailService, AdminHealthService],
})
export class AdminModule {}
