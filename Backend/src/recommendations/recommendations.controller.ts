import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { ML_RATE_LIMITS, RateLimit, RateLimitGuard } from '../common/rate-limit';
import {
  GuestRecommendationDto,
  RecommendationListDto,
  RecommendationQueryDto,
} from './dto/recommendation.dto';
import { RecommendationsService } from './recommendations.service';

@ApiTags('recommendations')
@ApiServiceUnavailableResponse({ description: 'Recommendation service unavailable.' })
@UseGuards(RateLimitGuard)
@Controller('recommendations')
export class RecommendationsController {
  constructor(private readonly recommendationsService: RecommendationsService) {}

  @Get()
  @RateLimit(ML_RATE_LIMITS.recommend)
  @Access('user')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Personalized recipes (hybrid when the user has liked recipes, otherwise profile-based)',
  })
  @ApiOkResponse({ type: RecommendationListDto })
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  forUser(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: RecommendationQueryDto,
  ): Promise<RecommendationListDto> {
    return this.recommendationsService.forUser(user.id, query);
  }

  @Post('guest')
  @RateLimit(ML_RATE_LIMITS.recommend)
  @Access('guest', 'user')
  @ApiSecurity('guest')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Recommendations from preferences sent in the request (guest trial or account; nothing stored)',
  })
  @ApiOkResponse({ type: RecommendationListDto })
  forGuest(@Body() input: GuestRecommendationDto): Promise<RecommendationListDto> {
    return this.recommendationsService.forGuest(input);
  }
}
