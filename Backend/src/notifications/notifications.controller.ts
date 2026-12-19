import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { PageQueryDto } from '../recipe-reports/dto/recipe-report.dto';
import { MarkReadDto, NotificationListDto, UnreadCountDto } from './dto/notification.dto';
import { NotificationsService } from './notifications.service';

/** Ch.133 (U4): in-web notices; accounts only (guests see outcomes on /reports and get support answers by e-mail). */
@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@Access('user')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'Your notices, newest first, and the announcements shown now' })
  @ApiOkResponse({ type: NotificationListDto })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: PageQueryDto): Promise<NotificationListDto> {
    return this.notifications.list(user.id, query);
  }

  @Get('unread')
  @ApiOperation({ summary: 'How many notices and announcements are unread (for the bell)' })
  @ApiOkResponse({ type: UnreadCountDto })
  async unread(@CurrentUser() user: AuthenticatedUser): Promise<UnreadCountDto> {
    return { unread: await this.notifications.unread(user.id) };
  }

  @Post('read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark notices and announcements as read (unknown ids are ignored)' })
  @ApiOkResponse({ type: UnreadCountDto })
  async markRead(@CurrentUser() user: AuthenticatedUser, @Body() input: MarkReadDto): Promise<UnreadCountDto> {
    return { unread: await this.notifications.markRead(user.id, input) };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark everything as read' })
  @ApiOkResponse({ type: UnreadCountDto })
  async markAllRead(@CurrentUser() user: AuthenticatedUser): Promise<UnreadCountDto> {
    return { unread: await this.notifications.markAllRead(user.id) };
  }
}
