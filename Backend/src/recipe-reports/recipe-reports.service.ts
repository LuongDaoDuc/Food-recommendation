import { ConflictException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { Principal } from '../auth/access';
import { rethrowDatabaseError, withDatabase } from '../common/prisma-errors';
import { HiddenRecipesService, MAX_HIDDEN_RECIPES } from '../ml/hidden-recipes.service';
import { MlClientService } from '../ml/ml-client.service';
import { notifyInTx } from '../notifications/notifications';
import { PrismaService } from '../prisma/prisma.service';
import {
  AdminRecipeReportDto,
  AdminRecipeReportListDto,
  AdminReportQueryDto,
  CreateRecipeReportDto,
  HiddenRecipeListDto,
  MyRecipeReportDto,
  MyRecipeReportListDto,
  PageQueryDto,
  ResolveRecipeReportDto,
} from './dto/recipe-report.dto';
import {
  RECIPE_HIDDEN_EVENT,
  RECIPE_UNHIDDEN_EVENT,
  REPORT_RESOLVED_EVENT,
  ReportCategory,
  ReportStatus,
} from './recipe-reports';

const SERIALIZABLE = { isolationLevel: Prisma.TransactionIsolationLevel.Serializable };

type ReportRow = Prisma.RecipeReportGetPayload<object>;

const owner = (principal: Principal) =>
  principal.kind === 'user' ? { userId: principal.userId } : { guestSessionId: principal.guestSessionId };

/**
 * Ch.131 (U2, G2, A3): accounts and guests report a problem with a recipe;
 * administrators resolve or dismiss reports and may hide the recipe. Hiding
 * never edits the recipe data: the ML catalogue stays as published.
 */
@Injectable()
export class RecipeReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mlClient: MlClientService,
    private readonly hidden: HiddenRecipesService,
  ) {}

  async create(principal: Principal, recipeId: number, input: CreateRecipeReportDto): Promise<MyRecipeReportDto> {
    // 404 recipe_not_found for an id the catalogue does not have.
    const recipe = await this.mlClient.getRecipe(recipeId);
    const where = { ...owner(principal), recipeId, status: 'open' };
    if (await withDatabase(() => this.prisma.recipeReport.findFirst({ where, select: { id: true } }))) {
      throw this.alreadyOpen();
    }
    try {
      const row = await this.prisma.recipeReport.create({
        data: {
          id: randomUUID(),
          recipeId,
          recipeName: recipe.name.slice(0, 300),
          category: input.category,
          message: input.message ?? '',
          ...owner(principal),
        },
      });
      return this.mine(row);
    } catch (error) {
      // Two reports sent at once: the partial unique index keeps one.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw this.alreadyOpen();
      rethrowDatabaseError(error);
    }
  }

  async listMine(principal: Principal, query: PageQueryDto): Promise<MyRecipeReportListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const where = owner(principal);
    const [total, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.recipeReport.count({ where }),
      this.prisma.recipeReport.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (page - 1) * limit, take: limit,
      }),
    ]));
    return { items: rows.map((row) => this.mine(row)), page, limit, total };
  }

  /** Open reports of one recipe by this caller (the recipe page shows "already reported"). */
  async openForRecipe(principal: Principal, recipeId: number): Promise<MyRecipeReportDto | null> {
    const row = await withDatabase(() => this.prisma.recipeReport.findFirst({
      where: { ...owner(principal), recipeId, status: 'open' },
    }));
    return row ? this.mine(row) : null;
  }

  // -------------------------------------------------------------- admin
  async adminList(query: AdminReportQueryDto): Promise<AdminRecipeReportListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const status = query.status ?? 'open';
    const where = { status };
    // Open ones oldest first (the queue); closed ones newest first.
    const orderBy = status === 'open'
      ? [{ createdAt: 'asc' as const }, { id: 'asc' as const }]
      : [{ resolvedAt: 'desc' as const }, { id: 'desc' as const }];
    const [total, open, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.recipeReport.count({ where }),
      this.prisma.recipeReport.count({ where: { status: 'open' } }),
      this.prisma.recipeReport.findMany({ where, orderBy, skip: (page - 1) * limit, take: limit }),
    ]));
    const recipeIds = [...new Set(rows.map((row) => row.recipeId))];
    const [counts, hiddenRows] = await withDatabase(() => Promise.all([
      this.prisma.recipeReport.groupBy({
        by: ['recipeId'], where: { status: 'open', recipeId: { in: recipeIds } }, _count: { _all: true },
      }),
      this.prisma.hiddenRecipe.findMany({ where: { recipeId: { in: recipeIds } }, select: { recipeId: true } }),
    ]));
    const openFor = new Map(counts.map((row) => [row.recipeId, row._count._all]));
    const hiddenNow = new Set(hiddenRows.map((row) => row.recipeId));
    const items: AdminRecipeReportDto[] = rows.map((row) => ({
      ...this.mine(row),
      reporter: row.userId ? 'account' : 'guest',
      openForRecipe: openFor.get(row.recipeId) ?? 0,
      hiddenNow: hiddenNow.has(row.recipeId),
    }));
    return { items, page, limit, total, open };
  }

  /**
   * Closes a report. With hideRecipe the recipe is hidden in the same
   * transaction and every open report of it is resolved with the same reply.
   */
  async resolve(actorId: string, reportId: string, input: ResolveRecipeReportDto, now = new Date()): Promise<AdminRecipeReportDto> {
    if (input.hideRecipe && input.status !== 'resolved') {
      throw new ConflictException({ code: 'report_hide_needs_resolved', message: 'A recipe is hidden only with a resolved report.' });
    }
    await this.serializable(async (tx) => {
      const report = await tx.recipeReport.findUnique({ where: { id: reportId } });
      if (!report) throw new NotFoundException({ code: 'report_not_found', message: 'Report not found.' });
      if (report.status !== 'open') throw new ConflictException({ code: 'report_closed', message: 'This report is already closed.' });
      const closed = { status: input.status, reply: input.reply || null, resolvedBy: actorId, resolvedAt: now };
      let hid = false;
      if (input.hideRecipe) {
        hid = await this.hideIn(tx, actorId, report.recipeId, report.recipeName, input.reason, now);
        // Ch.133: every account whose open report of this recipe is closed now gets a notice.
        const closing = await tx.recipeReport.findMany({
          where: { recipeId: report.recipeId, status: 'open' }, select: { id: true, userId: true },
        });
        await notifyInTx(tx, 'report_closed', closing.map((row) => ({ userId: row.userId, refId: row.id })), now);
        await tx.recipeReport.updateMany({
          where: { recipeId: report.recipeId, status: 'open' },
          data: { ...closed, recipeHidden: true },
        });
      } else {
        await tx.recipeReport.update({ where: { id: reportId }, data: closed });
        await notifyInTx(tx, 'report_closed', [{ userId: report.userId, refId: reportId }], now);
      }
      await tx.auditEvent.create({
        data: {
          // No target: administrators read the audit log, and must not learn who reported.
          id: randomUUID(), actorUserId: actorId, targetUserId: null, occurredAt: now,
          eventType: REPORT_RESOLVED_EVENT, outcome: 'success',
          metadata: { reason: input.reason, reportId, recipeId: report.recipeId, status: input.status, hidden: hid },
        },
      });
    });
    if (input.hideRecipe) this.hidden.invalidate();
    const row = await withDatabase(() => this.prisma.recipeReport.findUniqueOrThrow({ where: { id: reportId } }));
    return {
      ...this.mine(row),
      reporter: row.userId ? 'account' : 'guest',
      openForRecipe: 0,
      hiddenNow: await this.hidden.isHidden(row.recipeId),
    };
  }

  async listHidden(query: PageQueryDto): Promise<HiddenRecipeListDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [total, rows] = await withDatabase(() => this.prisma.$transaction([
      this.prisma.hiddenRecipe.count(),
      this.prisma.hiddenRecipe.findMany({
        orderBy: [{ createdAt: 'desc' }, { recipeId: 'asc' }], skip: (page - 1) * limit, take: limit,
      }),
    ]));
    return {
      items: rows.map((row) => ({
        recipeId: row.recipeId, recipeName: row.recipeName, reason: row.reason, hiddenAt: row.createdAt.toISOString(),
      })),
      page, limit, total, max: MAX_HIDDEN_RECIPES,
    };
  }

  /** Hide without a report (a recipe found wrong another way). */
  async hide(actorId: string, recipeId: number, reason: string, now = new Date()): Promise<void> {
    const recipe = await this.mlClient.getRecipe(recipeId);
    await this.serializable(async (tx) => {
      if (!(await this.hideIn(tx, actorId, recipeId, recipe.name.slice(0, 300), reason, now))) {
        throw new ConflictException({ code: 'recipe_already_hidden', message: 'This recipe is already hidden.' });
      }
    });
    this.hidden.invalidate();
  }

  async unhide(actorId: string, recipeId: number, reason: string, now = new Date()): Promise<void> {
    await this.serializable(async (tx) => {
      const removed = await tx.hiddenRecipe.deleteMany({ where: { recipeId } });
      if (removed.count === 0) throw new NotFoundException({ code: 'recipe_not_hidden', message: 'This recipe is not hidden.' });
      await tx.auditEvent.create({
        data: {
          id: randomUUID(), actorUserId: actorId, occurredAt: now,
          eventType: RECIPE_UNHIDDEN_EVENT, outcome: 'success', metadata: { reason, recipeId },
        },
      });
    });
    this.hidden.invalidate();
  }

  // -------------------------------------------------------------------
  /** false when the recipe was hidden already. */
  private async hideIn(
    tx: Prisma.TransactionClient, actorId: string, recipeId: number, recipeName: string, reason: string, now: Date,
  ): Promise<boolean> {
    if (await tx.hiddenRecipe.findUnique({ where: { recipeId }, select: { recipeId: true } })) return false;
    if ((await tx.hiddenRecipe.count()) >= MAX_HIDDEN_RECIPES) {
      throw new ConflictException({
        code: 'hidden_recipes_full',
        message: `At most ${MAX_HIDDEN_RECIPES} recipes can be hidden.`,
        details: { max: MAX_HIDDEN_RECIPES },
      });
    }
    await tx.hiddenRecipe.create({ data: { recipeId, recipeName, reason, hiddenBy: actorId, createdAt: now } });
    await tx.auditEvent.create({
      data: {
        id: randomUUID(), actorUserId: actorId, occurredAt: now,
        eventType: RECIPE_HIDDEN_EVENT, outcome: 'success', metadata: { reason, recipeId },
      },
    });
    return true;
  }

  private async serializable(fn: (tx: Prisma.TransactionClient) => Promise<void>): Promise<void> {
    try {
      await this.prisma.$transaction(fn, SERIALIZABLE);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2034' || error.code === 'P2002')) {
        throw new ConflictException({ code: 'concurrent_change', message: 'A concurrent change was made; retry.' });
      }
      if (error instanceof HttpException) throw error;
      rethrowDatabaseError(error);
    }
  }

  private alreadyOpen() {
    return new ConflictException({
      code: 'report_already_open', message: 'You already reported this recipe; the report is still open.',
    });
  }

  private mine(row: ReportRow): MyRecipeReportDto {
    return {
      id: row.id,
      recipeId: row.recipeId,
      recipeName: row.recipeName,
      category: row.category as ReportCategory,
      message: row.message,
      status: row.status as ReportStatus,
      recipeHidden: row.recipeHidden,
      reply: row.reply,
      createdAt: row.createdAt.toISOString(),
      resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
    };
  }
}
