import { Body, Controller, Get, Put } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { HealthInputDto } from '../nutrition/dto/health-input.dto';
import { HealthProfileDto } from './dto/health-profile.dto';
import { UpdateUserProfileDto, UserProfileDto } from './dto/user-profile.dto';
import { ProfilesService } from './profiles.service';

@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@Access('user')
@Controller('me')
export class ProfilesController {
  constructor(private readonly profilesService: ProfilesService) {}

  @Get('profile')
  @ApiOperation({ summary: 'Get food preferences of the current user' })
  @ApiOkResponse({ type: UserProfileDto })
  getProfile(@CurrentUser() user: AuthenticatedUser): Promise<UserProfileDto> {
    return this.profilesService.getProfile(user.id);
  }

  @Put('profile')
  @ApiOperation({ summary: 'Create or update food preferences' })
  @ApiOkResponse({ type: UserProfileDto })
  updateProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: UpdateUserProfileDto,
  ): Promise<UserProfileDto> {
    return this.profilesService.updateProfile(user.id, input);
  }

  @Get('health-profile')
  @ApiOperation({ summary: 'Get stored body metrics and calorie target' })
  @ApiOkResponse({ type: HealthProfileDto })
  @ApiNotFoundResponse({ description: 'No health profile yet.' })
  getHealthProfile(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<HealthProfileDto> {
    return this.profilesService.getHealthProfile(user.id);
  }

  @Put('health-profile')
  @ApiOperation({
    summary: 'Store body metrics; BMI, BMR, TDEE and calorie target are recalculated',
  })
  @ApiOkResponse({ type: HealthProfileDto })
  upsertHealthProfile(
    @CurrentUser() user: AuthenticatedUser,
    @Body() input: HealthInputDto,
  ): Promise<HealthProfileDto> {
    return this.profilesService.upsertHealthProfile(user.id, input);
  }
}
