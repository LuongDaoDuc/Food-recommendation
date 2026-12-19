import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { DataExportService } from './data-export.service';
import { HealthSharingService } from './health-sharing.service';
import { PrivacyController } from './privacy.controller';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [PrivacyController],
  providers: [HealthSharingService, DataExportService],
})
export class PrivacyModule {}
