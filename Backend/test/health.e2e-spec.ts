import { Body, Controller, INestApplication, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { Access } from '../src/auth/access';
import { configureApplication } from '../src/app.setup';
import { PrismaService } from '../src/prisma/prisma.service';

class ValidationRequestDto {
  @IsString()
  name!: string;
}

@Access('public')
@Controller('validation-test')
class ValidationTestController {
  @Post()
  create(@Body() body: ValidationRequestDto): ValidationRequestDto {
    return body;
  }
}

describe('Backend Foundation (e2e)', () => {
  let app: INestApplication;
  const prismaServiceMock = {
    isDatabaseReady: jest.fn<Promise<boolean>, []>(),
  };

  beforeAll(async () => {
    prismaServiceMock.isDatabaseReady.mockResolvedValue(true);
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ValidationTestController],
    })
      .overrideProvider(PrismaService)
      .useValue(prismaServiceMock)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useLogger(false);
    configureApplication(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('serves the versioned health endpoint', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health')
      .expect(200);

    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'food-recommendation-backend',
      version: expect.any(String),
    });
  });

  it('reports PostgreSQL readiness without querying a real database', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/health/ready')
      .expect(200);

    expect(response.body).toEqual({ status: 'ready', database: 'ready' });
    expect(prismaServiceMock.isDatabaseReady).toHaveBeenCalledTimes(1);
  });

  it('returns a sanitized 503 when PostgreSQL is unavailable', async () => {
    prismaServiceMock.isDatabaseReady.mockResolvedValue(false);

    const response = await request(app.getHttpServer())
      .get('/api/v1/health/ready')
      .expect(503);

    expect(response.body).toEqual({
      status: 'not_ready',
      database: 'not_ready',
    });
    expect(JSON.stringify(response.body)).not.toContain('postgres');
    prismaServiceMock.isDatabaseReady.mockResolvedValue(true);
  });

  it('publishes Swagger and an OpenAPI document', async () => {
    await request(app.getHttpServer()).get('/docs').expect(200);

    const response = await request(app.getHttpServer())
      .get('/docs-json')
      .expect(200);

    expect(response.body.paths).toHaveProperty('/api/v1/health');
    expect(response.body.paths).toHaveProperty('/api/v1/health/ready');
  });

  it('returns a consistent error response without a stack trace', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/v1/not-found')
      .expect(404);

    expect(response.body).toMatchObject({
      statusCode: 404,
      error: {
        code: 'not_found',
        message: 'Cannot GET /api/v1/not-found',
      },
    });
    expect(response.body).not.toHaveProperty('stack');
  });

  it('rejects unknown DTO properties through the global validation pipe', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/validation-test')
      .send({ name: 'guest', privateMetric: 'do-not-echo' })
      .expect(400);

    expect(response.body.error).toEqual({
      code: 'validation_failed',
      message: 'Validation failed.',
      details: [{ field: 'privateMetric', messages: ['property privateMetric should not exist'], rules: ['whitelistValidation'] }],
    });
    expect(JSON.stringify(response.body)).not.toContain('do-not-echo');
  });

  it('names every invalid field', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/validation-test')
      .send({ name: 42 })
      .expect(400);

    expect(response.body.error.details).toEqual([
      { field: 'name', messages: ['name must be a string'], rules: ['isString'] },
    ]);
  });

  it('keeps the reason of business errors (422)', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/v1/nutrition/calculate')
      .send({ gender: 'female', age: 25, heightCm: 165, weightKg: 48, activityLevel: 'light', goal: 'lose_weight' })
      .expect(422);

    expect(response.body.error.code).toBe('goal_not_allowed');
    expect(response.body.error.details).toMatchObject({ bmiCategory: expect.any(String), allowedGoals: expect.any(Array) });
    expect(response.body.error.message).not.toBe('Unprocessable Entity');
    expect(response.body.error.message.length).toBeGreaterThan(10);
  });
});
