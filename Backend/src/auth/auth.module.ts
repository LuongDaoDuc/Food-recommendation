import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import {
  RATE_LIMIT_STORE_KIND,
  RateLimiter,
  RateLimitGuard,
  rateLimitStoreFromConfig,
  SharedRateLimiter,
} from '../common/rate-limit';
import { PrismaModule } from '../prisma/prisma.module';
import { AccessGuard } from './access.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AccountService } from './account.service';
import { DevLogEmailVerificationOutbox } from './dev-log-email-outbox';
import {
  EMAIL_VERIFICATION_OUTBOX,
  EmailVerificationOutbox,
  PendingEmailVerificationOutbox,
} from './email-verification-outbox';
import { EncryptedEmailOutbox } from './email/encrypted-email-outbox';
import {
  EMAIL_DELIVERY_CONTEXT,
  EmailDeliveryContext,
  EmailOutboxWorker,
} from './email/email-outbox-worker.service';
import { SmtpMailTransport } from './email/mail-transport';
import { OutboxCrypto, parseOutboxKey } from './email/outbox-crypto';
import { GuestController } from './guest.controller';
import { GuestSessionService } from './guest-session.service';
import { GuestCleanupService } from './guest-cleanup.service';
import { AuditCleanupService } from './audit-cleanup.service';
import { SessionCleanupService } from './session-cleanup.service';
import { JwtTokenService } from './jwt-token.service';
import { PasswordHasher } from './password-hasher.service';
import { SessionValidator } from './session-validator.service';

@Module({
  imports: [PrismaModule],
  controllers: [AuthController, GuestController],
  exports: [
    AuthService, JwtTokenService, SessionValidator, GuestSessionService, RateLimiter, SharedRateLimiter, RateLimitGuard,
    // Ch.132: the support module e-mails a guest the answer through the same outbox.
    EMAIL_VERIFICATION_OUTBOX,
  ],
  providers: [
    AuthService,
    AccountService,
    JwtTokenService,
    SessionValidator,
    GuestSessionService,
    GuestCleanupService,
    AuditCleanupService,
    SessionCleanupService,
    RateLimiter,
    {
      // RATE_LIMIT_STORE: postgres (default, shared by all instances) | memory.
      provide: RATE_LIMIT_STORE_KIND,
      inject: [ConfigService],
      useFactory: rateLimitStoreFromConfig,
    },
    SharedRateLimiter,
    RateLimitGuard,
    PasswordHasher,
    // One global guard decides access for every route (see access.ts).
    { provide: APP_GUARD, useClass: AccessGuard },
    {
      // EMAIL_DELIVERY=smtp: SMTP settings + outbox key, consumed by the
      // worker below; null for the other modes (worker stays idle).
      provide: EMAIL_DELIVERY_CONTEXT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): EmailDeliveryContext | null => {
        if (config.get<string>('EMAIL_DELIVERY') !== 'smtp') return null;
        return {
          crypto: new OutboxCrypto(
            parseOutboxKey(config.getOrThrow<string>('EMAIL_OUTBOX_KEY')),
            config.get<string>('EMAIL_OUTBOX_KEY_ID', 'env-v1'),
          ),
          transport: new SmtpMailTransport({
            host: config.getOrThrow<string>('SMTP_HOST'),
            port: Number(config.get('SMTP_PORT', 587)),
            secure: config.get('SMTP_SECURE') === true || config.get('SMTP_SECURE') === 'true',
            user: config.get<string>('SMTP_USER'),
            password: config.get<string>('SMTP_PASSWORD'),
            from: config.getOrThrow<string>('EMAIL_FROM'),
          }),
          publicUrl: config.get<string>('APP_PUBLIC_URL', 'http://localhost:5173'),
          timeZone: config.get<string>('APP_TIME_ZONE', 'Asia/Ho_Chi_Minh'),
          intervalMs: Number(config.get('EMAIL_WORKER_INTERVAL_MS', 5000)),
        };
      },
    },
    EmailOutboxWorker,
    {
      // smtp: encrypted outbox row, delivered by EmailOutboxWorker.
      // dev-log (development only): token printed to the server log.
      // disabled: registration / reset fail closed with 503.
      provide: EMAIL_VERIFICATION_OUTBOX,
      inject: [ConfigService, EMAIL_DELIVERY_CONTEXT],
      useFactory: (config: ConfigService, delivery: EmailDeliveryContext | null): EmailVerificationOutbox => {
        if (delivery) return new EncryptedEmailOutbox(delivery.crypto);
        return config.get<string>('EMAIL_DELIVERY') === 'dev-log'
          ? new DevLogEmailVerificationOutbox(config.get<string>('NODE_ENV'))
          : new PendingEmailVerificationOutbox();
      },
    },
  ],
})
export class AuthModule {}
