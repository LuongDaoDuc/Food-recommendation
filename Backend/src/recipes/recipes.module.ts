import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RatingsService } from './ratings.service';
import { RecipesController } from './recipes.controller';

@Module({
  imports: [PrismaModule, AuthModule, MlModule],
  controllers: [RecipesController],
  providers: [RatingsService],
  exports: [RatingsService],
})
export class RecipesModule {}
