import {
  Controller,
  Get,
  HttpStatus,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { Access } from '../auth/access';
import { PrismaService } from '../prisma/prisma.service';
import { HealthResponseDto } from './health-response.dto';
import { ReadinessResponseDto } from './readiness-response.dto';

@ApiTags('health')
@Access('public')
@Controller()
export class HealthController {
  constructor(
    private readonly configService: ConfigService,
    private readonly prismaService: PrismaService,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Check application process health' })
  @ApiOkResponse({ type: HealthResponseDto })
  getHealth(): HealthResponseDto {
    return {
      status: 'ok',
      service: 'food-recommendation-backend',
      version: this.configService.get<string>('APP_VERSION', '0.1.0'),
    };
  }

  @Get('health/ready')
  @ApiOperation({ summary: 'Check PostgreSQL readiness' })
  @ApiOkResponse({ type: ReadinessResponseDto })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'PostgreSQL is not ready.',
    type: ReadinessResponseDto,
  })
  async getReadiness(
    @Res({ passthrough: true }) response: Response,
  ): Promise<ReadinessResponseDto> {
    const ready = await this.prismaService.isDatabaseReady();
    const status = ready ? 'ready' : 'not_ready';

    if (!ready) {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
    }

    return { status, database: status };
  }
}
