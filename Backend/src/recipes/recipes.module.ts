import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { MyRecipesController } from './my-recipes.controller';
import { RatingsService } from './ratings.service';
import { RecipeMarksService } from './recipe-marks.service';
import { RecipesController } from './recipes.controller';

@Module({
  imports: [PrismaModule, AuthModule, MlModule],
  controllers: [RecipesController, MyRecipesController],
  providers: [RatingsService, RecipeMarksService],
  exports: [RatingsService],
})
export class RecipesModule {}
