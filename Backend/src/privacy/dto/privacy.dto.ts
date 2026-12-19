import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';

export class GrantHealthSharingDto {
  @ApiProperty({ example: '2026-12-19', description: 'Version of the text that was shown (textVersion of GET).' })
  @IsString()
  @Length(1, 16)
  textVersion!: string;
}

export class HealthSharingDto {
  @ApiProperty({ description: 'True while administrators may view the health data. Off until the person turns it on.' })
  sharing!: boolean;
  @ApiProperty({ nullable: true, type: String, format: 'date-time', description: 'When the consent in force was given.' })
  since!: string | null;
  @ApiProperty({ example: '2026-12-19', description: 'Version of the current consent text.' }) textVersion!: string;
}

export class HealthViewsQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 10000, default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  page?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class HealthViewDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'date-time' }) viewedAt!: string;
  @ApiProperty({ nullable: true, type: String, description: 'Null when that administrator account was deleted.' })
  viewerEmail!: string | null;
  @ApiProperty({ description: 'The reason the administrator gave.' }) reason!: string;
}

/** Kept as long as the audit log (AUDIT_RETENTION_DAYS, 180 days by default). */
export class HealthViewListDto {
  @ApiProperty({ type: [HealthViewDto] }) items!: HealthViewDto[];
  @ApiProperty() page!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() total!: number;
}
