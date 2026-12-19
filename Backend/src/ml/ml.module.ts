import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { HiddenRecipesService } from './hidden-recipes.service';
import { MlClientService } from './ml-client.service';

@Module({
  imports: [PrismaModule],
  providers: [MlClientService, HiddenRecipesService],
  exports: [MlClientService, HiddenRecipesService],
})
export class MlModule {}
