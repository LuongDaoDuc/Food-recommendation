import { Body, Controller, ForbiddenException, Get, Put } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBearerAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse,
  ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { EmailPreferencesDto, SetEmailPreferencesDto } from './dto/email-preferences.dto';
import { PlanReminderService } from './plan-reminder.service';

/** Ch.151 (U9): e-mails an account chose; Admin accounts have no meal plans, so no reminders. */
@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@ApiServiceUnavailableResponse({ description: 'Database unavailable.' })
@Access('user')
@Controller('notifications/email-preferences')
export class EmailPreferencesController {
  constructor(private readonly reminders: PlanReminderService) {}

  @Get()
  @ApiOperation({ summary: 'Which e-mails you get besides sign-in e-mails (ch.151)' })
  @ApiOkResponse({ type: EmailPreferencesDto })
  get(@CurrentUser() user: AuthenticatedUser): Promise<EmailPreferencesDto> {
    return this.reminders.get(user.id);
  }

  @Put()
  @ApiOperation({
    summary: 'Turn the meal plan reminder e-mail on or off (ch.151)',
    description: 'Sent once, from 08:00 on the last day of a meal plan when no plan covers the next day and a plan can be made (ch.158). It names no dish or health detail.',
  })
  @ApiOkResponse({ type: EmailPreferencesDto })
  @ApiBadRequestResponse({ description: 'planReminder must be a boolean and language en or vi.' })
  @ApiForbiddenResponse({ description: 'admin_no_meal_plans: Admin accounts get no reminders.' })
  set(@CurrentUser() user: AuthenticatedUser, @Body() input: SetEmailPreferencesDto): Promise<EmailPreferencesDto> {
    if (user.role === 'admin') {
      throw new ForbiddenException({ code: 'admin_no_meal_plans', message: 'Administrator accounts have no meal plans to be reminded of.' });
    }
    return this.reminders.set(user.id, input);
  }
}
