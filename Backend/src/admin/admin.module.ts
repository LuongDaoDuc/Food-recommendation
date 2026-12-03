import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { AdminController } from './admin.controller';
import { AdminEmailService } from './admin-email.service';
import { AdminService } from './admin.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule],
  controllers: [AdminController],
  providers: [AdminService, AdminEmailService],
})
export class AdminModule {}
