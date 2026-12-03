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
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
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

const HOUR = 60 * 60 * 1000;

@ApiTags('guest')
@Controller('guest')
export class GuestController {
  constructor(private readonly guests: GuestSessionService) {}

  @Post('sessions')
  @Access('public')
  @UseGuards(RateLimitGuard)
  // People on one Wi-Fi share an address (L9, ch.84); ML work has its own limits (ML_RATE_LIMITS).
  @RateLimit({ name: 'guest.create', limit: 30, windowMs: HOUR })
  @ApiOperation({ summary: 'Start a 7-day guest trial (no account)' })
  @ApiCreatedResponse({ type: GuestSessionCreatedDto })
  @ApiTooManyRequestsResponse({ description: 'At most 5 guest sessions per hour from one address.' })
  async create(): Promise<GuestSessionCreatedDto> {
    const session = await this.guests.create();
    return { guestToken: session.token, expiresAt: session.expiresAt.toISOString() };
  }

  @Get('session')
  @Access('guest')
  @ApiHeader({ name: GUEST_TOKEN_HEADER, required: true })
  @ApiOperation({ summary: 'Remaining trial time and number of saved meal plans' })
  @ApiOkResponse({ type: GuestSessionSummaryDto })
  @ApiForbiddenResponse({ description: 'guest_expired: the 7-day trial has ended.' })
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
