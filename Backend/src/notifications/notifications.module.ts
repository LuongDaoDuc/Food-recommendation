import { Module } from '@nestjs/common';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';
import { EmailPreferencesController } from './email-preferences.controller';
import { PlanReminderService } from './plan-reminder.service';

@Module({
  imports: [PrismaModule, AuthModule, SubscriptionsModule],
  controllers: [NotificationsController, EmailPreferencesController],
  providers: [NotificationsService, PlanReminderService],
  exports: [NotificationsService],
})
export class NotificationsModule {}
