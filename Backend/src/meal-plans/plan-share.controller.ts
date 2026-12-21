import { Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth, ApiCreatedResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation,
  ApiServiceUnavailableResponse, ApiTags, ApiTooManyRequestsResponse, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { MealPlanDto, MealPlanPhotosDto } from './dto/meal-plan.dto';
import { PlanShareDto } from './dto/plan-share.dto';
import { SHARED_PLAN_RATE_LIMIT } from './plan-share';
import { PlanShareService } from './plan-share.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('meal-plans')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database unavailable.' })
@ApiNotFoundResponse({ description: 'Meal plan not found.' })
@Access('user')
@Controller('meal-plans/:id/share')
export class PlanShareController {
  constructor(private readonly shares: PlanShareService) {}

  @Get()
  @ApiOperation({ summary: 'Whether one of your plans has a share link (accounts only, ch.150)' })
  @ApiOkResponse({ type: PlanShareDto })
  get(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<PlanShareDto> {
    return this.shares.get(user.id, id);
  }

  @Post()
  @ApiOperation({
    summary: 'Make a read-only link to one of your plans (ch.150)',
    description: 'Works for 30 days. A new link replaces the old one. The link shows dishes, calories and '
      + 'nutrients, never your body measurements, health conditions, blood type or note.',
  })
  @ApiCreatedResponse({ type: PlanShareDto })
  create(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<PlanShareDto> {
    return this.shares.create(user.id, id);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Stop sharing a plan; the link stops working at once (ch.150)' })
  @ApiNoContentResponse({ description: 'Link removed (or there was none).' })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<void> {
    await this.shares.remove(user.id, id);
  }
}

@ApiTags('meal-plans')
@ApiServiceUnavailableResponse({ description: 'Database or recommendation service unavailable.' })
@ApiNotFoundResponse({ description: 'share_link_not_found: unknown, expired or stopped link.' })
@ApiTooManyRequestsResponse({ description: 'Too many requests from this address.' })
@Access('public')
@UseGuards(RateLimitGuard)
@RateLimit(SHARED_PLAN_RATE_LIMIT)
@Controller('shared-plans/:token')
export class SharedPlanController {
  constructor(private readonly shares: PlanShareService) {}

  @Get()
  @ApiOperation({ summary: 'Read a shared meal plan, without signing in (ch.150)' })
  @ApiOkResponse({ type: MealPlanDto })
  plan(@Param('token') token: string): Promise<MealPlanDto> {
    return this.shares.readPlan(token);
  }

  @Get('photos')
  @ApiOperation({ summary: 'Photos and vitamins of a shared meal plan (ch.150)' })
  @ApiOkResponse({ type: MealPlanPhotosDto })
  photos(@Param('token') token: string): Promise<MealPlanPhotosDto> {
    return this.shares.readPhotos(token);
  }
}
