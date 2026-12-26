import { LogLevel } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApplication } from './app.setup';
import { AppLogLevel } from './config/environment.validation';

const NEST_LOG_LEVELS: Record<AppLogLevel, LogLevel[]> = {
  debug: ['log', 'error', 'warn', 'debug', 'verbose'],
  info: ['log', 'error', 'warn'],
  warn: ['error', 'warn'],
  error: ['error'],
};

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);
  const logLevel = config.get<AppLogLevel>('APP_LOG_LEVEL', 'info');

  app.useLogger(NEST_LOG_LEVELS[logLevel]);
  configureApplication(app);
  const port = config.get<number>('PORT', 3000);
  // Ch.174: unset = every network interface.
  const host = config.get<string>('LISTEN_HOST');
  await (host ? app.listen(port, host) : app.listen(port));
}

void bootstrap();
