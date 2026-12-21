import { Controller, Get } from '@nestjs/common';
import {
  ApiBearerAuth, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { MySubscriptionDto, PlansOverviewDto } from './dto/subscription.dto';
import { SubscriptionsService } from './subscriptions.service';

@ApiTags('subscription')
@ApiServiceUnavailableResponse({ description: 'Database unavailable.' })
@Controller()
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}

  @Get('service-plans')
  @Access('public')
  @ApiOperation({ summary: 'Free and Premium: the monthly plans on Free and the Premium prices (ch.136)' })
  @ApiOkResponse({ type: PlansOverviewDto })
  plans(): Promise<PlansOverviewDto> {
    return this.subscriptions.plans();
  }

  @Get('subscription')
  @Access('user')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  @ApiOperation({ summary: 'Your tier, meal plans made this month and Premium periods (accounts only, ch.136)' })
  @ApiOkResponse({ type: MySubscriptionDto })
  mine(@CurrentUser() user: AuthenticatedUser): Promise<MySubscriptionDto> {
    return this.subscriptions.mine(user.id);
  }
}
