import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { ML_RATE_LIMITS, RateLimit, RateLimitGuard } from '../common/rate-limit';
import { OverviewDto, OverviewNutrientsDto, OverviewQueryDto } from './dto/overview.dto';
import { OverviewService } from './overview.service';

@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database or recommendation service unavailable.' })
@Access('user')
@Controller('me/overview')
export class OverviewController {
  constructor(private readonly overviews: OverviewService) {}

  @Get()
  @ApiOperation({ summary: "Today's planned meals and what is left to set up (ch.126)" })
  @ApiOkResponse({ type: OverviewDto })
  overview(@CurrentUser() user: AuthenticatedUser, @Query() query: OverviewQueryDto): Promise<OverviewDto> {
    return this.overviews.overview(user.id, query.timeZone);
  }

  @Get('nutrients')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.similar)
  @ApiOperation({ summary: 'Vitamins and minerals the latest plans are often below the daily need of (ch.126)' })
  @ApiOkResponse({ type: OverviewNutrientsDto })
  nutrients(@CurrentUser() user: AuthenticatedUser): Promise<OverviewNutrientsDto> {
    return this.overviews.nutrients(user.id);
  }
}
