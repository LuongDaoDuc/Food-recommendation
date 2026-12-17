import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, MaxLength } from 'class-validator';
import { EMAIL_LANGUAGES, EmailLanguage } from '../email/email-templates';

export class ResendVerificationDto {
  @ApiProperty({ example: 'user@example.com', maxLength: 254 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiPropertyOptional({ enum: EMAIL_LANGUAGES, default: 'en', description: 'Language of the e-mail (ch.95).' })
  @IsOptional()
  @IsIn(EMAIL_LANGUAGES)
  language?: EmailLanguage;
}
