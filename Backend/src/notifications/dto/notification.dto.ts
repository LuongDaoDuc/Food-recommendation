import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { MAX_ANNOUNCEMENT_DAYS, NOTIFICATION_KINDS, NotificationKind } from '../notifications';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class NotificationDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ enum: NOTIFICATION_KINDS }) kind!: NotificationKind;
  @ApiProperty({ format: 'uuid', description: 'The recipe report, support question or Premium period.' }) refId!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() read!: boolean;
  @ApiProperty({ nullable: true, type: Number, description: 'report_closed: the recipe.' }) recipeId!: number | null;
  @ApiProperty({ nullable: true, type: String, description: 'report_closed: the recipe name; support: the question subject.' })
  title!: string | null;
  @ApiProperty({ nullable: true, type: String, enum: ['resolved', 'dismissed'], description: 'report_closed only.' })
  outcome!: 'resolved' | 'dismissed' | null;
  @ApiProperty({ description: 'report_closed: the recipe was hidden.' }) recipeHidden!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'premium_ending: when Premium ends.' })
  endsAt!: string | null;
}

export class AnnouncementDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() titleEn!: string;
  @ApiProperty() bodyEn!: string;
  @ApiProperty() titleVi!: string;
  @ApiProperty() bodyVi!: string;
  @ApiProperty() createdAt!: string;
  @ApiProperty() expiresAt!: string;
  @ApiProperty() read!: boolean;
}

export class NotificationListDto {
  @ApiProperty({ type: [AnnouncementDto], description: 'Announcements shown now (not paged).' })
  announcements!: AnnouncementDto[];
  @ApiProperty({ type: [NotificationDto] }) items!: NotificationDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ description: 'Unread notices and announcements.' }) unread!: number;
}

export class UnreadCountDto {
  @ApiProperty() unread!: number;
}

export class MarkReadDto {
  @ApiPropertyOptional({ type: [String], maxItems: 100 })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('4', { each: true })
  notificationIds?: string[];

  @ApiPropertyOptional({ type: [String], maxItems: 20 })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsUUID('4', { each: true })
  announcementIds?: string[];
}

export class PublishAnnouncementDto {
  @ApiProperty({ minLength: 3, maxLength: 120 }) @Transform(trim) @IsString() @Length(3, 120) titleEn!: string;
  @ApiProperty({ minLength: 5, maxLength: 1000 }) @Transform(trim) @IsString() @Length(5, 1000) bodyEn!: string;
  @ApiProperty({ minLength: 3, maxLength: 120 }) @Transform(trim) @IsString() @Length(3, 120) titleVi!: string;
  @ApiProperty({ minLength: 5, maxLength: 1000 }) @Transform(trim) @IsString() @Length(5, 1000) bodyVi!: string;
  @ApiProperty({ minimum: 1, maximum: MAX_ANNOUNCEMENT_DAYS, description: 'Shown for this many days.' })
  @IsInt() @Min(1) @Max(MAX_ANNOUNCEMENT_DAYS)
  days!: number;
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class WithdrawAnnouncementDto {
  @ApiProperty({ minLength: 3, maxLength: 200 }) @Transform(trim) @IsString() @Length(3, 200) reason!: string;
}

export class AdminAnnouncementDto extends AnnouncementDto {
  @ApiProperty({ nullable: true, type: String }) withdrawnAt!: string | null;
  @ApiProperty({ enum: ['active', 'expired', 'withdrawn'] }) state!: 'active' | 'expired' | 'withdrawn';
}

export class AdminAnnouncementListDto {
  @ApiProperty({ type: [AdminAnnouncementDto] }) items!: AdminAnnouncementDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
  @ApiProperty() active!: number;
  @ApiProperty() maxActive!: number;
}
