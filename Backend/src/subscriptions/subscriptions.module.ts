import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PaymentsModule } from '../payments/payments.module';
import { AdminPlansService } from './admin-plans.service';
import { SubscriptionsController } from './subscriptions.controller';
import { SubscriptionsService } from './subscriptions.service';

@Module({
  imports: [PrismaModule, AuthModule, PaymentsModule],
  controllers: [SubscriptionsController],
  providers: [SubscriptionsService, AdminPlansService],
  exports: [SubscriptionsService, AdminPlansService],
})
export class SubscriptionsModule {}
