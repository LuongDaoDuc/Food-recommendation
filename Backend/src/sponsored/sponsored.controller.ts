import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put, Res, StreamableFile, UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiBearerAuth, ApiConflictResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse,
  ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import {
  SponsoredEventDto, SponsoredOffersDto, SponsoredPlanDto, SponsoredSettingsDto, UpdateSponsoredSettingsDto,
} from './dto/sponsored.dto';
import { SponsoredService } from './sponsored.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Team choices: a plan page asks once; views are counted once per page in the web. */
const SPONSORED_RATE_LIMITS = {
  plan: { name: 'sponsored.plan', limit: 30, windowMs: 60_000 },
  event: { name: 'sponsored.event', limit: 60, windowMs: 60_000 },
} as const;

@ApiTags('sponsored')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database unavailable.' })
@Controller('sponsored')
export class SponsoredController {
  constructor(private readonly sponsored: SponsoredService) {}

  @Get('settings')
  @Access('user')
  @ApiOperation({ summary: 'Whether sponsored suggestions are on (on by default for Free since ch.157) and your tier (ch.138)' })
  @ApiOkResponse({ type: SponsoredSettingsDto })
  settings(@CurrentUser() user: AuthenticatedUser): Promise<SponsoredSettingsDto> {
    return this.sponsored.settings(user.id);
  }

  @Put('settings')
  @Access('user')
  @ApiOperation({ summary: 'Turn sponsored suggestions on or off' })
  @ApiOkResponse({ type: SponsoredSettingsDto })
  updateSettings(@CurrentUser() user: AuthenticatedUser, @Body() input: UpdateSponsoredSettingsDto): Promise<SponsoredSettingsDto> {
    return this.sponsored.updateSettings(user.id, input.enabled);
  }

  @Get('meal-plans/:id')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(SPONSORED_RATE_LIMITS.plan)
  @ApiOperation({
    summary: 'Up to three sponsored products for a meal plan: Free accounts unless turned off; never for Premium',
    description: 'Allergies, excluded ingredients, health conditions and upper limits are checked first; money never changes the order.',
  })
  @ApiOkResponse({ type: SponsoredPlanDto })
  @ApiNotFoundResponse({ description: 'meal_plan_not_found' })
  forPlan(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<SponsoredPlanDto> {
    return this.sponsored.forPlan(user.id, id);
  }

  @Get('offers')
  @Access('user')
  @ApiOperation({ summary: 'Offers from sponsors: Premium accounts, filtered by the current profile (ch.138)' })
  @ApiOkResponse({ type: SponsoredOffersDto })
  offers(@CurrentUser() user: AuthenticatedUser): Promise<SponsoredOffersDto> {
    return this.sponsored.offersPage(user.id);
  }

  @Get('images/:id')
  @Access('public')
  @ApiOperation({
    summary: 'A picture of a sponsored product or campaign (ch.142). Public: an <img> sends no token; pictures never change.',
  })
  @ApiOkResponse({ description: 'image/jpeg, image/png or image/webp' })
  @ApiNotFoundResponse({ description: 'sponsor_image_not_found' })
  async image(@Param('id', uuidPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    const image = await this.sponsored.image(id);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(image.bytes, { type: image.contentType, length: image.bytes.length });
  }

  @Post('events')
  @Access('user')
  @UseGuards(RateLimitGuard)
  @RateLimit(SPONSORED_RATE_LIMITS.event)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Count a view or a click of a sponsored product (counts only, nothing about you)' })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ description: 'sponsored_not_enabled, sponsored_placement_not_allowed' })
  @ApiConflictResponse({ description: 'sponsored_offer_not_running' })
  async record(@CurrentUser() user: AuthenticatedUser, @Body() input: SponsoredEventDto): Promise<void> {
    await this.sponsored.record(user.id, input);
  }
}
