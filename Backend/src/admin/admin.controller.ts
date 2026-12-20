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
import { AdminActivityService } from './admin-activity.service';
import { AdminFeedbackService } from './admin-feedback.service';
import { ActivityOverviewDto, ActivityQueryDto } from './dto/admin-activity.dto';
import { PlanFeedbackOverviewDto } from './dto/admin-feedback.dto';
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
import { PositiveIntPipe } from '../common/positive-int.pipe';
import {
  AdminRecipeReportDto,
  AdminRecipeReportListDto,
  AdminReportQueryDto,
  HiddenRecipeListDto,
  PageQueryDto,
  RecipeReasonDto,
  ResolveRecipeReportDto,
} from '../recipe-reports/dto/recipe-report.dto';
import { RecipeReportsService } from '../recipe-reports/recipe-reports.service';
import {
  AdminSupportCloseDto,
  AdminSupportListDto,
  AdminSupportQueryDto,
  AdminSupportReplyDto,
  AdminSupportTicketDto,
} from '../support/dto/support.dto';
import { SupportService } from '../support/support.service';
import {
  AdminAnnouncementDto,
  AdminAnnouncementListDto,
  PublishAnnouncementDto,
  WithdrawAnnouncementDto,
} from '../notifications/dto/notification.dto';
import { NotificationsService } from '../notifications/notifications.service';
import {
  AdminServicePlanListDto,
  CreateDiscountCodeDto,
  DisableDiscountCodeDto,
  DiscountCodeDto,
  DiscountCodeListDto,
  UpdateServicePlanDto,
} from '../subscriptions/dto/subscription.dto';
import { AdminPlansService } from '../subscriptions/admin-plans.service';
import { AdminPaymentsService } from '../payments/admin-payments.service';
import { AdminSponsoredService } from '../sponsored/admin-sponsored.service';
import {
  AdminCampaignListDto, AdminSponsoredProductListDto, AdminSponsorListDto, CreateCampaignDto, CreateSponsorDto,
  CreateSponsoredProductDto, ReasonDto, SponsorStatsDto, SponsorStatsQueryDto, UpdateActiveDto,
} from '../sponsored/dto/sponsored.dto';
import {
  AdminPaymentDto, AdminPaymentListDto, AdminPaymentQueryDto, RefundPaymentDto, RevenueDto, RevenueQueryDto,
} from '../payments/dto/payment.dto';

const uuidPipe = new ParseUUIDPipe({ version: '4' });
const recipeIdPipe = new PositiveIntPipe();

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
    private readonly recipeReports: RecipeReportsService,
    private readonly support: SupportService,
    private readonly notifications: NotificationsService,
    private readonly adminFeedback: AdminFeedbackService,
    private readonly adminActivity: AdminActivityService,
    private readonly adminPlans: AdminPlansService,
    private readonly adminSponsored: AdminSponsoredService,
    private readonly adminPayments: AdminPaymentsService,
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

  @Get('plan-feedback')
  @ApiOperation({ summary: 'What accounts think of their meal plans, as counts; counts from few accounts are hidden (ch.134)' })
  @ApiOkResponse({ type: PlanFeedbackOverviewDto })
  planFeedback(): Promise<PlanFeedbackOverviewDto> {
    return this.adminFeedback.overview();
  }

  @Get('activity')
  @ApiOperation({ summary: 'Counts per day: new accounts, returning accounts, plans, guest sessions and guest plans (ch.135)' })
  @ApiOkResponse({ type: ActivityOverviewDto })
  activity(@Query() query: ActivityQueryDto): Promise<ActivityOverviewDto> {
    return this.adminActivity.overview(query.days);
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

  @Get('recipe-reports')
  @ApiOperation({ summary: 'Reported problems with recipes (ch.131); open ones oldest first' })
  @ApiOkResponse({ type: AdminRecipeReportListDto })
  recipeReportList(@Query() query: AdminReportQueryDto): Promise<AdminRecipeReportListDto> {
    return this.recipeReports.adminList(query);
  }

  @Post('recipe-reports/:id/resolve')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resolve or dismiss a report, optionally hiding the recipe (the recipe data is never edited)',
  })
  @ApiOkResponse({ type: AdminRecipeReportDto })
  @ApiNotFoundResponse({ description: 'report_not_found' })
  @ApiConflictResponse({ description: 'report_closed, report_hide_needs_resolved or hidden_recipes_full.' })
  resolveRecipeReport(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: ResolveRecipeReportDto,
  ): Promise<AdminRecipeReportDto> {
    return this.recipeReports.resolve(actor.id, id, input);
  }

  @Get('hidden-recipes')
  @ApiOperation({ summary: 'Recipes hidden from search, recommendations, new plans and swaps (ch.131)' })
  @ApiOkResponse({ type: HiddenRecipeListDto })
  hiddenRecipes(@Query() query: PageQueryDto): Promise<HiddenRecipeListDto> {
    return this.recipeReports.listHidden(query);
  }

  @Post('hidden-recipes/:recipeId')
  @RequireStepUp()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Hide a recipe; saved meal plans keep it with a note' })
  @ApiNotFoundResponse({ description: 'recipe_not_found' })
  @ApiConflictResponse({ description: 'recipe_already_hidden or hidden_recipes_full.' })
  async hideRecipe(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('recipeId', recipeIdPipe) recipeId: number,
    @Body() input: RecipeReasonDto,
  ): Promise<void> {
    await this.recipeReports.hide(actor.id, recipeId, input.reason);
  }

  @Post('hidden-recipes/:recipeId/unhide')
  @RequireStepUp()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Show a hidden recipe again (reports stay closed)' })
  @ApiNotFoundResponse({ description: 'recipe_not_hidden' })
  async unhideRecipe(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('recipeId', recipeIdPipe) recipeId: number,
    @Body() input: RecipeReasonDto,
  ): Promise<void> {
    await this.recipeReports.unhide(actor.id, recipeId, input.reason);
  }

  @Get('support')
  @ApiOperation({ summary: 'Support questions (ch.132); waiting ones oldest first. Never who asked.' })
  @ApiOkResponse({ type: AdminSupportListDto })
  supportList(@Query() query: AdminSupportQueryDto): Promise<AdminSupportListDto> {
    return this.support.adminList(query);
  }

  @Get('support/:id')
  @ApiOperation({ summary: 'One support question with its messages' })
  @ApiOkResponse({ type: AdminSupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  supportTicket(@Param('id', uuidPipe) id: string): Promise<AdminSupportTicketDto> {
    return this.support.adminGet(id);
  }

  @Post('support/:id/reply')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Answer a question: accounts read it on the web; a guest gets it by email and the question closes',
  })
  @ApiOkResponse({ type: AdminSupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  @ApiConflictResponse({ description: 'support_ticket_closed' })
  supportReply(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminSupportReplyDto,
  ): Promise<AdminSupportTicketDto> {
    return this.support.adminReply(actor.id, id, input);
  }

  @Post('support/:id/close')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close a question without an answer (a guest’s email address is deleted)' })
  @ApiOkResponse({ type: AdminSupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  @ApiConflictResponse({ description: 'support_ticket_closed' })
  supportClose(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: AdminSupportCloseDto,
  ): Promise<AdminSupportTicketDto> {
    return this.support.adminClose(actor.id, id, input);
  }

  @Get('announcements')
  @ApiOperation({ summary: 'Announcements to every account (ch.133), newest first' })
  @ApiOkResponse({ type: AdminAnnouncementListDto })
  announcementList(@Query() query: PageQueryDto): Promise<AdminAnnouncementListDto> {
    return this.notifications.adminList(query);
  }

  @Post('announcements')
  @RequireStepUp()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Publish an announcement in English and Vietnamese, shown to every account for 1–30 days' })
  @ApiOkResponse({ type: AdminAnnouncementDto })
  @ApiConflictResponse({ description: 'too_many_announcements' })
  publishAnnouncement(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() input: PublishAnnouncementDto,
  ): Promise<AdminAnnouncementDto> {
    return this.notifications.publish(actor.id, input);
  }

  @Post('announcements/:id/withdraw')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop showing an announcement' })
  @ApiOkResponse({ type: AdminAnnouncementDto })
  @ApiNotFoundResponse({ description: 'announcement_not_found' })
  @ApiConflictResponse({ description: 'announcement_not_active' })
  withdrawAnnouncement(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: WithdrawAnnouncementDto,
  ): Promise<AdminAnnouncementDto> {
    return this.notifications.withdraw(actor.id, id, input.reason);
  }

  // ------------------------------------------------------------ ch.136: plans and discount codes (A8 part 1)
  @Get('service-plans')
  @ApiOperation({ summary: 'Premium plans, prices and active Premium accounts per plan (ch.136)' })
  @ApiOkResponse({ type: AdminServicePlanListDto })
  servicePlans(): Promise<AdminServicePlanListDto> {
    return this.adminPlans.plans();
  }

  @Patch('service-plans/:code')
  @RequireStepUp()
  @ApiOperation({ summary: 'Change the price of a Premium plan or take it off sale; periods already bought keep their price' })
  @ApiOkResponse({ type: AdminServicePlanListDto })
  @ApiNotFoundResponse({ description: 'service_plan_not_found' })
  updateServicePlan(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('code') code: string,
    @Body() input: UpdateServicePlanDto,
  ): Promise<AdminServicePlanListDto> {
    return this.adminPlans.updatePlan(actor.id, code, input);
  }

  @Get('discount-codes')
  @ApiOperation({ summary: 'Discount codes for Premium, newest first (ch.136)' })
  @ApiOkResponse({ type: DiscountCodeListDto })
  discountCodes(@Query() query: PageQueryDto): Promise<DiscountCodeListDto> {
    return this.adminPlans.discountCodes(query);
  }

  @Post('discount-codes')
  @RequireStepUp()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a discount code: 1-90 %, optional number of uses and days' })
  @ApiOkResponse({ type: DiscountCodeDto })
  @ApiConflictResponse({ description: 'discount_code_exists' })
  createDiscountCode(@CurrentUser() actor: AuthenticatedUser, @Body() input: CreateDiscountCodeDto): Promise<DiscountCodeDto> {
    return this.adminPlans.createDiscountCode(actor.id, input);
  }

  @Post('discount-codes/:id/disable')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop a discount code' })
  @ApiOkResponse({ type: DiscountCodeDto })
  @ApiNotFoundResponse({ description: 'discount_code_not_found' })
  @ApiConflictResponse({ description: 'discount_code_not_active' })
  disableDiscountCode(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: DisableDiscountCodeDto,
  ): Promise<DiscountCodeDto> {
    return this.adminPlans.disableDiscountCode(actor.id, id, input.reason);
  }

  // ------------------------------------------------------------ ch.137: transactions, refunds, revenue (A8 part 2)
  @Get('payments')
  @ApiOperation({ summary: 'Payments for Premium through VNPay, newest first, optionally by status (ch.137)' })
  @ApiOkResponse({ type: AdminPaymentListDto })
  payments(@Query() query: AdminPaymentQueryDto): Promise<AdminPaymentListDto> {
    return this.adminPayments.list(query);
  }

  @Post('payments/:id/refund')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Refund a paid payment in full through VNPay; the Premium period it bought ends now' })
  @ApiOkResponse({ type: AdminPaymentDto })
  @ApiNotFoundResponse({ description: 'payment_not_found' })
  @ApiConflictResponse({ description: 'payment_not_refundable' })
  refundPayment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: RefundPaymentDto,
  ): Promise<AdminPaymentDto> {
    return this.adminPayments.refund(actor.id, id, input.reason);
  }

  @Get('revenue')
  @ApiOperation({ summary: 'Revenue of the last N days: paid, refunded, net, discounts, by plan and by day (ch.137)' })
  @ApiOkResponse({ type: RevenueDto })
  revenue(@Query() query: RevenueQueryDto): Promise<RevenueDto> {
    return this.adminPayments.revenue(query.days ?? 30);
  }

  // ------------------------------------------------------------ ch.138: sponsors, products, campaigns, statistics (A7)
  @Get('sponsors')
  @ApiOperation({ summary: 'Sponsors (sample data is marked) (ch.138)' })
  @ApiOkResponse({ type: AdminSponsorListDto })
  sponsors(): Promise<AdminSponsorListDto> {
    return this.adminSponsored.sponsors();
  }

  @Post('sponsors')
  @RequireStepUp()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a sponsor' })
  @ApiOkResponse({ type: AdminSponsorListDto })
  createSponsor(@CurrentUser() actor: AuthenticatedUser, @Body() input: CreateSponsorDto): Promise<AdminSponsorListDto> {
    return this.adminSponsored.createSponsor(actor.id, input);
  }

  @Patch('sponsors/:id')
  @RequireStepUp()
  @ApiOperation({ summary: 'Turn a sponsor on or off; its products are not suggested while it is off' })
  @ApiOkResponse({ type: AdminSponsorListDto })
  @ApiNotFoundResponse({ description: 'sponsor_not_found' })
  updateSponsor(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: UpdateActiveDto,
  ): Promise<AdminSponsorListDto> {
    return this.adminSponsored.updateSponsor(actor.id, id, input);
  }

  @Get('sponsored-products')
  @ApiOperation({ summary: 'Sponsored products with their amounts, and the USDA side foods a food may use (ch.138)' })
  @ApiOkResponse({ type: AdminSponsoredProductListDto })
  sponsoredProducts(): Promise<AdminSponsoredProductListDto> {
    return this.adminSponsored.products();
  }

  @Post('sponsored-products')
  @RequireStepUp()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a product: a food from a USDA side food, or a supplement with amounts per dose (no vitamin K)' })
  @ApiOkResponse({ type: AdminSponsoredProductListDto })
  @ApiNotFoundResponse({ description: 'sponsor_not_found' })
  createSponsoredProduct(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() input: CreateSponsoredProductDto,
  ): Promise<AdminSponsoredProductListDto> {
    return this.adminSponsored.createProduct(actor.id, input);
  }

  @Patch('sponsored-products/:id')
  @RequireStepUp()
  @ApiOperation({ summary: 'Turn a product on or off' })
  @ApiOkResponse({ type: AdminSponsoredProductListDto })
  @ApiNotFoundResponse({ description: 'sponsored_product_not_found' })
  updateSponsoredProduct(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: UpdateActiveDto,
  ): Promise<AdminSponsoredProductListDto> {
    return this.adminSponsored.updateProduct(actor.id, id, input);
  }

  @Get('sponsor-campaigns')
  @ApiOperation({ summary: 'Campaigns, newest first (ch.138)' })
  @ApiOkResponse({ type: AdminCampaignListDto })
  sponsorCampaigns(): Promise<AdminCampaignListDto> {
    return this.adminSponsored.campaigns();
  }

  @Post('sponsor-campaigns')
  @RequireStepUp()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Add a campaign: dates, products of one sponsor and the estimated commission per click' })
  @ApiOkResponse({ type: AdminCampaignListDto })
  createSponsorCampaign(@CurrentUser() actor: AuthenticatedUser, @Body() input: CreateCampaignDto): Promise<AdminCampaignListDto> {
    return this.adminSponsored.createCampaign(actor.id, input);
  }

  @Post('sponsor-campaigns/:id/disable')
  @RequireStepUp()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop a campaign' })
  @ApiOkResponse({ type: AdminCampaignListDto })
  @ApiNotFoundResponse({ description: 'sponsor_campaign_not_found' })
  @ApiConflictResponse({ description: 'sponsor_campaign_already_disabled' })
  disableSponsorCampaign(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', uuidPipe) id: string,
    @Body() input: ReasonDto,
  ): Promise<AdminCampaignListDto> {
    return this.adminSponsored.disableCampaign(actor.id, id, input.reason);
  }

  @Get('sponsor-stats')
  @ApiOperation({ summary: 'Views, clicks and estimated commission per campaign for the last N days, Free and Premium apart (ch.138)' })
  @ApiOkResponse({ type: SponsorStatsDto })
  sponsorStats(@Query() query: SponsorStatsQueryDto): Promise<SponsorStatsDto> {
    return this.adminSponsored.stats(query.days ?? 30);
  }

  @Get('audit-events')
  @ApiOperation({ summary: 'Audit events, newest first (filter by user or event type prefix)' })
  @ApiOkResponse({ type: AuditEventListDto })
  auditEvents(@Query() query: AuditQueryDto): Promise<AuditEventListDto> {
    return this.adminService.auditEvents(query);
  }
}
