import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { EMAIL_LANGUAGES, EmailLanguage } from '../email/email-templates';
import { IsNewPassword } from '../password-policy';

export class RegisterDto {
  @ApiProperty({ example: 'user@example.com', maxLength: 254 })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @IsNewPassword()
  password!: string;

  @ApiPropertyOptional({ enum: EMAIL_LANGUAGES, default: 'en', description: 'Language of the e-mail (ch.95).' })
  @IsOptional()
  @IsIn(EMAIL_LANGUAGES)
  language?: EmailLanguage;
}
