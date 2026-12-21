import { ApiProperty } from '@nestjs/swagger';
import { IsBoolean, IsIn } from 'class-validator';
import { EMAIL_LANGUAGES } from '../../auth/email/email-templates';

export class EmailPreferencesDto {
  @ApiProperty({ description: 'E-mail on the last day of a meal plan, unless the next plan is made (off by default; ch.158).' })
  planReminder!: boolean;

  @ApiProperty({ enum: EMAIL_LANGUAGES })
  language!: 'en' | 'vi';
}

export class SetEmailPreferencesDto {
  @ApiProperty()
  @IsBoolean()
  planReminder!: boolean;

  @ApiProperty({ enum: EMAIL_LANGUAGES, description: 'Language of the e-mails (usually the language of the page).' })
  @IsIn(EMAIL_LANGUAGES)
  language!: 'en' | 'vi';
}
