import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiSecurity,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, CurrentPrincipal, Principal } from '../auth/access';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import {
  CreateSupportTicketDto,
  SupportMessageInputDto,
  SupportQueryDto,
  SupportTicketDto,
  SupportTicketListDto,
} from './dto/support.dto';
import { SUPPORT_CREATE_RATE_LIMIT, SUPPORT_MESSAGE_RATE_LIMIT } from './support';
import { SupportService } from './support.service';

const uuidPipe = new ParseUUIDPipe({ version: '4' });

/** Ch.132 (U3, G4): questions to the administrators; accounts and guests. */
@ApiTags('support')
@ApiBearerAuth()
@ApiSecurity('guest')
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token or guest token.' })
@Access('guest', 'user')
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @UseGuards(RateLimitGuard)
  @RateLimit(SUPPORT_CREATE_RATE_LIMIT)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Ask the administrators a question (guests must give an email address)' })
  @ApiCreatedResponse({ type: SupportTicketDto })
  @ApiBadRequestResponse({ description: 'guest_email_required, or an invalid field.' })
  @ApiConflictResponse({ description: 'support_too_many_open: close a question first.' })
  @ApiTooManyRequestsResponse({ description: 'rate_limited (5 per hour per account or guest session, 20 per address).' })
  @ApiServiceUnavailableResponse({ description: 'Guests: email delivery is not available, so the answer could not reach you.' })
  create(@CurrentPrincipal() principal: Principal, @Body() input: CreateSupportTicketDto): Promise<SupportTicketDto> {
    return this.support.create(principal, input);
  }

  @Get()
  @ApiOperation({ summary: 'Your questions, latest activity first' })
  @ApiOkResponse({ type: SupportTicketListDto })
  list(@CurrentPrincipal() principal: Principal, @Query() query: SupportQueryDto): Promise<SupportTicketListDto> {
    return this.support.listMine(principal, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One of your questions with its messages' })
  @ApiOkResponse({ type: SupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  get(@CurrentPrincipal() principal: Principal, @Param('id', uuidPipe) id: string): Promise<SupportTicketDto> {
    return this.support.getMine(principal, id);
  }

  @Post(':id/messages')
  @UseGuards(RateLimitGuard)
  @RateLimit(SUPPORT_MESSAGE_RATE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add a message; the question waits for an administrator again' })
  @ApiOkResponse({ type: SupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  @ApiConflictResponse({ description: 'support_ticket_closed' })
  addMessage(
    @CurrentPrincipal() principal: Principal,
    @Param('id', uuidPipe) id: string,
    @Body() input: SupportMessageInputDto,
  ): Promise<SupportTicketDto> {
    return this.support.addMessage(principal, id, input.message);
  }

  @Post(':id/close')
  @UseGuards(RateLimitGuard)
  @RateLimit(SUPPORT_MESSAGE_RATE_LIMIT)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Close your question (a guest’s email address is deleted with it)' })
  @ApiOkResponse({ type: SupportTicketDto })
  @ApiNotFoundResponse({ description: 'support_ticket_not_found' })
  @ApiConflictResponse({ description: 'support_ticket_closed' })
  close(@CurrentPrincipal() principal: Principal, @Param('id', uuidPipe) id: string): Promise<SupportTicketDto> {
    return this.support.closeMine(principal, id);
  }
}
