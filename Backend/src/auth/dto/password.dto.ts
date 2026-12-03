import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { IsNewPassword } from '../password-policy';

export class ResetPasswordDto {
  @ApiProperty({ example: '43-character-base64url-reset-token' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;

  @IsNewPassword()
  newPassword!: string;
}

export class ChangePasswordDto {
  @ApiProperty({ maxLength: 128, writeOnly: true })
  @IsString()
  @MaxLength(128)
  currentPassword!: string;

  @IsNewPassword()
  newPassword!: string;
}
