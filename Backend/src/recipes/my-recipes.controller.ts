import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Put, Query } from '@nestjs/common';
import {
  ApiBearerAuth, ApiConflictResponse, ApiNoContentResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Access, AuthenticatedUser, CurrentUser } from '../auth/access';
import { PositiveIntPipe } from '../common/positive-int.pipe';
import {
  ListMyRecipesQueryDto, MarkRecipeDto, MyRecipeDto, MyRecipeListDto, RecipeNoteDto, SetRecipeNoteDto,
} from './dto/my-recipe.dto';
import { RecipeMarksService } from './recipe-marks.service';

const recipeIdPipe = new PositiveIntPipe();

/** Ch.124: saved and blocked recipes and private notes; accounts only. */
@ApiTags('me')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ description: 'Missing or invalid access token.' })
@Access('user')
@Controller('me/recipes')
export class MyRecipesController {
  constructor(private readonly marks: RecipeMarksService) {}

  @Get()
  @ApiOperation({ summary: 'Saved recipes, or recipes that are not suggested (blocked or rated 1-2 stars), latest first' })
  @ApiOkResponse({ type: MyRecipeListDto })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListMyRecipesQueryDto): Promise<MyRecipeListDto> {
    return this.marks.list(user.id, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'The mark and the private note of one recipe' })
  @ApiOkResponse({ type: MyRecipeDto })
  mine(@CurrentUser() user: AuthenticatedUser, @Param('id', recipeIdPipe) id: number): Promise<MyRecipeDto> {
    return this.marks.mine(user.id, id);
  }

  @Put(':id/mark')
  @ApiOperation({
    summary: 'Save a recipe (favourite) or stop suggesting it (blocked)',
    description: 'A recipe has one mark, so this replaces the other one. Blocked recipes, and recipes with the same '
      + 'name, are left out of recommendations, new meal plans and swaps. Stored plans do not change.',
  })
  @ApiOkResponse({ type: MyRecipeDto })
  @ApiNotFoundResponse({ description: 'Recipe not found.' })
  @ApiConflictResponse({ description: 'recipe_rated_low: rated 1-2 stars, cannot be saved. recipe_list_full: 1000 recipes.' })
  mark(
    @CurrentUser() user: AuthenticatedUser, @Param('id', recipeIdPipe) id: number, @Body() input: MarkRecipeDto,
  ): Promise<MyRecipeDto> {
    return this.marks.mark(user.id, id, input.kind);
  }

  @Delete(':id/mark')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove the mark of a recipe (a rating stays)' })
  @ApiNoContentResponse({ description: 'The recipe has no mark.' })
  async unmark(@CurrentUser() user: AuthenticatedUser, @Param('id', recipeIdPipe) id: number): Promise<void> {
    await this.marks.unmark(user.id, id);
  }

  @Put(':id/note')
  @ApiOperation({ summary: 'Write a private note for a recipe' })
  @ApiOkResponse({ type: RecipeNoteDto })
  @ApiNotFoundResponse({ description: 'Recipe not found.' })
  setNote(
    @CurrentUser() user: AuthenticatedUser, @Param('id', recipeIdPipe) id: number, @Body() input: SetRecipeNoteDto,
  ): Promise<RecipeNoteDto> {
    return this.marks.setNote(user.id, id, input.note);
  }

  @Delete(':id/note')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete the note of a recipe' })
  @ApiNoContentResponse({ description: 'Note deleted.' })
  @ApiNotFoundResponse({ description: 'There is no note.' })
  async removeNote(@CurrentUser() user: AuthenticatedUser, @Param('id', recipeIdPipe) id: number): Promise<void> {
    await this.marks.removeNote(user.id, id);
  }
}
