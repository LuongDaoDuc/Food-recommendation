import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Access } from '../auth/access';
import { PositiveIntPipe } from '../common/positive-int.pipe';
import { RateLimit, RateLimitGuard, TRANSLATION_RATE_LIMIT } from '../common/rate-limit';
import {
  RecipeTranslationDto,
  RecipeTranslationListDto,
  TranslationListQueryDto,
  TranslationQueryDto,
} from './dto/translation.dto';
import { TranslationService, TranslationState } from './translation.service';

function toDto(id: number, state: TranslationState): RecipeTranslationDto {
  return {
    id,
    language: 'vi',
    status: state.status,
    reason: state.status === 'unavailable' ? state.reason : null,
    content: state.status === 'ready' ? state.content : null,
  };
}

/**
 * Ch.117: recipe text in Vietnamese. Public like the recipe pages; only recipe text is translated.
 * Rate limited, and DeepL spending is capped per day in TranslationService.
 */
@ApiTags('recipes')
@Access('public')
@Controller()
export class TranslationController {
  constructor(private readonly translations: TranslationService) {}

  @Get('recipes/:id/translation')
  @UseGuards(RateLimitGuard)
  @RateLimit(TRANSLATION_RATE_LIMIT)
  @ApiOperation({ summary: 'Vietnamese text of one recipe (translated now when needed; pending when it takes long)' })
  @ApiOkResponse({ type: RecipeTranslationDto })
  @ApiNotFoundResponse({ description: 'Recipe not found.' })
  async one(@Param('id', new PositiveIntPipe()) id: number, @Query() query: TranslationQueryDto): Promise<RecipeTranslationDto> {
    return toDto(id, await this.translations.forRecipe(id, query.lang ?? 'vi'));
  }

  @Get('recipe-translations')
  @UseGuards(RateLimitGuard)
  @RateLimit(TRANSLATION_RATE_LIMIT)
  @ApiOperation({ summary: 'Vietnamese text of several recipes (stored ones now, others translated in the background)' })
  @ApiOkResponse({ type: RecipeTranslationListDto })
  @ApiBadRequestResponse({ description: 'ids or lang is invalid.' })
  async many(@Query() query: TranslationListQueryDto): Promise<RecipeTranslationListDto> {
    const states = await this.translations.forRecipes(query.ids, query.lang ?? 'vi');
    return { items: [...states].map(([id, state]) => toDto(id, state)) };
  }
}
