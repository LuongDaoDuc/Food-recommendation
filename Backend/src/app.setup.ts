import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AllExceptionsFilter, validationException } from './common/filters/all-exceptions.filter';
import { httpCompression } from './http-compression';
import { mountWebClient, securityHeaders } from './web-static';

/** Origins allowed when WEB_ORIGINS is not set in development (Vite default port). */
export const DEFAULT_DEV_WEB_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

/** WEB_ORIGINS (comma-separated); development falls back to the Vite dev server. */
export function allowedWebOrigins(config: ConfigService): string[] {
  const raw = config.get<string>('WEB_ORIGINS');
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.split(',').map((origin) => origin.trim()).filter(Boolean);
  }
  return config.get<string>('NODE_ENV', 'development') === 'development' ? DEFAULT_DEV_WEB_ORIGINS : [];
}

/** SWAGGER_ENABLED, defaulting to off in production and on elsewhere. */
export function swaggerEnabled(config: ConfigService): boolean {
  const explicit = config.get<boolean | string>('SWAGGER_ENABLED');
  if (explicit === true || explicit === 'true') return true;
  if (explicit === false || explicit === 'false') return false;
  return config.get<string>('NODE_ENV', 'development') !== 'production';
}

export function configureApplication(app: INestApplication): void {
  app.setGlobalPrefix('api/v1');
  const config = app.get(ConfigService);
  const version = config.get<string>('APP_VERSION', '0.1.0');

  // Behind a reverse proxy (TLS termination), TRUST_PROXY = number of proxy
  // hops, so req.ip (rate limit, audit) and req.secure (HSTS) are correct.
  const trustProxy = config.get<number>('TRUST_PROXY', 0);
  if (trustProxy > 0) app.getHttpAdapter().getInstance().set('trust proxy', trustProxy);
  app.use(securityHeaders);
  const compressionSetting = config.get<boolean | string>('HTTP_COMPRESSION', true);
  if (compressionSetting !== false && compressionSetting !== 'false') app.use(httpCompression());

  // Same-origin deployment: serve the built web client next to /api/v1.
  const webDist = config.get<string>('WEB_DIST_DIR');
  if (typeof webDist === 'string' && webDist.length > 0) mountWebClient(app, webDist);

  // Explicit allow-list (never "*"): the web client sends the access token in
  // the Authorization header and the refresh token as an HttpOnly cookie
  // (credentials), which only works with a listed origin.
  const origins = allowedWebOrigins(config);
  if (origins.length > 0) {
    app.enableCors({
      origin: origins,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Guest-Token', 'X-Auth-Transport'],
      maxAge: 600,
    });
  }

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationException,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  // Swagger UI + /docs-json: on by default in development/test, off in
  // production unless SWAGGER_ENABLED=true (ch.45). When off, /docs is a
  // JSON 404 like any unknown route.
  if (swaggerEnabled(config)) {
    const documentConfig = new DocumentBuilder()
      .setTitle('Food Recommendation System API')
      .setDescription('Versioned REST API for the Food Recommendation System.')
      .setVersion(version)
      .addBearerAuth()
      .addApiKey({ type: 'apiKey', in: 'header', name: 'X-Guest-Token' }, 'guest')
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, documentConfig));
  }
  app.enableShutdownHooks();
}
