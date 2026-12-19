import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation,
  ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { PlanFeedbackDto, PlanFeedbackResultDto, SetPlanFeedbackDto } from './dto/plan-feedback.dto';
import { PlanFeedbackService } from './plan-feedback.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('meal-plans')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database unavailable.' })
@ApiNotFoundResponse({ description: 'Meal plan not found.' })
@Access('user')
@Controller('meal-plans/:id/feedback')
export class PlanFeedbackController {
  constructor(private readonly feedback: PlanFeedbackService) {}

  @Get()
  @ApiOperation({ summary: 'Your feedback on one of your plans (accounts only, ch.134)' })
  @ApiOkResponse({ type: PlanFeedbackResultDto })
  async get(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<PlanFeedbackResultDto> {
    return { feedback: await this.feedback.get(user.id, id) };
  }

  @Put()
  @ApiOperation({
    summary: 'Say whether a plan suited you (accounts only, ch.134)',
    description: 'Only counted for the administrators; it does not change recommendations or later plans.',
  })
  @ApiOkResponse({ type: PlanFeedbackDto })
  @ApiBadRequestResponse({ description: 'Unknown reason, or feedback_reasons_not_allowed: reasons with satisfied = true.' })
  set(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: SetPlanFeedbackDto,
  ): Promise<PlanFeedbackDto> {
    return this.feedback.set(user.id, id, input);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove your feedback on a plan (ch.134)' })
  @ApiNoContentResponse({ description: 'Feedback removed (or there was none).' })
  async remove(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<void> {
    await this.feedback.remove(user.id, id);
  }
}
