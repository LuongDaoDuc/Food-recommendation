import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ACCESS_KEY,
  AccessLevel,
  AuthenticatedRequest,
  GUEST_TOKEN_HEADER,
  STEP_UP_KEY,
  STEP_UP_MAX_AGE_SECONDS,
} from './access';
import { GuestSessionService } from './guest-session.service';
import { JwtTokenService } from './jwt-token.service';
import { SessionValidator } from './session-validator.service';

export const GUEST_EXPIRED = {
  code: 'guest_expired',
  message: 'The 3-day guest trial has ended; register an account to continue.',
};
const ACCOUNT_REQUIRED = {
  code: 'account_required',
  message: 'This action requires a registered account.',
};
const ADMIN_REQUIRED = { code: 'admin_required', message: 'This action requires the admin role.' };

/**
 * The single place where access is decided (global guard).
 *
 * 1. The route's levels come from @Access(...); a route without them is
 *    denied (default deny).
 * 2. Credentials: "Authorization: Bearer <access token>" → account
 *    (checked against the session in the database); otherwise
 *    "X-Guest-Token" → guest session (checked against app.guest_sessions).
 * 3. Decision: public → always; admin → role admin; user → any account;
 *    guest → a guest whose 3-day trial has not ended.
 * 4. Routes marked @RequireStepUp() also need an access token whose step-up
 *    (password re-check, claim "sua") is at most 5 minutes old, otherwise
 *    403 step_up_required (chapter 46).
 * On public routes a bad or expired credential is ignored, so a stale token
 * never blocks login or the calculator.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtTokenService,
    private readonly sessions: SessionValidator,
    private readonly guests: GuestSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const levels = this.reflector.getAllAndOverride<AccessLevel[] | undefined>(ACCESS_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!levels || levels.length === 0) {
      throw new ForbiddenException({ code: 'no_access_policy', message: 'No access policy is declared for this route.' });
    }
    const isPublic = levels.includes('public');
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const header = request.headers.authorization;
    if (typeof header === 'string' && header.length > 0) {
      const match = /^Bearer ([^\s]+)$/.exec(header);
      const claims = match && match[1].length <= 4096 ? this.jwt.verifyAccessToken(match[1]) : null;
      const principal = claims ? await this.sessions.validate(claims) : null;
      if (principal) {
        request.user = principal;
      } else if (!isPublic) {
        throw new UnauthorizedException(claims ? { code: 'session_invalid', message: 'Session is no longer valid; sign in again.' } : undefined);
      }
    } else {
      const guestToken = request.headers[GUEST_TOKEN_HEADER];
      if (typeof guestToken === 'string' && guestToken.length > 0) {
        const guest = await this.guests.validate(guestToken);
        if (guest.status === 'ok') {
          request.guest = { id: guest.id, expiresAt: guest.expiresAt };
        } else if (!isPublic) {
          if (guest.status === 'expired' && levels.includes('guest')) {
            throw new ForbiddenException(GUEST_EXPIRED);
          }
          throw new UnauthorizedException({ code: 'invalid_guest_token', message: 'Invalid guest token.' });
        }
      }
    }

    if (isPublic) return true;
    if (request.user) {
      const allowed =
        levels.includes('user') ||
        (levels.includes('admin') && (request.user.role === 'admin' || this.deny(ADMIN_REQUIRED)));
      if (allowed) {
        const stepUp = this.reflector.getAllAndOverride<boolean | undefined>(STEP_UP_KEY, [
          context.getHandler(),
          context.getClass(),
        ]);
        if (stepUp === true && !this.recentStepUp(request.user.stepUpAt)) {
          throw new ForbiddenException({
            code: 'step_up_required',
            message: 'Confirm your password again to continue.',
            details: { maxAgeSeconds: STEP_UP_MAX_AGE_SECONDS },
          });
        }
        return true;
      }
      // Guest-only routes (e.g. guest session management).
      throw new ForbiddenException({ code: 'guest_only', message: 'This action is for guest sessions.' });
    }
    if (request.guest) {
      if (levels.includes('guest')) return true;
      throw new ForbiddenException(ACCOUNT_REQUIRED);
    }
    throw new UnauthorizedException();
  }

  private deny(body: { code: string; message: string }): never {
    throw new ForbiddenException(body);
  }

  /** The step-up is at most STEP_UP_MAX_AGE_SECONDS old (and not in the future). */
  private recentStepUp(stepUpAt: Date | undefined, now = Date.now()): boolean {
    if (!stepUpAt) return false;
    const age = now - stepUpAt.getTime();
    return age >= -5_000 && age <= STEP_UP_MAX_AGE_SECONDS * 1000;
  }
}
