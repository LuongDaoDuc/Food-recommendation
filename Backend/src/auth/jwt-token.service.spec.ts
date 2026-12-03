import { ServiceUnavailableException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { JwtTokenService } from './jwt-token.service';

const TEST_SECRET = 'test-only-jwt-secret-with-at-least-32-bytes';
const ISSUED_AT = new Date('2026-11-25T02:00:00.000Z');
const CLAIMS = { sid: '6f0b3c1e-2d4a-4b8c-9e7f-1a2b3c4d5e6f', av: 1 };

describe('JwtTokenService', () => {
  it('creates a verifiable HS256 token that expires after 15 minutes', () => {
    const configService = {
      get: jest.fn().mockReturnValue(TEST_SECRET),
    };
    const service = new JwtTokenService(configService as never);

    const result = service.createAccessToken(
      'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2',
      ISSUED_AT,
      CLAIMS,
    );
    const [encodedHeader, encodedPayload, signature] = result.token.split('.');
    const unsignedToken = `${encodedHeader}.${encodedPayload}`;
    const expectedSignature = createHmac('sha256', TEST_SECRET)
      .update(unsignedToken)
      .digest('base64url');
    const header = JSON.parse(
      Buffer.from(encodedHeader, 'base64url').toString('utf8'),
    );
    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    );

    expect(signature).toBe(expectedSignature);
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload.sub).toBe('b5fc0f38-11a1-4f98-b82e-900cda0f6fa2');
    expect(payload.sid).toBe(CLAIMS.sid);
    expect(payload.av).toBe(1);
    expect(payload.exp - payload.iat).toBe(900);
    expect(result.expiresIn).toBe(900);
    expect(result.expiresAt.toISOString()).toBe(
      new Date(payload.exp * 1000).toISOString(),
    );
  });

  it('verifies its own tokens and rejects tampered, foreign or expired ones', () => {
    const service = new JwtTokenService({
      get: jest.fn().mockReturnValue(TEST_SECRET),
    } as never);
    const subject = 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2';
    const { token } = service.createAccessToken(subject, ISSUED_AT, CLAIMS);
    const withinLifetime = new Date(ISSUED_AT.getTime() + 60_000);

    expect(service.verifyAccessToken(token, withinLifetime)).toEqual({ sub: subject, ...CLAIMS });
    expect(
      service.verifyAccessToken(token, new Date(ISSUED_AT.getTime() + 901_000)),
    ).toBeNull();

    const [header, payload, signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ sub: subject, iat: 0, exp: 9999999999 }),
    ).toString('base64url');
    expect(
      service.verifyAccessToken(`${header}.${forgedPayload}.${signature}`, withinLifetime),
    ).toBeNull();

    const other = new JwtTokenService({
      get: jest.fn().mockReturnValue('another-secret-with-at-least-32-bytes!!'),
    } as never);
    expect(other.verifyAccessToken(token, withinLifetime)).toBeNull();
    expect(service.verifyAccessToken('not-a-token', withinLifetime)).toBeNull();
    expect(service.verifyAccessToken(`${header}.${payload}.`, withinLifetime)).toBeNull();
  });

  it('rejects correctly signed tokens without session claims (issued before sessions were checked)', () => {
    const service = new JwtTokenService({ get: jest.fn().mockReturnValue(TEST_SECRET) } as never);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({
      sub: 'b5fc0f38-11a1-4f98-b82e-900cda0f6fa2',
      iat: Math.floor(ISSUED_AT.getTime() / 1000),
      exp: Math.floor(ISSUED_AT.getTime() / 1000) + 900,
    })).toString('base64url');
    const signature = createHmac('sha256', TEST_SECRET).update(`${header}.${payload}`).digest('base64url');
    expect(service.verifyAccessToken(`${header}.${payload}.${signature}`, ISSUED_AT)).toBeNull();
  });

  it('fails closed when the JWT secret is missing or too short', () => {
    for (const secret of [undefined, 'too-short']) {
      const service = new JwtTokenService({
        get: jest.fn().mockReturnValue(secret),
      } as never);

      expect(() => service.assertConfigured()).toThrow(
        ServiceUnavailableException,
      );
    }
  });
});
