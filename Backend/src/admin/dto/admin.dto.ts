import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ROLES } from '../../auth/access';
import { ML_STATES, MlState } from '../../ml/ml.types';

export const USER_STATUS_FILTERS = ['active', 'disabled', 'locked', 'unverified'] as const;

export type UserStatus = (typeof USER_STATUS_FILTERS)[number];

export class ListUsersQueryDto {
  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ description: 'Part of the e-mail address (case-insensitive).', maxLength: 100 })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @Length(1, 100)
  q?: string;

  @ApiPropertyOptional({ enum: ROLES })
  @IsOptional()
  @IsIn(ROLES)
  role?: string;

  @ApiPropertyOptional({
    enum: USER_STATUS_FILTERS,
    description: 'The first that applies: disabled, locked, unverified, active (each account is in one group).',
  })
  @IsOptional()
  @IsIn(USER_STATUS_FILTERS)
  status?: UserStatus;

  @ApiPropertyOptional({ enum: ['true'], description: 'Only accounts that let administrators view their health data (ch.130).' })
  @IsOptional()
  @IsIn(['true'])
  sharesHealth?: 'true';

  @ApiPropertyOptional({ enum: ['free', 'premium'], description: 'Free or Premium now (ch.144); Admin accounts are always Free.' })
  @IsOptional()
  @IsIn(['free', 'premium'])
  tier?: 'free' | 'premium';
}

/** Every administrative change carries a reason that goes to the audit log. */
class ReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 200, example: 'Spam reports' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(3, 200)
  @Matches(/\S/)
  reason!: string;
}

export class UpdateUserStatusDto extends ReasonDto {
  @ApiProperty({ description: 'false disables the account and ends all its sessions.' })
  @IsBoolean()
  isActive!: boolean;
}

export class UpdateUserRoleDto extends ReasonDto {
  @ApiProperty({ enum: ROLES })
  @IsIn(ROLES)
  role!: string;
}

export class AdminReasonDto extends ReasonDto {}

export class AuditQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Events where this user is actor or target.' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ example: 'admin.', description: 'Event type prefix.' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^[a-z_.]+$/)
  type?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 10000, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

/** Ch.171: what disabling an account or making it an administrator leaves unused. */
export class AdminUserPremiumDto {
  @ApiProperty({ format: 'date-time', description: 'End of the last period not refunded.' }) until!: string;
  @ApiProperty({ description: 'Unused part of the paid periods, as refunds suggest (whole days, rounded down).' }) refundableVnd!: number;
}

export class AdminUserDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() email!: string;
  @ApiProperty({ enum: ROLES }) role!: string;
  @ApiProperty() isActive!: boolean;
  @ApiProperty() emailVerified!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'Null once the lock has ended.' })
  lockedUntil!: string | null;
  @ApiProperty() activeSessions!: number;
  @ApiProperty({ description: 'The person lets administrators view their health data (ch.130).' }) sharesHealth!: boolean;
  @ApiProperty({ enum: ['free', 'premium'], description: 'A Premium period in force now (ch.144).' }) tier!: 'free' | 'premium';
  @ApiProperty({
    nullable: true, type: AdminUserPremiumDto,
    description: 'Ch.171: Premium not over yet (in force or bought ahead); null when there is none.',
  })
  premium!: AdminUserPremiumDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) lastLoginAt!: string | null;
}

export class AdminUserListDto {
  @ApiProperty({ type: [AdminUserDto] }) items!: AdminUserDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class AuditEventDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) occurredAt!: string;
  @ApiProperty() eventType!: string;
  @ApiProperty({ enum: ['success', 'failure', 'blocked'] }) outcome!: string;
  @ApiProperty({ nullable: true, type: String }) actorUserId!: string | null;
  @ApiProperty({ nullable: true, type: String }) targetUserId!: string | null;
  @ApiProperty({ nullable: true, type: String, description: 'Null when there is no actor or the account was deleted.' })
  actorEmail!: string | null;
  @ApiProperty({ nullable: true, type: String }) targetEmail!: string | null;
  @ApiProperty({ type: Object }) metadata!: unknown;
}

export class AuditEventListDto {
  @ApiProperty({ type: [AuditEventDto] }) items!: AuditEventDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

/** State of the recommendation (ML) service as seen by this Backend (chapter 77). */
export class AdminMlStatusDto {
  @ApiProperty({
    enum: ML_STATES,
    description: 'failed: its data did not load, restart it. unreachable: no valid answer within 3 seconds.',
  })
  status!: MlState;
  @ApiProperty({ nullable: true, type: Number, description: 'Recipes in the catalogue; null unless ready.' })
  recipes!: number | null;
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
}

// ---- e-mail outbox (ch.42) -------------------------------------------------
export const OUTBOX_STATUSES = [
  'pending', 'processing', 'retry_wait', 'sent', 'dead_letter', 'expired', 'cancelled',
] as const;
export const OUTBOX_MESSAGE_TYPES = ['verify_email', 'password_reset', 'support_reply', 'plan_reminder'] as const;
/** Failed deliveries an admin may answer with a fresh link. */
export const OUTBOX_RESENDABLE = ['dead_letter', 'expired'] as const;

export class EmailOutboxQueryDto {
  @ApiPropertyOptional({ enum: OUTBOX_STATUSES, description: 'Omit for every status.' })
  @IsOptional()
  @IsIn(OUTBOX_STATUSES)
  status?: string;

  @ApiPropertyOptional({ enum: OUTBOX_MESSAGE_TYPES })
  @IsOptional()
  @IsIn(OUTBOX_MESSAGE_TYPES)
  type?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ minimum: 1, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

/** Delivery metadata only: never the recipient payload, ciphertext or token. */
export class EmailOutboxItemDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String, description: 'null: answer to a guest (ch.132).' })
  userId!: string | null;
  @ApiProperty({
    nullable: true, type: String,
    description: 'Current account address (not the encrypted payload); null for an answer to a guest.',
  })
  email!: string | null;
  @ApiProperty({ enum: OUTBOX_MESSAGE_TYPES }) messageType!: string;
  @ApiProperty({ enum: OUTBOX_STATUSES }) status!: string;
  @ApiProperty() attemptCount!: number;
  @ApiProperty() maxAttempts!: number;
  @ApiProperty({ nullable: true, type: String }) lastErrorCode!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ format: 'date-time' }) nextAttemptAt!: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' }) finishedAt!: string | null;
  @ApiProperty({ format: 'date-time' }) payloadExpiresAt!: string;
  @ApiProperty({ description: 'Encrypted payload already deleted.' }) payloadPurged!: boolean;
  @ApiProperty({ description: 'dead_letter/expired and no newer message of the same type for this user.' })
  resendable!: boolean;
}

export class EmailOutboxListDto {
  @ApiProperty({ type: [EmailOutboxItemDto] }) items!: EmailOutboxItemDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}

export class ErrorCodeCountDto {
  @ApiProperty({ nullable: true, type: String }) code!: string | null;
  @ApiProperty() count!: number;
}

export class EmailOutboxSummaryDto {
  @ApiProperty({ type: Object, description: 'Row count per status (every status present, 0 if none).' })
  byStatus!: Record<string, number>;
  @ApiProperty() deadLetterLast24h!: number;
  @ApiProperty({ type: [ErrorCodeCountDto], description: 'last_error_code of dead_letter rows, most frequent first.' })
  deadLetterErrors!: ErrorCodeCountDto[];
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'Oldest pending/retry_wait row.' })
  oldestWaitingAt!: string | null;
}

export class EmailResendResultDto {
  @ApiProperty({ format: 'uuid' }) previousOutboxId!: string;
  @ApiProperty({ type: EmailOutboxItemDto }) outbox!: EmailOutboxItemDto;
}

export class AdminStatsDto {
  @ApiProperty() users!: number;
  @ApiProperty() admins!: number;
  @ApiProperty() active!: number;
  @ApiProperty() disabled!: number;
  @ApiProperty() unverified!: number;
  @ApiProperty() lockedNow!: number;
  @ApiProperty() activeSessions!: number;
  @ApiProperty() mealPlans!: number;
  @ApiProperty() ratings!: number;
  @ApiProperty() auditEventsLast24h!: number;
  @ApiProperty({ description: 'auth.email_outbox rows in dead_letter.' }) emailDeadLetter!: number;
}
