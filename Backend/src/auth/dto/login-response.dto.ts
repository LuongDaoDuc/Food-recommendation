import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class LoginUserProfileDto {
  @ApiProperty({ example: 'user@example.com' })
  email!: string;

  @ApiProperty({ example: 'user' })
  role!: string;
}

export class LoginResponseDto {
  @ApiProperty({ description: 'Signed HS256 JWT access token.' })
  accessToken!: string;

  @ApiPropertyOptional({
    description:
      'Opaque refresh token; only its hash is stored. Also set as the HttpOnly cookie frs_refresh. ' +
      'Left out of the body when the request carries "X-Auth-Transport: cookie".',
  })
  refreshToken?: string;

  @ApiProperty({ enum: ['Bearer'], example: 'Bearer' })
  tokenType!: 'Bearer';

  @ApiProperty({ example: 900 })
  expiresIn!: number;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ type: LoginUserProfileDto })
  user!: LoginUserProfileDto;
}

/** What AuthService issues; the controller decides whether the body keeps refreshToken. */
export type IssuedLoginResponse = LoginResponseDto & { refreshToken: string };
