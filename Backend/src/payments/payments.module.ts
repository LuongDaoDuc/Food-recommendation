import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AdminPaymentsService } from './admin-payments.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { VnpayClient } from './vnpay-client.service';

/** Chapter 137 (A8 part 2): VNPay payment, refunds, revenue. */
@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [PaymentsController],
  providers: [VnpayClient, PaymentsService, AdminPaymentsService],
  exports: [VnpayClient, PaymentsService, AdminPaymentsService],
})
export class PaymentsModule {}
