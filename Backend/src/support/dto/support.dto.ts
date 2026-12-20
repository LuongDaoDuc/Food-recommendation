import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { EMAIL_LANGUAGES, EmailLanguage } from '../../auth/email/email-templates';
import { PageQueryDto } from '../../recipe-reports/dto/recipe-report.dto';
import { SUPPORT_CATEGORIES, SUPPORT_STATUSES, SupportCategory, SupportStatus } from '../support';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class SupportMessageInputDto {
  @ApiProperty({ minLength: 5, maxLength: 2000 })
  @Transform(trim)
  @IsString()
  @Length(5, 2000)
  message!: string;
}

export class CreateSupportTicketDto extends SupportMessageInputDto {
  @ApiProperty({ minLength: 3, maxLength: 150 })
  @Transform(trim)
  @IsString()
  @Length(3, 150)
  @Matches(/\S/)
  subject!: string;

  @ApiProperty({ enum: SUPPORT_CATEGORIES })
  @IsIn(SUPPORT_CATEGORIES)
  category!: SupportCategory;

  @ApiPropertyOptional({
    maxLength: 254,
    description: 'Guests only, and required for them: the answer is e-mailed there once, then the address is deleted. Accounts: ignored.',
  })
  @Transform(trim)
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @ApiPropertyOptional({ enum: EMAIL_LANGUAGES, description: 'Language of the answer e-mail to a guest. Default: en.' })
  @IsOptional()
  @IsIn(EMAIL_LANGUAGES)
  language?: EmailLanguage;
}

export class SupportQueryDto extends PageQueryDto {}

export class AdminSupportQueryDto extends PageQueryDto {
  @ApiPropertyOptional({ enum: SUPPORT_STATUSES, description: 'Default: open (waiting for an administrator).' })
  @IsOptional()
  @IsIn(SUPPORT_STATUSES)
  status?: SupportStatus;
}

export class AdminSupportReplyDto {
  @ApiProperty({ minLength: 2, maxLength: 2000, description: 'A guest gets it by e-mail; the question is then closed.' })
  @Transform(trim)
  @IsString()
  @Length(2, 2000)
  message!: string;
}

export class AdminSupportCloseDto {
  @ApiProperty({ minLength: 3, maxLength: 200, example: 'Answered, no reply for a week' })
  @Transform(trim)
  @IsString()
  @Length(3, 200)
  @Matches(/\S/)
  reason!: string;
}

export class SupportMessageDto {
  @ApiProperty({ enum: ['person', 'admin'], description: 'person = the one who asked.' }) author!: 'person' | 'admin';
  @ApiProperty() body!: string;
  @ApiProperty() createdAt!: string;
}

export class SupportTicketSummaryDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() subject!: string;
  @ApiProperty({ enum: SUPPORT_CATEGORIES }) category!: SupportCategory;
  @ApiProperty({ enum: SUPPORT_STATUSES }) status!: SupportStatus;
  @ApiProperty({ enum: ['person', 'admin'], nullable: true, type: String }) closedBy!: 'person' | 'admin' | null;
  @ApiProperty() messageCount!: number;
  @ApiProperty() createdAt!: string;
  @ApiProperty() updatedAt!: string;
}

export class SupportTicketDto extends SupportTicketSummaryDto {
  @ApiProperty({ type: [SupportMessageDto] }) messages!: SupportMessageDto[];
  @ApiProperty({ description: 'Guests: the answer goes to the e-mail address given (never shown again).' })
  answerByEmail!: boolean;
}

export class SupportTicketListDto {
  @ApiProperty({ type: [SupportTicketSummaryDto] }) items!: SupportTicketSummaryDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Your questions not closed yet.' }) open!: number;
  @ApiProperty({ description: 'At most this many questions can be open at once.' }) maxOpen!: number;
}

export class AdminSupportTicketDto extends SupportTicketDto {
  @ApiProperty({ enum: ['account', 'guest'], description: 'Who asked; never which account, session or address.' })
  asker!: 'account' | 'guest';
  @ApiProperty({ enum: ['en', 'vi'] }) language!: EmailLanguage;
  @ApiProperty({ description: 'Asked from an account with Premium in force now (ch.145).' }) priority!: boolean;
}

export class AdminSupportSummaryDto extends SupportTicketSummaryDto {
  @ApiProperty({ enum: ['account', 'guest'] }) asker!: 'account' | 'guest';
  @ApiProperty({ enum: ['en', 'vi'] }) language!: EmailLanguage;
  @ApiProperty({ description: 'Asked from an account with Premium in force now; first in the open queue (ch.145).' })
  priority!: boolean;
}

export class AdminSupportListDto {
  @ApiProperty({ type: [AdminSupportSummaryDto] }) items!: AdminSupportSummaryDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Questions waiting for an administrator.' }) open!: number;
}
