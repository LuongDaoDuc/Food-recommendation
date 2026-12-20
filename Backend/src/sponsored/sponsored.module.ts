import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MealPlansModule } from '../meal-plans/meal-plans.module';
import { PrismaModule } from '../prisma/prisma.module';
import { SubscriptionsModule } from '../subscriptions/subscriptions.module';
import { AdminSponsoredService } from './admin-sponsored.service';
import { SponsoredController } from './sponsored.controller';
import { SponsoredService } from './sponsored.service';

@Module({
  imports: [PrismaModule, AuthModule, SubscriptionsModule, MealPlansModule],
  controllers: [SponsoredController],
  providers: [SponsoredService, AdminSponsoredService],
  exports: [SponsoredService, AdminSponsoredService],
})
export class SponsoredModule {}
