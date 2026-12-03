import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class AccountSessionDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ nullable: true, type: String, example: 'Chrome · Windows', description: 'From the login User-Agent.' })
  deviceLabel!: string | null;

  @ApiProperty({ description: 'Sign-in time (ISO 8601).' })
  createdAt!: string;

  @ApiProperty({ description: 'Last refresh of this session (ISO 8601).' })
  lastUsedAt!: string;

  @ApiProperty({ description: 'Absolute expiry, 7 days after sign-in (ISO 8601).' })
  expiresAt!: string;

  @ApiProperty({ description: 'True for the session that made this request.' })
  current!: boolean;
}

export class AccountSessionListDto {
  @ApiProperty({ type: [AccountSessionDto] })
  items!: AccountSessionDto[];
}

export class RevokedSessionsDto {
  @ApiProperty({ example: 2 })
  revoked!: number;
}

export class DeleteAccountDto {
  @ApiProperty({ maxLength: 128, writeOnly: true, description: 'Current password (re-authentication).' })
  @IsString()
  @MaxLength(128)
  currentPassword!: string;
}
