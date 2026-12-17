import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { MlModule } from '../ml/ml.module';
import { PrismaModule } from '../prisma/prisma.module';
import { TranslationController } from './translation.controller';
import { TRANSLATION_DEPS, TranslationService } from './translation.service';

@Module({
  imports: [PrismaModule, AuthModule, MlModule],
  controllers: [TranslationController],
  // TRANSLATION_DEPS is empty in the app (real DeepL calls); e2e tests replace it.
  providers: [TranslationService, { provide: TRANSLATION_DEPS, useValue: {} }],
})
export class TranslationModule {}
