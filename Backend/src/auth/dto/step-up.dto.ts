import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';
import { LoginUserProfileDto } from './login-response.dto';

export class StepUpDto {
  @ApiProperty({ maxLength: 128, writeOnly: true, description: 'Current password (re-authentication).' })
  @IsString()
  @MaxLength(128)
  currentPassword!: string;
}

/** A new access token for the same session, carrying the step-up time. No refresh token. */
export class StepUpResponseDto {
  @ApiProperty({ description: 'Signed HS256 JWT access token with the step-up claim "sua".' })
  accessToken!: string;

  @ApiProperty({ enum: ['Bearer'], example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({ example: 900 })
  expiresIn!: number;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ format: 'date-time', description: 'Sensitive admin actions are accepted until this time.' })
  stepUpExpiresAt!: string;

  @ApiProperty({ type: LoginUserProfileDto })
  user!: LoginUserProfileDto;
}
