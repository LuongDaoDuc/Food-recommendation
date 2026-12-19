import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RecipeReportsController } from './recipe-reports.controller';
import { RecipeReportsService } from './recipe-reports.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule],
  controllers: [RecipeReportsController],
  providers: [RecipeReportsService],
  exports: [RecipeReportsService],
})
export class RecipeReportsModule {}
