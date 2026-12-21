import { ApiProperty } from '@nestjs/swagger';

export class PlanShareDto {
  @ApiProperty({ description: 'Whether the plan has a link that still works.' })
  shared!: boolean;

  @ApiProperty({
    type: String, nullable: true,
    description: 'The link token, only in the answer that makes the link (only its hash is stored).',
  })
  token!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  createdAt!: string | null;

  @ApiProperty({ type: String, nullable: true, format: 'date-time' })
  expiresAt!: string | null;
}
