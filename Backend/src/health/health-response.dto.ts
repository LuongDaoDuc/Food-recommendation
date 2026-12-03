import { ApiProperty } from '@nestjs/swagger';

export class HealthResponseDto {
  @ApiProperty({ example: 'ok', enum: ['ok'] })
  status!: 'ok';

  @ApiProperty({ example: 'food-recommendation-backend' })
  service!: string;

  @ApiProperty({ example: '0.1.0' })
  version!: string;
}
