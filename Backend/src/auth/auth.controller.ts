import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiHeader,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { AuthService } from './auth.service';
import { AccountService } from './account.service';
import {
  AccountSessionListDto,
  DeleteAccountDto,
  RevokedSessionsDto,
} from './dto/account-session.dto';
import { CurrentUser } from './current-user.decorator';
import { AccountSummaryDto } from './dto/account-summary.dto';
import { LoginDto } from './dto/login.dto';
import { IssuedLoginResponse, LoginResponseDto } from './dto/login-response.dto';
import {
  AUTH_TRANSPORT_HEADER,
  buildRefreshCookie,
  clearRefreshCookie,
  cookieSecure,
  readCookie,
  REFRESH_COOKIE_NAME,
  usesCookieTransport,
} from './refresh-cookie';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { RegisterDto } from './dto/register.dto';
import { RegisterAcceptedResponseDto } from './dto/register-accepted-response.dto';
import { ResendVerificationDto } from './dto/resend-verification.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { ChangePasswordDto, ResetPasswordDto } from './dto/password.dto';
import { StepUpDto, StepUpResponseDto } from './dto/step-up.dto';
import { Access, AuthenticatedUser } from './access';

const MINUTE = 60 * 1000;

/** Per client IP, fixed one-minute windows (src/common/rate-limit.ts). */
export const AUTH_RATE_LIMITS = {
  login: { name: 'auth.login', limit: 10, windowMs: MINUTE },
  register: { name: 'auth.register', limit: 5, windowMs: MINUTE },
  resend: { name: 'auth.resend', limit: 5, windowMs: MINUTE },
  verify: { name: 'auth.verify', limit: 20, windowMs: MINUTE },
  refresh: { name: 'auth.refresh', limit: 30, windowMs: MINUTE },
  logout: { name: 'auth.logout', limit: 30, windowMs: MINUTE },
  forgot: { name: 'auth.forgot', limit: 5, windowMs: MINUTE },
  reset: { name: 'auth.reset', limit: 10, windowMs: MINUTE },
  change: { name: 'auth.change_password', limit: 5, windowMs: MINUTE },
  sessions: { name: 'auth.sessions', limit: 30, windowMs: MINUTE },
  deleteAccount: { name: 'auth.delete_account', limit: 5, windowMs: MINUTE },
  stepUp: { name: 'auth.step_up', limit: 5, windowMs: MINUTE },
} as const;

@ApiTags('auth')
@ApiTooManyRequestsResponse({ description: 'Too many requests from this address; see Retry-After.' })
@UseGuards(RateLimitGuard)
@Access('public')
@Controller('auth')
export class AuthController {
  private readonly secureCookie: boolean;

  constructor(
    private readonly authService: AuthService,
    private readonly accountService: AccountService,
    config: ConfigService,
  ) {
    this.secureCookie = cookieSecure(config);
  }

  /** Set the refresh cookie; drop the token from the body for cookie clients. */
  private issue(request: Request, response: Response, issued: IssuedLoginResponse): LoginResponseDto {
    response.append('Set-Cookie', buildRefreshCookie(issued.refreshToken, this.secureCookie));
    if (!usesCookieTransport(request.headers)) return issued;
    const { refreshToken: _omitted, ...body } = issued;
    return body;
  }

  /** Body token first; the cookie only counts with "X-Auth-Transport: cookie" (CSRF guard). */
  private presentedRefreshToken(request: Request, input: RefreshTokenDto): string {
    if (input.refreshToken) return input.refreshToken;
    if (!usesCookieTransport(request.headers)) return '';
    return readCookie(request.headers.cookie, REFRESH_COOKIE_NAME) ?? '';
  }

  private clearCookie(response: Response): void {
    response.append('Set-Cookie', clearRefreshCookie(this.secureCookie));
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @RateLimit(AUTH_RATE_LIMITS.login)
  @ApiOperation({
    summary: 'Log in with a verified email/password account (5 wrong passwords lock the account for 15 min)',
  })
  @ApiBody({ type: LoginDto })
  @ApiOkResponse({ type: LoginResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid login payload.' })
  @ApiUnauthorizedResponse({
    description: 'Email or password is invalid, or the account is unavailable.',
  })
  @ApiServiceUnavailableResponse({
    description: 'Authentication persistence or token configuration is unavailable.',
  })
  @ApiHeader({
    name: AUTH_TRANSPORT_HEADER,
    required: false,
    description: 'Web client: "cookie" keeps the refresh token only in the HttpOnly cookie.',
  })
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponseDto> {
    return this.issue(
      request,
      response,
      await this.authService.login(input, request.headers['user-agent']),
    );
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.ACCEPTED)
  @RateLimit(AUTH_RATE_LIMITS.forgot)
  @ApiOperation({
    summary: 'Send a password reset link (same response for every address; 60 s cooldown; link valid 30 min)',
  })
  @ApiBody({ type: ResendVerificationDto })
  @ApiAcceptedResponse({ type: RegisterAcceptedResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid e-mail.' })
  @ApiServiceUnavailableResponse({ description: 'E-mail delivery is unavailable.' })
  forgotPassword(@Body() input: ResendVerificationDto): Promise<RegisterAcceptedResponseDto> {
    return this.authService.forgotPassword(input.email, input.language);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.reset)
  @ApiOperation({ summary: 'Set a new password with a reset token (unlocks the account, signs out every session)' })
  @ApiBody({ type: ResetPasswordDto })
  @ApiNoContentResponse({ description: 'Password changed; sign in again.' })
  @ApiBadRequestResponse({ description: 'Invalid payload, or the token is invalid, expired or already used.' })
  async resetPassword(@Body() input: ResetPasswordDto): Promise<void> {
    await this.authService.resetPassword(input.token, input.newPassword);
  }

  @Post('change-password')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.change)
  @ApiOperation({ summary: 'Change the password (signs out every session, including this one)' })
  @ApiBody({ type: ChangePasswordDto })
  @ApiNoContentResponse({ description: 'Password changed; sign in again.' })
  @ApiBadRequestResponse({
    description: 'invalid_current_password (counts toward the 5-attempt lockout, also refused while locked), password_unchanged or invalid payload.',
  })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  async changePassword(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: ChangePasswordDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.authService.changePassword(user, input.currentPassword, input.newPassword);
    this.clearCookie(response);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @RateLimit(AUTH_RATE_LIMITS.refresh)
  @ApiOperation({
    summary: 'Exchange a refresh token for new tokens (rotation; reusing an old token revokes the session)',
  })
  @ApiBody({ type: RefreshTokenDto, required: false })
  @ApiHeader({
    name: AUTH_TRANSPORT_HEADER,
    required: false,
    description: '"cookie": read the token from the HttpOnly cookie and keep the new one out of the body.',
  })
  @ApiOkResponse({ type: LoginResponseDto })
  @ApiUnauthorizedResponse({ description: 'Missing, unknown, expired, revoked or replayed refresh token.' })
  async refresh(
    @Body() input: RefreshTokenDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<LoginResponseDto> {
    let issued: IssuedLoginResponse;
    try {
      issued = await this.authService.refresh(this.presentedRefreshToken(request, input));
    } catch (error) {
      if (error instanceof UnauthorizedException) this.clearCookie(response);
      throw error;
    }
    return this.issue(request, response, issued);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.logout)
  @ApiOperation({ summary: 'Revoke the session of a refresh token and clear the cookie (always 204)' })
  @ApiBody({ type: RefreshTokenDto, required: false })
  @ApiHeader({ name: AUTH_TRANSPORT_HEADER, required: false, description: '"cookie": use the HttpOnly cookie.' })
  @ApiNoContentResponse({ description: 'Session revoked (or nothing to revoke).' })
  async logout(
    @Body() input: RefreshTokenDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const token = this.presentedRefreshToken(request, input);
    if (token) await this.authService.logout(token);
    this.clearCookie(response);
  }

  @Get('me')
  @Access('user')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Current account (id, email, role, verification state)' })
  @ApiOkResponse({ type: AccountSummaryDto })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  me(@CurrentUser() user: AuthenticatedUser): Promise<AccountSummaryDto> {
    return this.authService.me(user.id);
  }

  @Post('step-up')
  @Access('admin')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @RateLimit(AUTH_RATE_LIMITS.stepUp)
  @ApiOperation({
    summary:
      'Re-check the password before sensitive admin actions; returns an access token accepted by them for 5 minutes',
  })
  @ApiBody({ type: StepUpDto })
  @ApiOkResponse({ type: StepUpResponseDto })
  @ApiBadRequestResponse({
    description: 'invalid_current_password (counts toward the 5-attempt lockout, also refused while locked).',
  })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  stepUp(@CurrentUser() user: AuthenticatedUser, @Body() input: StepUpDto): Promise<StepUpResponseDto> {
    return this.authService.stepUp(user, input.currentPassword);
  }

  // ---- devices and account deletion (chapter 43) ----------------------------

  @Get('sessions')
  @Access('user')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Signed-in devices: active sessions of this account ("current" marks this one)' })
  @ApiOkResponse({ type: AccountSessionListDto })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  async sessions(@CurrentUser() user: AuthenticatedUser): Promise<AccountSessionListDto> {
    return { items: await this.accountService.listSessions(user) };
  }

  @Post('sessions/revoke-others')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @RateLimit(AUTH_RATE_LIMITS.sessions)
  @ApiOperation({ summary: 'Sign out every other device (this session stays signed in)' })
  @ApiOkResponse({ type: RevokedSessionsDto })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  async revokeOtherSessions(@CurrentUser() user: AuthenticatedUser): Promise<RevokedSessionsDto> {
    return { revoked: await this.accountService.revokeOtherSessions(user) };
  }

  @Delete('sessions/:id')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.sessions)
  @ApiOperation({ summary: 'Sign out one other device (use /auth/logout for this one)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiNoContentResponse({ description: 'Session revoked.' })
  @ApiBadRequestResponse({ description: 'current_session (use logout) or invalid id.' })
  @ApiNotFoundResponse({ description: 'session_not_found: not an active session of this account.' })
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.accountService.revokeSession(user, id);
  }

  @Post('delete-account')
  @Access('user')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.deleteAccount)
  @ApiOperation({
    summary: 'Permanently delete this account and its data (meal plans, ratings, profiles, sessions)',
  })
  @ApiBody({ type: DeleteAccountDto })
  @ApiNoContentResponse({ description: 'Account deleted; the refresh cookie is cleared.' })
  @ApiBadRequestResponse({
    description: 'invalid_current_password (counts toward the 5-attempt lockout, also refused while locked) or invalid payload.',
  })
  @ApiConflictResponse({ description: 'last_admin or concurrent_change.' })
  @ApiUnauthorizedResponse({ description: 'Missing, invalid or revoked access token.' })
  async deleteAccount(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: DeleteAccountDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    await this.accountService.deleteAccount(user, input.currentPassword);
    this.clearCookie(response);
  }

  @Post('register')
  @HttpCode(HttpStatus.ACCEPTED)
  @RateLimit(AUTH_RATE_LIMITS.register)
  @ApiOperation({ summary: 'Register an email/password account' })
  @ApiBody({ type: RegisterDto })
  @ApiAcceptedResponse({ type: RegisterAcceptedResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid registration payload.' })
  @ApiServiceUnavailableResponse({
    description: 'Email verification delivery is unavailable.',
  })
  register(
    @Body() input: RegisterDto,
  ): Promise<RegisterAcceptedResponseDto> {
    return this.authService.register(input);
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.ACCEPTED)
  @RateLimit(AUTH_RATE_LIMITS.resend)
  @ApiOperation({
    summary: 'Send a new verification link (same response for every address; 60 s cooldown per account)',
  })
  @ApiBody({ type: ResendVerificationDto })
  @ApiAcceptedResponse({ type: RegisterAcceptedResponseDto })
  @ApiBadRequestResponse({ description: 'Invalid e-mail.' })
  @ApiServiceUnavailableResponse({ description: 'Email verification delivery is unavailable.' })
  resendVerification(
    @Body() input: ResendVerificationDto,
  ): Promise<RegisterAcceptedResponseDto> {
    return this.authService.resendVerification(input.email, input.language);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit(AUTH_RATE_LIMITS.verify)
  @ApiOperation({ summary: 'Verify an email address with a one-time token' })
  @ApiBody({ type: VerifyEmailDto })
  @ApiNoContentResponse({ description: 'Email verified.' })
  @ApiBadRequestResponse({
    description: 'The token is invalid, expired or already used (invalid_verification_token), or the password is not '
      + 'the one of the latest registration (verification_password_mismatch; the token stays usable).',
  })
  @ApiServiceUnavailableResponse({
    description: 'Authentication persistence is unavailable.',
  })
  async verifyEmail(@Body() input: VerifyEmailDto): Promise<void> {
    await this.authService.verifyEmail(input.token, input.password);
  }
}
