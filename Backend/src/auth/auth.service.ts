import {
  ForbiddenException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { EmailLanguage } from './email/email-templates';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { AccountSummaryDto } from './dto/account-summary.dto';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto } from './dto/login.dto';
import {
  IssuedLoginResponse,
  LoginUserProfileDto,
} from './dto/login-response.dto';
import { deviceLabelFromUserAgent } from './device-label';
import { RegisterDto } from './dto/register.dto';
import { RegisterAcceptedResponseDto } from './dto/register-accepted-response.dto';
import {
  EMAIL_VERIFICATION_OUTBOX,
  EmailVerificationOutbox,
} from './email-verification-outbox';
import { isLocked, LOCKOUT_MS, MAX_FAILED_LOGINS, recordFailedPassword } from './failed-password';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';
import { STEP_UP_MAX_AGE_SECONDS } from './access';
import { StepUpResponseDto } from './dto/step-up.dto';

export { LOCKOUT_MS, MAX_FAILED_LOGINS };

const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';
const DATABASE_UNAVAILABLE_CODES = new Set([
  'P1000',
  'P1001',
  'P1002',
  'P1003',
  'P1008',
  'P1010',
  'P1017',
  'P2021',
  'P2022',
  'P2024',
]);

const REGISTRATION_ACCEPTED_MESSAGE =
  'If the address can be registered, check it for next steps.';
const RESEND_ACCEPTED_MESSAGE =
  'If the address belongs to an unverified account, check it for next steps.';
/** Minimum time between two verification messages for one account. */
export const RESEND_COOLDOWN_MS = 60 * 1000;
const INVALID_SESSION_MESSAGE = 'Session is no longer valid; sign in again.';
/** CHECK password_reset_token_expiry_chk allows at most 30 minutes. */
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const FORGOT_ACCEPTED_MESSAGE =
  'If the address belongs to an active account, check it for a password reset link.';
const INVALID_RESET_TOKEN_MESSAGE = 'Invalid or expired password reset token.';
const REFRESH_TOKEN_PATTERN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/i;

/** "<sessionId>.<43-character base64url secret>" or null. */
export function parseRefreshToken(token: unknown): { sessionId: string } | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const match = REFRESH_TOKEN_PATTERN.exec(token);
  return match ? { sessionId: match[1].toLowerCase() } : null;
}

function sameHash(stored: Uint8Array, presented: Uint8Array): boolean {
  const a = Buffer.from(stored);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

interface LockedLoginUser {
  id: string;
  emailNormalized: string;
  emailDisplay: string | null;
  passwordHash: string;
  role: string;
  isActive: boolean;
  emailVerifiedAt: Date | null;
  lockedUntil: Date | null;
  authVersion: number;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordHasher: PasswordHasher,
    private readonly jwtTokenService: JwtTokenService,
    @Inject(EMAIL_VERIFICATION_OUTBOX)
    private readonly emailOutbox: EmailVerificationOutbox,
  ) {}

  async register(
    input: RegisterDto,
  ): Promise<RegisterAcceptedResponseDto> {
    this.emailOutbox.ensureAvailable();

    const emailDisplay = input.email.trim();
    const emailNormalized = this.normalizeEmail(emailDisplay);
    const passwordHash = await this.passwordHasher.hash(input.password);
    const rawToken = randomBytes(32).toString('base64url');
    const tokenHash = this.hashToken(rawToken);
    const userId = randomUUID();
    const outboxId = randomUUID();
    const expiresAt = new Date(Date.now() + VERIFICATION_TOKEN_TTL_MS);

    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.user.create({
          data: {
            id: userId,
            emailNormalized,
            emailDisplay,
            passwordHash,
            role: 'user',
            isActive: true,
            emailVerifiedAt: null,
          },
        });

        await this.emailOutbox.enqueueVerification(transaction, {
          id: outboxId,
          userId,
          recipient: emailDisplay,
          rawToken,
          expiresAt,
          language: input.language,
        });

        await transaction.emailVerificationToken.create({
          data: {
            id: randomUUID(),
            userId,
            outboxId,
            tokenHash,
            expiresAt,
          },
        });
      });
    } catch (error) {
      if (this.isEmailUniqueViolation(error)) {
        await this.registerPendingAgain(emailNormalized, passwordHash, input.language);
        return this.registrationAccepted();
      }

      this.throwIfDatabaseUnavailable(error);
      throw error;
    }

    return this.registrationAccepted();
  }

  /**
   * Registering an address again before it is verified (L6, ch.84): the new
   * password replaces the old one, and a new link is sent unless one was sent
   * in the last minute (that link still works: links are not tied to a
   * password, verifyEmail asks for it). Verified, disabled and Admin accounts
   * are never touched, and the response is the same for all of them.
   */
  private async registerPendingAgain(
    emailNormalized: string,
    passwordHash: string,
    language?: EmailLanguage,
  ): Promise<void> {
    const now = new Date();
    try {
      await this.prisma.$transaction(async (transaction) => {
        const replaced = await transaction.user.updateMany({
          where: { emailNormalized, role: 'user', isActive: true, emailVerifiedAt: null },
          data: { passwordHash, passwordChangedAt: now },
        });
        if (replaced.count !== 1) return;
        await this.sendVerificationAgain(transaction, emailNormalized, now, language);
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  /** A new link for an active, unverified account, at most once a minute. */
  private async sendVerificationAgain(
    transaction: Prisma.TransactionClient,
    emailNormalized: string,
    now: Date,
    language?: EmailLanguage,
  ): Promise<void> {
    const user = await transaction.user.findUnique({
      where: { emailNormalized },
      select: { id: true, emailDisplay: true, isActive: true, emailVerifiedAt: true },
    });
    if (!user || !user.isActive || user.emailVerifiedAt !== null) {
      return;
    }
    const latest = await transaction.emailVerificationToken.findFirst({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (latest && now.getTime() - latest.createdAt.getTime() < RESEND_COOLDOWN_MS) {
      return;
    }
    await this.issueVerificationEmail(transaction, user.id, user.emailDisplay ?? emailNormalized, now, language);
  }

  /**
   * Issue a new verification token for an active, unverified account.
   * The response is identical for unknown, verified, disabled and
   * rate-limited addresses (no account enumeration). Earlier unused tokens
   * are revoked in the same transaction, so only the newest link works.
   */
  async resendVerification(email: string, language?: EmailLanguage): Promise<RegisterAcceptedResponseDto> {
    this.emailOutbox.ensureAvailable();
    const emailNormalized = this.normalizeEmail(email);
    const now = new Date();
    try {
      await this.prisma.$transaction((transaction) =>
        this.sendVerificationAgain(transaction, emailNormalized, now, language));
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    return { message: RESEND_ACCEPTED_MESSAGE };
  }

  /** 503 `email_delivery_unavailable` when the current EMAIL_DELIVERY mode cannot send. */
  ensureEmailDeliveryAvailable(): void {
    try {
      this.emailOutbox.ensureAvailable();
    } catch {
      throw new ServiceUnavailableException({
        code: 'email_delivery_unavailable',
        message: 'E-mail delivery is not available in this deployment.',
      });
    }
  }

  /**
   * Revoke unused verification tokens of the user and enqueue a new link
   * (TTL 24 h) inside the caller's transaction. Returns the new outbox id.
   * Used by resendVerification and by the admin resend (ch.42).
   */
  async issueVerificationEmail(
    transaction: Prisma.TransactionClient,
    userId: string,
    recipient: string,
    now: Date,
    language?: EmailLanguage,
  ): Promise<string> {
    await transaction.emailVerificationToken.updateMany({
      where: { userId, consumedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const rawToken = randomBytes(32).toString('base64url');
    const outboxId = randomUUID();
    const expiresAt = new Date(now.getTime() + VERIFICATION_TOKEN_TTL_MS);
    await this.emailOutbox.enqueueVerification(transaction, { id: outboxId, userId, recipient, rawToken, expiresAt, language });
    await transaction.emailVerificationToken.create({
      data: { id: randomUUID(), userId, outboxId, tokenHash: this.hashToken(rawToken), createdAt: now, expiresAt },
    });
    return outboxId;
  }

  /** Same as issueVerificationEmail for a password reset link (TTL 30 min). */
  async issuePasswordResetEmail(
    transaction: Prisma.TransactionClient,
    userId: string,
    recipient: string,
    now: Date,
    language?: EmailLanguage,
  ): Promise<string> {
    await transaction.passwordResetToken.updateMany({
      where: { userId, consumedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    const rawToken = randomBytes(32).toString('base64url');
    const outboxId = randomUUID();
    const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS);
    await this.emailOutbox.enqueuePasswordReset(transaction, { id: outboxId, userId, recipient, rawToken, expiresAt, language });
    await transaction.passwordResetToken.create({
      data: { id: randomUUID(), userId, outboxId, tokenHash: this.hashToken(rawToken), createdAt: now, expiresAt },
    });
    return outboxId;
  }

  /**
   * Login never reads or changes guest data (user decision, chapter 82): the
   * person signing in may not be the one who used the trial on this browser.
   */
  async login(input: LoginDto, userAgent?: string): Promise<IssuedLoginResponse> {
    this.jwtTokenService.assertConfigured();
    const deviceLabel = deviceLabelFromUserAgent(userAgent);
    const emailNormalized = this.normalizeEmail(input.email);

    let user: { id: string; passwordHash: string; lockedUntil: Date | null } | null;
    try {
      user = await this.prisma.user.findUnique({
        where: { emailNormalized },
        select: { id: true, passwordHash: true, lockedUntil: true },
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }

    const passwordMatches = await this.passwordHasher.verify(
      user?.passwordHash ?? null,
      input.password,
    );
    if (!user || !passwordMatches) {
      if (user) {
        await this.recordFailedLogin(user.id, user.lockedUntil);
      }
      throw new UnauthorizedException({ code: 'invalid_credentials', message: INVALID_CREDENTIALS_MESSAGE });
    }

    const refreshSecret = randomBytes(32).toString('base64url');
    const sessionId = randomUUID();
    const refreshToken = `${sessionId}.${refreshSecret}`;
    const refreshTokenHash = this.hashToken(refreshToken);

    let profile: LoginUserProfileDto & { id: string; authVersion: number };
    try {
      profile = await this.prisma.$transaction(async (transaction) => {
        const lockedUsers = await transaction.$queryRaw<LockedLoginUser[]>`
          SELECT
            "id"::text AS "id",
            "email_normalized" AS "emailNormalized",
            "email_display" AS "emailDisplay",
            "password_hash" AS "passwordHash",
            "role" AS "role",
            "is_active" AS "isActive",
            "email_verified_at" AS "emailVerifiedAt",
            "locked_until" AS "lockedUntil",
            "auth_version" AS "authVersion"
          FROM "auth"."users"
          WHERE "id" = ${user.id}::uuid
            AND "email_normalized" = ${emailNormalized}
          FOR UPDATE
        `;
        const currentUser = lockedUsers[0];
        const createdAt = new Date();

        // Only after the right password, so it does not tell which addresses exist (L16, ch.84).
        if (
          currentUser &&
          currentUser.passwordHash === user.passwordHash &&
          currentUser.isActive &&
          currentUser.emailVerifiedAt === null &&
          !isLocked(currentUser.lockedUntil, createdAt)
        ) {
          throw new ForbiddenException({
            code: 'email_not_verified',
            message: 'The password is correct, but the e-mail address has not been verified yet.',
          });
        }
        if (
          !currentUser ||
          currentUser.passwordHash !== user.passwordHash ||
          !this.canLogin(currentUser, createdAt)
        ) {
          throw new UnauthorizedException({ code: 'invalid_credentials', message: INVALID_CREDENTIALS_MESSAGE });
        }

        await transaction.session.create({
          data: {
            id: sessionId,
            userId: currentUser.id,
            refreshTokenHash,
            createdAt,
            lastUsedAt: createdAt,
            absoluteExpiresAt: new Date(createdAt.getTime() + SESSION_TTL_MS),
            updatedAt: createdAt,
            deviceLabel,
          },
        });
        await transaction.user.update({
          where: { id: currentUser.id },
          data: { failedLoginCount: 0, lastLoginAt: createdAt },
        });
        await this.audit(transaction, {
          eventType: 'auth.login',
          outcome: 'success',
          actorUserId: currentUser.id,
          targetUserId: currentUser.id,
          sessionId,
        });

        return {
          id: currentUser.id,
          authVersion: currentUser.authVersion,
          email: currentUser.emailDisplay ?? currentUser.emailNormalized,
          role: currentUser.role,
        };
      });
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }

      this.throwIfDatabaseUnavailable(error);
      throw error;
    }

    const accessToken = this.jwtTokenService.createAccessToken(profile.id, new Date(), {
      sid: sessionId,
      av: profile.authVersion,
    });
    return {
      accessToken: accessToken.token,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: accessToken.expiresIn,
      expiresAt: accessToken.expiresAt.toISOString(),
      user: { email: profile.email, role: profile.role },
    };
  }

  /**
   * Send a password reset link (TTL 30 min) to an active, verified account.
   * The response is the same for every address (no enumeration). At most one
   * message per account per RESEND_COOLDOWN_MS; earlier unused tokens are
   * revoked so only the newest link works.
   */
  async forgotPassword(email: string, language?: EmailLanguage): Promise<RegisterAcceptedResponseDto> {
    this.emailOutbox.ensureAvailable();
    const emailNormalized = this.normalizeEmail(email);
    const now = new Date();
    try {
      await this.prisma.$transaction(async (transaction) => {
        const user = await transaction.user.findUnique({
          where: { emailNormalized },
          select: { id: true, emailDisplay: true, isActive: true, emailVerifiedAt: true },
        });
        if (!user || !user.isActive || user.emailVerifiedAt === null) {
          return;
        }
        const latest = await transaction.passwordResetToken.findFirst({
          where: { userId: user.id },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });
        if (latest && now.getTime() - latest.createdAt.getTime() < RESEND_COOLDOWN_MS) {
          return;
        }
        await this.issuePasswordResetEmail(transaction, user.id, user.emailDisplay ?? emailNormalized, now, language);
        await this.audit(transaction, {
          eventType: 'auth.password_reset_requested',
          outcome: 'success',
          targetUserId: user.id,
        });
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    return { message: FORGOT_ACCEPTED_MESSAGE };
  }

  /**
   * Set a new password with a one-time reset token. Also clears a login
   * lock, bumps auth_version (access tokens stop working at once) and
   * revokes every session (password_reset).
   */
  async resetPassword(rawToken: string, newPassword: string): Promise<void> {
    const tokenHash = this.hashToken(rawToken);
    const passwordHash = await this.passwordHasher.hash(newPassword);
    const now = new Date();
    try {
      await this.prisma.$transaction(async (transaction) => {
        const token = await transaction.passwordResetToken.findUnique({
          where: { tokenHash },
          select: { id: true, userId: true, user: { select: { isActive: true } } },
        });
        if (!token || !token.user.isActive) {
          throw new BadRequestException({ code: 'invalid_reset_token', message: INVALID_RESET_TOKEN_MESSAGE });
        }
        const consumed = await transaction.passwordResetToken.updateMany({
          where: { id: token.id, consumedAt: null, revokedAt: null, expiresAt: { gt: now } },
          data: { consumedAt: now },
        });
        if (consumed.count !== 1) {
          throw new BadRequestException({ code: 'invalid_reset_token', message: INVALID_RESET_TOKEN_MESSAGE });
        }
        await transaction.passwordResetToken.updateMany({
          where: { userId: token.userId, consumedAt: null, revokedAt: null },
          data: { revokedAt: now },
        });
        await transaction.user.update({
          where: { id: token.userId },
          data: {
            passwordHash,
            passwordChangedAt: now,
            authVersion: { increment: 1 },
            failedLoginCount: 0,
            lockedUntil: null,
          },
        });
        const revoked = await transaction.session.updateMany({
          where: { userId: token.userId, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'password_reset' },
        });
        await this.audit(transaction, {
          eventType: 'auth.password_reset',
          outcome: 'success',
          actorUserId: token.userId,
          targetUserId: token.userId,
          metadata: { sessionsRevoked: revoked.count },
        });
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  /**
   * Change the password of the signed-in account. A wrong current password
   * gives 400, is audited and counts toward the lockout; while the account is
   * locked the right password gives the same 400 (chapter 77). On success auth_version is bumped and every
   * session, including the current one, is revoked (password_change): the
   * client must sign in again.
   */
  async changePassword(
    principal: { id: string; sessionId: string },
    currentPassword: string,
    newPassword: string,
  ): Promise<void> {
    let stored: { passwordHash: string; lockedUntil: Date | null } | null;
    try {
      stored = await this.prisma.user.findUnique({
        where: { id: principal.id },
        select: { passwordHash: true, lockedUntil: true },
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    if (!stored) {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    const passwordMatches = await this.passwordHasher.verify(stored.passwordHash, currentPassword);
    if (!passwordMatches || isLocked(stored.lockedUntil)) {
      await this.recordFailedLogin(principal.id, stored.lockedUntil, {
        eventType: 'auth.password_change',
        sessionId: principal.sessionId,
      });
      throw new BadRequestException({
        code: 'invalid_current_password',
        message: 'The current password is incorrect.',
      });
    }
    if (currentPassword === newPassword) {
      throw new BadRequestException({
        code: 'password_unchanged',
        message: 'The new password must differ from the current one.',
      });
    }
    const oldHash = stored.passwordHash;
    const passwordHash = await this.passwordHasher.hash(newPassword);
    const now = new Date();
    try {
      await this.prisma.$transaction(async (transaction) => {
        // Compare-and-swap on the old hash: a concurrent change or reset wins once.
        const updated = await transaction.user.updateMany({
          where: { id: principal.id, passwordHash: oldHash },
          data: { passwordHash, passwordChangedAt: now, authVersion: { increment: 1 }, failedLoginCount: 0 },
        });
        if (updated.count !== 1) {
          throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
        }
        const revoked = await transaction.session.updateMany({
          where: { userId: principal.id, revokedAt: null },
          data: { revokedAt: now, revokeReason: 'password_change' },
        });
        await transaction.passwordResetToken.updateMany({
          where: { userId: principal.id, consumedAt: null, revokedAt: null },
          data: { revokedAt: now },
        });
        await this.audit(transaction, {
          eventType: 'auth.password_change',
          outcome: 'success',
          actorUserId: principal.id,
          targetUserId: principal.id,
          sessionId: principal.sessionId,
          metadata: { sessionsRevoked: revoked.count },
        });
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  /**
   * Step-up (chapter 46): re-check the password of the signed-in account and
   * issue a new access token for the SAME session with the claim "sua" (now).
   * Routes marked @RequireStepUp() accept it for STEP_UP_MAX_AGE_SECONDS.
   *
   * A wrong password counts toward the same lockout as login (5 → 15 min), so
   * a stolen access token gives no more password guesses than the login form.
   * While the account is locked even the right password is refused, with the
   * same 400, so the lock cannot be used to confirm a guess. The refresh token
   * is not rotated: the next refresh simply returns a token without "sua".
   */
  async stepUp(
    principal: { id: string; sessionId: string },
    currentPassword: string,
  ): Promise<StepUpResponseDto> {
    this.jwtTokenService.assertConfigured();
    const now = new Date();
    let session: {
      userId: string;
      revokedAt: Date | null;
      absoluteExpiresAt: Date;
      user: {
        passwordHash: string;
        lockedUntil: Date | null;
        authVersion: number;
        isActive: boolean;
        role: string;
        emailDisplay: string | null;
        emailNormalized: string;
      };
    } | null;
    try {
      session = await this.prisma.session.findUnique({
        where: { id: principal.sessionId },
        select: {
          userId: true,
          revokedAt: true,
          absoluteExpiresAt: true,
          user: {
            select: {
              passwordHash: true,
              lockedUntil: true,
              authVersion: true,
              isActive: true,
              role: true,
              emailDisplay: true,
              emailNormalized: true,
            },
          },
        },
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    if (
      !session ||
      session.userId !== principal.id ||
      session.revokedAt !== null ||
      session.absoluteExpiresAt <= now ||
      !session.user.isActive
    ) {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    const user = session.user;
    const passwordMatches = await this.passwordHasher.verify(user.passwordHash, currentPassword);
    if (!passwordMatches || isLocked(user.lockedUntil, now)) {
      await this.recordFailedLogin(principal.id, user.lockedUntil, {
        eventType: 'auth.step_up',
        sessionId: principal.sessionId,
      });
      throw new BadRequestException({
        code: 'invalid_current_password',
        message: 'The current password is incorrect.',
      });
    }

    try {
      await this.prisma.$transaction(async (transaction) => {
        await transaction.user.updateMany({
          where: { id: principal.id, failedLoginCount: { gt: 0 } },
          data: { failedLoginCount: 0 },
        });
        await this.audit(transaction, {
          eventType: 'auth.step_up',
          outcome: 'success',
          actorUserId: principal.id,
          targetUserId: principal.id,
          sessionId: principal.sessionId,
          metadata: { maxAgeSeconds: STEP_UP_MAX_AGE_SECONDS },
        });
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }

    const accessToken = this.jwtTokenService.createAccessToken(principal.id, now, {
      sid: principal.sessionId,
      av: user.authVersion,
      stepUpAt: now,
    });
    return {
      accessToken: accessToken.token,
      tokenType: 'Bearer',
      expiresIn: accessToken.expiresIn,
      expiresAt: accessToken.expiresAt.toISOString(),
      stepUpExpiresAt: new Date(Math.floor(now.getTime() / 1000) * 1000 + STEP_UP_MAX_AGE_SECONDS * 1000).toISOString(),
      user: { email: user.emailDisplay ?? user.emailNormalized, role: user.role },
    };
  }

  /** See recordFailedPassword; the login response stays the generic 401. */
  private async recordFailedLogin(
    userId: string,
    lockedUntil: Date | null,
    source: { eventType: string; sessionId?: string } = { eventType: 'auth.login' },
  ): Promise<void> {
    try {
      await recordFailedPassword(this.prisma, (event) => this.auditQuietly(event), userId, lockedUntil, source);
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  /**
   * Exchange a refresh token for a new access token and a new refresh
   * token (rotation). The token is "<sessionId>.<secret>"; the session keeps
   * only the SHA-256 of the current token. A token of a live session whose
   * hash no longer matches is an old, already-rotated token being replayed:
   * the whole session is revoked (refresh_reuse). Rotation never extends
   * the absolute expiry set at login.
   */
  async refresh(rawToken: string): Promise<IssuedLoginResponse> {
    this.jwtTokenService.assertConfigured();
    const parsed = parseRefreshToken(rawToken);
    if (!parsed) {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    const presentedHash = this.hashToken(rawToken);
    const now = new Date();
    const newToken = `${parsed.sessionId}.${randomBytes(32).toString('base64url')}`;
    const newHash = this.hashToken(newToken);

    let outcome:
      | { kind: 'ok'; userId: string; authVersion: number; email: string; role: string }
      | { kind: 'invalid' }
      | { kind: 'reuse' };
    try {
      outcome = await this.prisma.$transaction(async (transaction) => {
        const session = await transaction.session.findUnique({
          where: { id: parsed.sessionId },
          select: {
            userId: true,
            refreshTokenHash: true,
            revokedAt: true,
            absoluteExpiresAt: true,
            user: {
              select: {
                emailNormalized: true, emailDisplay: true, role: true, isActive: true,
                emailVerifiedAt: true, authVersion: true,
              },
            },
          },
        });
        if (!session || session.revokedAt !== null || session.absoluteExpiresAt <= now) {
          return { kind: 'invalid' as const };
        }
        const revoke = async (reason: string) => {
          await transaction.session.updateMany({
            where: { id: parsed.sessionId, revokedAt: null },
            data: { revokedAt: now, revokeReason: reason },
          });
        };
        if (!sameHash(session.refreshTokenHash, presentedHash)) {
          await revoke('refresh_reuse');
          await this.audit(transaction, {
            eventType: 'auth.refresh_reuse_detected',
            outcome: 'blocked',
            targetUserId: session.userId,
            sessionId: parsed.sessionId,
          });
          return { kind: 'reuse' as const };
        }
        if (!session.user.isActive || session.user.emailVerifiedAt === null) {
          await revoke('account_disabled');
          return { kind: 'invalid' as const };
        }
        // Compare-and-swap on the old hash: of two concurrent refreshes with
        // the same token only one rotates; the other is treated as reuse.
        const rotated = await transaction.session.updateMany({
          where: { id: parsed.sessionId, refreshTokenHash: presentedHash, revokedAt: null },
          data: { refreshTokenHash: newHash, lastUsedAt: now },
        });
        if (rotated.count !== 1) {
          // Lost the race to a concurrent refresh with the same token.
          await revoke('refresh_reuse');
          await this.audit(transaction, {
            eventType: 'auth.refresh_reuse_detected',
            outcome: 'blocked',
            targetUserId: session.userId,
            sessionId: parsed.sessionId,
            metadata: { concurrent: true },
          });
          return { kind: 'reuse' as const };
        }
        return {
          kind: 'ok' as const,
          userId: session.userId,
          authVersion: session.user.authVersion,
          email: session.user.emailDisplay ?? session.user.emailNormalized,
          role: session.user.role,
        };
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    if (outcome.kind !== 'ok') {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    const accessToken = this.jwtTokenService.createAccessToken(outcome.userId, now, {
      sid: parsed.sessionId,
      av: outcome.authVersion,
    });
    return {
      accessToken: accessToken.token,
      refreshToken: newToken,
      tokenType: 'Bearer',
      expiresIn: accessToken.expiresIn,
      expiresAt: accessToken.expiresAt.toISOString(),
      user: { email: outcome.email, role: outcome.role },
    };
  }

  /**
   * Revoke the session of a refresh token. Idempotent and silent: unknown,
   * expired or already-revoked tokens give the same 204.
   */
  async logout(rawToken: string): Promise<void> {
    const parsed = parseRefreshToken(rawToken);
    if (!parsed) return;
    const now = new Date();
    try {
      await this.prisma.$transaction(async (transaction) => {
        const revoked = await transaction.session.updateMany({
          where: { id: parsed.sessionId, refreshTokenHash: this.hashToken(rawToken), revokedAt: null },
          data: { revokedAt: now, revokeReason: 'logout' },
        });
        if (revoked.count === 1) {
          const session = await transaction.session.findUnique({
            where: { id: parsed.sessionId },
            select: { userId: true },
          });
          await this.audit(transaction, {
            eventType: 'auth.logout',
            outcome: 'success',
            actorUserId: session?.userId ?? null,
            targetUserId: session?.userId ?? null,
            sessionId: parsed.sessionId,
          });
        }
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  /** Current account summary (no health or credential data). */
  async me(userId: string): Promise<AccountSummaryDto> {
    let user;
    try {
      user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true, emailNormalized: true, emailDisplay: true, role: true,
          emailVerifiedAt: true, createdAt: true, lastLoginAt: true,
        },
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
    if (!user) {
      throw new UnauthorizedException({ code: 'session_invalid', message: INVALID_SESSION_MESSAGE });
    }
    return {
      id: user.id,
      email: user.emailDisplay ?? user.emailNormalized,
      role: user.role,
      emailVerified: user.emailVerifiedAt !== null,
      createdAt: user.createdAt.toISOString(),
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    };
  }

  private async audit(
    client: Pick<Prisma.TransactionClient, 'auditEvent'>,
    event: {
      eventType: string;
      outcome: 'success' | 'failure' | 'blocked';
      actorUserId?: string | null;
      targetUserId?: string | null;
      sessionId?: string | null;
      metadata?: Prisma.InputJsonObject;
    },
  ): Promise<void> {
    await client.auditEvent.create({
      data: {
        id: randomUUID(),
        actorUserId: event.actorUserId ?? null,
        targetUserId: event.targetUserId ?? null,
        sessionId: event.sessionId ?? null,
        eventType: event.eventType,
        outcome: event.outcome,
        metadata: event.metadata ?? {},
      },
    });
  }

  /** Audit outside a transaction; a failing audit write never changes the HTTP outcome. */
  private async auditQuietly(event: Parameters<AuthService['audit']>[1]): Promise<void> {
    try {
      await this.audit(this.prisma, event);
    } catch {
      this.logger.warn(`Audit write failed (${event.eventType}).`);
    }
  }

  /**
   * The link proves access to the mailbox, the password proves that the same
   * person registered (L6, ch.84). A wrong password leaves the link usable.
   */
  async verifyEmail(rawToken: string, password: string): Promise<void> {
    const tokenHash = this.hashToken(rawToken);
    const now = new Date();

    try {
      await this.prisma.$transaction(async (transaction) => {
        const token = await transaction.emailVerificationToken.findUnique({
          where: { tokenHash },
          select: {
            id: true,
            userId: true,
            expiresAt: true,
            consumedAt: true,
            revokedAt: true,
            user: { select: { passwordHash: true } },
          },
        });

        if (
          !token ||
          token.consumedAt !== null ||
          token.revokedAt !== null ||
          token.expiresAt <= now
        ) {
          throw new BadRequestException({ code: 'invalid_verification_token', message: 'Invalid verification token.' });
        }
        const { passwordHash } = token.user;
        if (!(await this.passwordHasher.verify(passwordHash, password))) {
          throw this.verificationPasswordMismatch();
        }

        const consumed = await transaction.emailVerificationToken.updateMany({
          where: {
            id: token.id,
            consumedAt: null,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { consumedAt: now },
        });

        if (consumed.count !== 1) {
          throw new BadRequestException({ code: 'invalid_verification_token', message: 'Invalid verification token.' });
        }

        const verified = await transaction.user.updateMany({
          where: {
            id: token.userId,
            emailVerifiedAt: null,
            // The password that was checked: another registration may have just replaced it.
            passwordHash,
          },
          data: { emailVerifiedAt: now },
        });

        if (verified.count !== 1) {
          throw new BadRequestException({ code: 'invalid_verification_token', message: 'Invalid verification token.' });
        }
      });
    } catch (error) {
      this.throwIfDatabaseUnavailable(error);
      throw error;
    }
  }

  private verificationPasswordMismatch() {
    return new BadRequestException({
      code: 'verification_password_mismatch',
      message: 'The password is not the one of the latest registration of this address.',
    });
  }

  private hashToken(token: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      createHash('sha256').update(token, 'utf8').digest(),
    );
  }

  private normalizeEmail(email: string): string {
    return email.trim().normalize('NFC').toLowerCase();
  }

  private canLogin(
    user: Pick<
      LockedLoginUser,
      'isActive' | 'emailVerifiedAt' | 'lockedUntil'
    >,
    now: Date,
  ): boolean {
    return (
      user.isActive &&
      user.emailVerifiedAt !== null &&
      (user.lockedUntil === null || user.lockedUntil <= now)
    );
  }

  private registrationAccepted(): RegisterAcceptedResponseDto {
    return { message: REGISTRATION_ACCEPTED_MESSAGE };
  }

  private isEmailUniqueViolation(error: unknown): boolean {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== 'P2002'
    ) {
      return false;
    }

    // Prisma 7 with a driver adapter has no `meta.target` (ch.80). On
    // PostgreSQL the constraint is reported by its index name.
    const adapterError = error.meta?.driverAdapterError as
      | { cause?: { constraint?: { index?: unknown; fields?: unknown } } }
      | undefined;
    const constraint = adapterError?.cause?.constraint;
    return (
      constraint?.index === 'users_email_normalized_key' ||
      (Array.isArray(constraint?.fields) &&
        constraint.fields.includes('email_normalized'))
    );
  }

  private throwIfDatabaseUnavailable(error: unknown): void {
    if (error instanceof Prisma.PrismaClientInitializationError) {
      throw new ServiceUnavailableException();
    }

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      DATABASE_UNAVAILABLE_CODES.has(error.code)
    ) {
      throw new ServiceUnavailableException();
    }
  }
}
