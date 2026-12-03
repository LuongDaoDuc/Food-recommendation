import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINIMUM_SECRET_BYTES = 32;

export interface SignedAccessToken {
  token: string;
  expiresAt: Date;
  expiresIn: number;
}

/** Claims tying an access token to one session and one auth_version. */
export interface AccessTokenClaims {
  sub: string;
  /** Session ID (auth.sessions.id); logout/revocation ends the token. */
  sid: string;
  /** users.auth_version at issue time; bumping it invalidates the token. */
  av: number;
  /**
   * Step-up time (chapter 46, like OIDC auth_time): epoch seconds when the
   * password was re-checked by POST /auth/step-up. Absent on tokens from
   * login/refresh, so a refresh never carries a step-up forward.
   */
  sua?: number;
}

@Injectable()
export class JwtTokenService {
  constructor(private readonly configService: ConfigService) {}

  assertConfigured(): void {
    this.getSigningKey();
  }

  createAccessToken(
    subject: string,
    issuedAt: Date,
    claims: { sid: string; av: number; stepUpAt?: Date },
  ): SignedAccessToken {
    const issuedAtSeconds = Math.floor(issuedAt.getTime() / 1000);
    const expiresAtSeconds = issuedAtSeconds + ACCESS_TOKEN_TTL_SECONDS;
    const header = this.encodeJson({ alg: 'HS256', typ: 'JWT' });
    const payload = this.encodeJson({
      sub: subject,
      sid: claims.sid,
      av: claims.av,
      ...(claims.stepUpAt ? { sua: Math.floor(claims.stepUpAt.getTime() / 1000) } : {}),
      iat: issuedAtSeconds,
      exp: expiresAtSeconds,
    });
    const unsignedToken = `${header}.${payload}`;
    const signature = createHmac('sha256', this.getSigningKey())
      .update(unsignedToken)
      .digest('base64url');

    return {
      token: `${unsignedToken}.${signature}`,
      expiresAt: new Date(expiresAtSeconds * 1000),
      expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    };
  }

  /**
   * Verify an access token created by {@link createAccessToken}.
   * Returns its claims, or null when the token is malformed, has an invalid
   * signature, lacks the session claims, or has expired. Session and
   * account state are checked separately against the database.
   */
  verifyAccessToken(token: string, now: Date = new Date()): AccessTokenClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
      return null;
    }
    const [encodedHeader, encodedPayload, signature] = parts;
    const expected = createHmac('sha256', this.getSigningKey())
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest();
    const supplied = Buffer.from(signature, 'base64url');
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      return null;
    }

    const header = this.decodeJson(encodedHeader);
    const payload = this.decodeJson(encodedPayload);
    if (header?.alg !== 'HS256' || header.typ !== 'JWT' || !payload) {
      return null;
    }
    const { sub, sid, av, exp, sua, iat } = payload;
    if (
      typeof sub !== 'string' ||
      !UUID_PATTERN.test(sub) ||
      typeof sid !== 'string' ||
      !UUID_PATTERN.test(sid) ||
      typeof av !== 'number' ||
      !Number.isInteger(av) ||
      av < 1 ||
      typeof exp !== 'number' ||
      exp * 1000 <= now.getTime()
    ) {
      return null;
    }
    // A malformed step-up claim is dropped (the token stays a plain token).
    const stepUp =
      typeof sua === 'number' && Number.isInteger(sua) && sua > 0 && (typeof iat !== 'number' || sua <= iat)
        ? { sua }
        : {};
    return { sub, sid, av, ...stepUp };
  }

  private decodeJson(value: string): Record<string, unknown> | null {
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(value, 'base64url').toString('utf8'),
      );
      return parsed !== null && typeof parsed === 'object'
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  private getSigningKey(): Buffer {
    const secret = this.configService.get<string>('JWT_SECRET');
    if (
      typeof secret !== 'string' ||
      secret.trim().length === 0 ||
      Buffer.byteLength(secret, 'utf8') < MINIMUM_SECRET_BYTES
    ) {
      throw new ServiceUnavailableException();
    }

    return Buffer.from(secret, 'utf8');
  }

  private encodeJson(value: object): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  }
}
