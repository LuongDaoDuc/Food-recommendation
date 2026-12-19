import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiSecurity,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, CurrentPrincipal, Principal } from '../auth/access';
import { PositiveIntPipe } from '../common/positive-int.pipe';
import { RateLimit, RateLimitGuard } from '../common/rate-limit';
import { CreateRecipeReportDto, MyRecipeReportDto, MyRecipeReportListDto, PageQueryDto } from './dto/recipe-report.dto';
import { RECIPE_REPORT_RATE_LIMIT } from './recipe-reports';
import { RecipeReportsService } from './recipe-reports.service';

const recipeIdPipe = new PositiveIntPipe();

class OpenRecipeReportDto {
  @ApiProperty({ type: MyRecipeReportDto, nullable: true, description: 'null = no open report of yours.' })
  report!: MyRecipeReportDto | null;
}

/** Ch.131 (U2, G2): report a problem with a recipe; accounts and guests. */
@ApiTags('recipe-reports')
@ApiBearerAuth()
@ApiSecurity('guest')
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token or guest token.' })
@Access('guest', 'user')
@Controller()
export class RecipeReportsController {
  constructor(private readonly reports: RecipeReportsService) {}

  @Post('recipes/:id/reports')
  @UseGuards(RateLimitGuard)
  @RateLimit(RECIPE_REPORT_RATE_LIMIT)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Report a problem with a recipe (ingredients, nutrition, photo, translation, other)' })
  @ApiCreatedResponse({ type: MyRecipeReportDto })
  @ApiBadRequestResponse({ description: 'Unknown category, or "other" without a message.' })
  @ApiNotFoundResponse({ description: 'recipe_not_found' })
  @ApiConflictResponse({ description: 'report_already_open: your earlier report of this recipe is still open.' })
  @ApiTooManyRequestsResponse({ description: 'rate_limited (10 per hour per account or guest session, 30 per address).' })
  create(
    @CurrentPrincipal() principal: Principal,
    @Param('id', recipeIdPipe) id: number,
    @Body() input: CreateRecipeReportDto,
  ): Promise<MyRecipeReportDto> {
    return this.reports.create(principal, id, input);
  }

  @Get('recipes/:id/reports/mine')
  @ApiOperation({ summary: 'Your open report of this recipe, if any' })
  @ApiOkResponse({ type: OpenRecipeReportDto })
  async openForRecipe(
    @CurrentPrincipal() principal: Principal,
    @Param('id', recipeIdPipe) id: number,
  ): Promise<OpenRecipeReportDto> {
    return { report: await this.reports.openForRecipe(principal, id) };
  }

  @Get('me/recipe-reports')
  @ApiTags('me')
  @ApiOperation({ summary: 'Your reports with their status and the reply, newest first' })
  @ApiOkResponse({ type: MyRecipeReportListDto })
  listMine(@CurrentPrincipal() principal: Principal, @Query() query: PageQueryDto): Promise<MyRecipeReportListDto> {
    return this.reports.listMine(principal, query);
  }
}
