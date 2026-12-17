import { createParamDecorator, ExecutionContext, SetMetadata, UnauthorizedException } from '@nestjs/common';
import { Request } from 'express';

/**
 * Who may call a route (design chapter 8, section 4):
 *   public — anyone, no credential needed;
 *   guest  — a trial guest session (header X-Guest-Token), valid 3 days;
 *   user   — a signed-in account (Bearer access token); admins included;
 *   admin  — accounts with role "admin".
 * Every route must declare its levels; AccessGuard denies undeclared routes.
 */
export const ACCESS_LEVELS = ['public', 'guest', 'user', 'admin'] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];
export const ACCESS_KEY = 'access-levels';
export const Access = (...levels: AccessLevel[]) => SetMetadata(ACCESS_KEY, levels);

export const GUEST_TOKEN_HEADER = 'x-guest-token';

/**
 * Step-up (chapter 46): sensitive routes also need a password re-check made
 * at most STEP_UP_MAX_AGE_SECONDS ago (POST /auth/step-up). Otherwise
 * AccessGuard answers 403 step_up_required (not 401, so web clients do not
 * try a refresh, which could never satisfy it).
 */
export const STEP_UP_KEY = 'require-step-up';
export const STEP_UP_MAX_AGE_SECONDS = 5 * 60;
export const RequireStepUp = () => SetMetadata(STEP_UP_KEY, true);

/** Roles stored in auth.users.role (CHECK users_role_chk). Guest is not a stored role. */
export const ROLES = ['user', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthenticatedUser {
  id: string;
  role: string;
  sessionId: string;
  /** When the password was last re-checked in this access token (step-up). */
  stepUpAt?: Date;
}

export interface AuthenticatedGuest {
  /** app.guest_sessions.id */
  id: string;
  expiresAt: Date;
}

export type Principal =
  | { kind: 'user'; userId: string; role: string }
  | { kind: 'guest'; guestSessionId: string };

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  guest?: AuthenticatedGuest;
}

/** The signed-in account (routes that allow only user/admin). */
export const CurrentUser = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedUser => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request.user) throw new UnauthorizedException();
  return request.user;
});

/** The guest session (routes that allow only guests). */
export const CurrentGuest = createParamDecorator((_data: unknown, context: ExecutionContext): AuthenticatedGuest => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!request.guest) throw new UnauthorizedException();
  return request.guest;
});

/** Either kind of caller (routes shared by guests and accounts). */
export const CurrentPrincipal = createParamDecorator((_data: unknown, context: ExecutionContext): Principal => {
  const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
  if (request.user) return { kind: 'user', userId: request.user.id, role: request.user.role };
  if (request.guest) return { kind: 'guest', guestSessionId: request.guest.id };
  throw new UnauthorizedException();
});
