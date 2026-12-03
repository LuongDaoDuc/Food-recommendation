import { Injectable } from '@nestjs/common';
import { withDatabase } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { AccessTokenClaims } from './jwt-token.service';

export interface ValidatedPrincipal {
  id: string;
  role: string;
  sessionId: string;
  /** From the access token's "sua" claim (POST /auth/step-up); absent otherwise. */
  stepUpAt?: Date;
}

/**
 * Database check behind every protected request (design chapter 8: the API
 * reads trusted account state instead of trusting the token alone).
 * One primary-key lookup: the session must exist, belong to the subject,
 * be neither revoked nor past its absolute expiry, and the account must be
 * active with the same auth_version as when the token was issued.
 */
@Injectable()
export class SessionValidator {
  constructor(private readonly prisma: PrismaService) {}

  async validate(claims: AccessTokenClaims, now: Date = new Date()): Promise<ValidatedPrincipal | null> {
    const session = await withDatabase(() =>
      this.prisma.session.findUnique({
        where: { id: claims.sid },
        select: {
          userId: true,
          revokedAt: true,
          absoluteExpiresAt: true,
          user: { select: { isActive: true, authVersion: true, role: true } },
        },
      }),
    );
    if (
      !session ||
      session.userId !== claims.sub ||
      session.revokedAt !== null ||
      session.absoluteExpiresAt <= now ||
      !session.user.isActive ||
      session.user.authVersion !== claims.av
    ) {
      return null;
    }
    return {
      id: claims.sub,
      role: session.user.role,
      sessionId: claims.sid,
      ...(claims.sua ? { stepUpAt: new Date(claims.sua * 1000) } : {}),
    };
  }
}
