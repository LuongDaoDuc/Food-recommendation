import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';

describe('HealthController', () => {
  let controller: HealthController;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('1.2.3') },
        },
        {
          provide: PrismaService,
          useValue: { isDatabaseReady: jest.fn() },
        },
      ],
    }).compile();
    controller = moduleRef.get(HealthController);
  });

  it('returns application health without database details', () => {
    expect(controller.getHealth()).toEqual({
      status: 'ok',
      service: 'food-recommendation-backend',
      version: '1.2.3',
    });
  });
});
