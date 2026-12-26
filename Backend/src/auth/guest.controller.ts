import { Controller, Delete, Get, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiTags,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { RateLimit, RateLimitGuard, RateLimitRule } from '../common/rate-limit';
import { Access, AuthenticatedGuest, CurrentGuest, GUEST_TOKEN_HEADER } from './access';
import { GuestSessionService } from './guest-session.service';

export class GuestSessionCreatedDto {
  @ApiProperty({ description: 'Send it as the X-Guest-Token header. Returned once; only its hash is stored.' })
  guestToken!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;
}

export class GuestSessionSummaryDto {
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) expiresAt!: string;
  @ApiProperty() remainingSeconds!: number;
  @ApiProperty() mealPlans!: number;
}

/** People on one Wi-Fi share an address (L9, ch.84); ML work has its own limits (ML_RATE_LIMITS). */
const CREATE_LIMIT = { name: 'guest.create', limit: 30, windowMs: 3_600_000 } as const satisfies RateLimitRule;

@ApiTags('guest')
@Controller('guest')
export class GuestController {
  constructor(private readonly guests: GuestSessionService) {}

  @Post('sessions')
  @Access('public')
  @UseGuards(RateLimitGuard)
  @RateLimit(CREATE_LIMIT)
  @ApiOperation({ summary: 'Start a 3-day guest trial (no account)' })
  @ApiCreatedResponse({ type: GuestSessionCreatedDto })
  @ApiTooManyRequestsResponse({ description: `At most ${CREATE_LIMIT.limit} guest sessions per hour from one address.` })
  async create(): Promise<GuestSessionCreatedDto> {
    const session = await this.guests.create();
    return { guestToken: session.token, expiresAt: session.expiresAt.toISOString() };
  }

  @Get('session')
  @Access('guest')
  @ApiHeader({ name: GUEST_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'Remaining trial time and number of saved meal plans' })
  @ApiOkResponse({ type: GuestSessionSummaryDto })
  @ApiForbiddenResponse({ description: 'guest_expired: the 3-day trial has ended.' })
  summary(@CurrentGuest() guest: AuthenticatedGuest): Promise<GuestSessionSummaryDto> {
    return this.guests.summary(guest.id);
  }

  @Delete('session')
  @Access('guest')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiHeader({ name: GUEST_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'End the trial now and delete the guest meal plans' })
  @ApiNoContentResponse({ description: 'Guest session deleted.' })
  async end(@CurrentGuest() guest: AuthenticatedGuest): Promise<void> {
    await this.guests.end(guest.id);
  }
}
