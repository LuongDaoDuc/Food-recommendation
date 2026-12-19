import { Body, Controller, Delete, Get, Header, HttpCode, HttpStatus, Put, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth, ApiConflictResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiTags,
  ApiTooManyRequestsResponse, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { DataExportService } from './data-export.service';
import { GrantHealthSharingDto, HealthSharingDto, HealthViewListDto, HealthViewsQueryDto } from './dto/privacy.dto';
import { HealthSharingService } from './health-sharing.service';

/** Ch.130: what a person decides and can get back about their own data; accounts only. */
@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@Access('user')
@Controller('me')
export class PrivacyController {
  constructor(
    private readonly sharing: HealthSharingService,
    private readonly exporter: DataExportService,
  ) {}

  @Get('health-sharing')
  @ApiOperation({ summary: 'Whether administrators may view my health data (off by default)' })
  @ApiOkResponse({ type: HealthSharingDto })
  get(@CurrentUser() user: AuthenticatedUser): Promise<HealthSharingDto> {
    return this.sharing.get(user.id);
  }

  @Put('health-sharing')
  @ApiOperation({ summary: 'Agree that administrators may view my health data' })
  @ApiOkResponse({ type: HealthSharingDto })
  @ApiConflictResponse({ description: 'consent_text_changed: another text was shown than the current one.' })
  grant(@CurrentUser() user: AuthenticatedUser, @Body() input: GrantHealthSharingDto): Promise<HealthSharingDto> {
    return this.sharing.grant(user.id, input.textVersion);
  }

  @Delete('health-sharing')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Withdraw the consent; works at once, also when there is none' })
  @ApiNoContentResponse({ description: 'Administrators can no longer view the health data.' })
  async withdraw(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.sharing.withdraw(user.id);
  }

  @Get('health-sharing/views')
  @ApiOperation({ summary: 'Which administrators viewed my health data, when and why; newest first' })
  @ApiOkResponse({ type: HealthViewListDto })
  views(@CurrentUser() user: AuthenticatedUser, @Query() query: HealthViewsQueryDto): Promise<HealthViewListDto> {
    return this.sharing.views(user.id, query);
  }

  @Get('data-export')
  @UseGuards(RateLimitGuard)
  @RateLimit({ name: 'me.data_export', limit: 10, ipLimit: 60, windowMs: 60 * 60_000 })
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Everything stored about my account, as JSON (no password or token)' })
  @ApiOkResponse({ description: 'One JSON document; see EXPORTED_MODELS for its parts.' })
  @ApiTooManyRequestsResponse({ description: 'At most 10 files an hour.' })
  export(@CurrentUser() user: AuthenticatedUser): Promise<Record<string, unknown>> {
    return this.exporter.export(user.id);
  }
}
