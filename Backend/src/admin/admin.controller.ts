import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser, RequireStepUp } from '../auth/access';
import { ML_RATE_LIMITS, RateLimit, RateLimitGuard } from '../common/rate-limit';
import { MlClientService } from '../ml/ml-client.service';
import { AdminEmailService } from './admin-email.service';
import { AdminHealthService } from './admin-health.service';
import { AdminService } from './admin.service';
import {
  AdminMlStatusDto,
  AdminReasonDto,
  AdminStatsDto,
  AdminUserDto,
  AdminUserListDto,
  AuditEventListDto,
  AuditQueryDto,
  EmailOutboxListDto,
  EmailOutboxQueryDto,
  EmailOutboxSummaryDto,
  EmailResendResultDto,
  ListUsersQueryDto,
  UpdateUserRoleDto,
  UpdateUserStatusDto,
} from './dto/admin.dto';
import { AdminHealthViewDto, HealthOverviewDto, PlanNutrientsOverviewDto } from './dto/admin-health.dto';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

@ApiTags('admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
@ApiForbiddenResponse({
  description: 'admin_required; health_not_shared; step_up_required on changes (POST /auth/step-up at most 5 minutes earlier).',
})
@Access('admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly adminEmail: AdminEmailService,
    private readonly mlClient: MlClientService,
    private readonly adminHealth: AdminHealthService,
  ) {}

  @Get('stats')
  @ApiOperation({ summary: 'Aggregate counts (users, sessions, plans, ratings, audit events)' })
  @ApiOkResponse({ type: AdminStatsDto })
  stats(): Promise<AdminStatsDto> {
    return this.adminService.stats();
  }

  @Get('ml-status')
  @ApiOperation({ summary: 'State of the recommendation (ML) service; /health/ready covers PostgreSQL only' })
  @ApiOkResponse({ type: AdminMlStatusDto })
  async mlStatus(): Promise<AdminMlStatusDto> {
    return { ...(await this.mlClient.status()), checkedAt: new Date().toISOString() };
  }

  @Get('health-overview')
  @ApiOperation({ summary: 'BMI groups and health conditions of all accounts, as counts; small groups are hidden (ch.130)' })
  @ApiOkResponse({ type: HealthOverviewDto })
  healthOverview(): Promise<HealthOverviewDto> {
    return this.adminHealth.overview();
  }

  @Get('health-overview/nutrients')
  @UseGuards(RateLimitGuard)
  @RateLimit(ML_RATE_LIMITS.similar)
  @ApiOperation({ summary: 'Vitamins and minerals the latest plans of all accounts are often below the need of (ch.130)' })
  @ApiOkResponse({ type: PlanNutrientsOverviewDto })
  @ApiServiceUnavailableResponse({ description: 'The recommendation service has the estimates.' })
  planNutrients(): Promise<PlanNutrientsOverviewDto> {
    return this.adminHealth.planNutrients();
  }

  @Get('users')
  @ApiOperation({ summary: 'List accounts (account fields only; no profile or health data)' })
  @ApiOkResponse({ type: AdminUserListDto })
  listUsers(@Query() query: ListUsersQueryDto): Promise<AdminUserListDto> {
    return this.adminService.listUsers(query);
  }

  @Get('users/:id')
  @ApiOperation({ summary: 'One account' })
  @ApiOkResponse({ type: AdminUserDto })
  @ApiNotFoundResponse({ description: 'User not found.' })
  getUser(@Param('id', uuidPipe) id: string): Promise<AdminUserDto> {
    return this.adminService.getUser(id);
  }

  @Patch('users/:id/status')
  @RequireStepUp()
  @ApiOperation({ summary: 'Disable (ends all sessions at once) or re-enable an account' })
  @ApiOkResponse({ type: AdminUserDto })
  @ApiConflictResponse({ description: 'Own account, or the last admin who can sign in.' })
  setStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: UpdateUserStatusDto,
  ): Promise<AdminUserDto> {
    return this.adminService.setStatus(actor.id, id, input.isActive, input.reason);
  }

  @Patch('users/:id/role')
  @RequireStepUp()
  @ApiOperation({ summary: 'Change the role (the user must sign in again)' })
  @ApiOkResponse({ type: AdminUserDto })
  @ApiConflictResponse({
    description: 'Own admin role, the last admin who can sign in, or admin_ineligible (disabled or unverified account).',
  })
  setRole(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: UpdateUserRoleDto,
  ): Promise<AdminUserDto> {
    return this.adminService.setRole(actor.id, id, input.role, input.reason);
  }

  @Post('users/:id/unlock')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Clear the temporary lock after wrong passwords' })
  @ApiOkResponse({ type: AdminUserDto })
  unlock(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminReasonDto,
  ): Promise<AdminUserDto> {
    return this.adminService.unlock(actor.id, id, input.reason);
  }

  @Post('users/:id/revoke-sessions')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Sign the user out on every device' })
  @ApiOkResponse({ type: AdminUserDto })
  revokeSessions(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminReasonDto,
  ): Promise<AdminUserDto> {
    return this.adminService.revokeSessions(actor.id, id, input.reason);
  }

  @Post('users/:id/health-view')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'View the health data of a person who agreed to it; the view and the reason are shown to them (ch.130)',
  })
  @ApiOkResponse({ type: AdminHealthViewDto })
  @ApiNotFoundResponse({ description: 'User not found.' })
  viewHealth(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminReasonDto,
  ): Promise<AdminHealthViewDto> {
    return this.adminHealth.view(actor.id, id, input.reason);
  }

  @Get('email-outbox/summary')
  @ApiOperation({ summary: 'E-mail outbox counts per status and the most frequent dead_letter error codes' })
  @ApiOkResponse({ type: EmailOutboxSummaryDto })
  emailOutboxSummary(): Promise<EmailOutboxSummaryDto> {
    return this.adminEmail.summary();
  }

  @Get('email-outbox')
  @ApiOperation({ summary: 'E-mail outbox messages (delivery metadata only; never the payload or token)' })
  @ApiOkResponse({ type: EmailOutboxListDto })
  emailOutbox(@Query() query: EmailOutboxQueryDto): Promise<EmailOutboxListDto> {
    return this.adminEmail.list(query);
  }

  @Post('email-outbox/:id/resend')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Issue a NEW link for a dead_letter/expired message (the old payload is purged and cannot be re-sent)',
  })
  @ApiOkResponse({ type: EmailResendResultDto })
  @ApiNotFoundResponse({ description: 'outbox_not_found' })
  @ApiConflictResponse({ description: 'outbox_not_resendable, outbox_superseded or outbox_recipient_ineligible.' })
  @ApiServiceUnavailableResponse({ description: 'email_delivery_unavailable (EMAIL_DELIVERY=disabled).' })
  resendEmail(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminReasonDto,
  ): Promise<EmailResendResultDto> {
    return this.adminEmail.resend(actor.id, id, input.reason);
  }

  @Get('audit-events')
  @ApiOperation({ summary: 'Audit events, newest first (filter by user or event type prefix)' })
  @ApiOkResponse({ type: AuditEventListDto })
  auditEvents(@Query() query: AuditQueryDto): Promise<AuditEventListDto> {
    return this.adminService.auditEvents(query);
  }
}
