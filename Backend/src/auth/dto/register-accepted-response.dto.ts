import { ApiProperty } from '@nestjs/swagger';

export class RegisterAcceptedResponseDto {
  @ApiProperty({
    example: 'If the address can be registered, check it for next steps.',
  })
  message!: string;
}
