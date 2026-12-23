import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBadGatewayResponse, ApiBadRequestResponse, ApiBearerAuth, ApiConflictResponse, ApiCreatedResponse,
  ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { RateLimit, RateLimitGuard, RateLimitRule } from '../common/rate-limit';
import {
  CreatePaymentDto, CreatedPaymentDto, PaymentDto, PaymentListDto, QuoteDto, QuoteResultDto, VnpayReturnDto,
} from './dto/payment.dto';
import { PaymentsService } from './payments.service';
import { IpnReply } from './vnpay';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Starting payments (a team choice): per account and per address. */
const CREATE_LIMIT = { name: 'payments.create', limit: 10, ipLimit: 30, windowMs: 3_600_000 } as const satisfies RateLimitRule;
/** Asking VNPay again (querydr) and coming back from VNPay. */
const CHECK_LIMIT = { name: 'payments.check', limit: 30, ipLimit: 100, windowMs: 60_000 } as const satisfies RateLimitRule;

@ApiTags('payments')
@ApiServiceUnavailableResponse({ description: 'Database unavailable, or payments_closed.' })
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @Access('user')
  @ApiBearerAuth()
  @ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
  @ApiOperation({ summary: 'Your payments for Premium, newest first (at most 50, ch.137)' })
  @ApiOkResponse({ type: PaymentListDto })
  async mine(@CurrentUser() user: AuthenticatedUser): Promise<PaymentListDto> {
    return { items: await this.payments.mine(user.id) };
  }

  @Post('quote')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(CHECK_LIMIT)
  @ApiOperation({ summary: 'Price of a Premium plan with an optional discount code (nothing is started)' })
  @ApiOkResponse({ type: QuoteResultDto })
  @ApiBadRequestResponse({ description: 'discount_code_invalid, payment_amount_too_low' })
  @ApiConflictResponse({ description: 'service_plan_not_on_sale, discount_code_already_used, premium_too_far_ahead' })
  quote(@CurrentUser() user: AuthenticatedUser, @Body() input: QuoteDto): Promise<QuoteResultDto> {
    return this.payments.quote(user.id, input);
  }

  @Post('vnpay')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RateLimitGuard)
  @RateLimit(CREATE_LIMIT)
  @ApiOperation({ summary: 'Start paying for Premium; returns the VNPay sandbox address to open (ch.137)' })
  @ApiCreatedResponse({ type: CreatedPaymentDto })
  @ApiBadRequestResponse({ description: 'discount_code_invalid, payment_amount_too_low' })
  @ApiConflictResponse({ description: 'service_plan_not_on_sale, discount_code_already_used, premium_too_far_ahead' })
  @ApiTooManyRequestsResponse({ description: 'payment_too_many_pending, rate_limited' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() input: CreatePaymentDto, @Req() req: Request): Promise<CreatedPaymentDto> {
    return this.payments.create(user.id, input, req.ip);
  }

  @Post('vnpay/return')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(CHECK_LIMIT)
  @ApiOperation({ summary: 'The browser came back from VNPay: check the signature, confirm with querydr, record the result' })
  @ApiOkResponse({ type: PaymentDto })
  @ApiBadRequestResponse({ description: 'payment_signature_invalid' })
  @ApiNotFoundResponse({ description: 'payment_not_found' })
  confirmReturn(@CurrentUser() user: AuthenticatedUser, @Body() input: VnpayReturnDto): Promise<PaymentDto> {
    return this.payments.confirmReturn(user.id, input.params);
  }

  @Post(':id/check')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @UseGuards(RateLimitGuard)
  @RateLimit(CHECK_LIMIT)
  @ApiOperation({ summary: 'Ask VNPay again where one of your payments stands (querydr)' })
  @ApiOkResponse({ type: PaymentDto })
  @ApiNotFoundResponse({ description: 'payment_not_found' })
  @ApiBadGatewayResponse({ description: 'payment_gateway_unavailable' })
  check(@CurrentUser() user: AuthenticatedUser, @Param('id', uuidPipe) id: string): Promise<PaymentDto> {
    return this.payments.check(user.id, id);
  }

  /** Server-to-server call from VNPay; needs a public HTTPS address, so it is not reached on localhost. */
  @Get('vnpay/ipn')
  @Access('public')
  @ApiOperation({ summary: 'VNPay IPN (server to server); answers {RspCode, Message} as the VNPay docs ask' })
  @ApiOkResponse({ description: '{"RspCode":"00","Message":"Confirm Success"} and the other codes of the docs.' })
  ipn(@Req() req: Request): Promise<IpnReply> {
    return this.payments.ipn(req.query as Record<string, unknown>);
  }
}
