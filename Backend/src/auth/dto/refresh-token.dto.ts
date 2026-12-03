import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RefreshTokenDto {
  @ApiPropertyOptional({
    description:
      'Refresh token from login or the previous refresh ("<sessionId>.<secret>"). Each token works once. ' +
      'Omit it to use the HttpOnly cookie; that requires the header "X-Auth-Transport: cookie".',
    writeOnly: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  refreshToken?: string;
}
