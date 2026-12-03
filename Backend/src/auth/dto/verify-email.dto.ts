import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({ example: '43-character-base64url-verification-token' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43}$/)
  token!: string;

  @ApiProperty({
    minLength: 1, maxLength: 128,
    description: 'The password chosen at the latest registration of this address. The owner of the mailbox must know '
      + 'it, so a link cannot activate an account that somebody else registered with their address.',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}
