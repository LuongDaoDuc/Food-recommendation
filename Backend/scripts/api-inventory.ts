/**
 * Endpoint inventory read from the OpenAPI document that the application
 * itself generates (same setup as main.ts, without listening on a port).
 * Writes Report/report_assets/<OUTPUT_NAME> (default backend_api_inventory_latest.json);
 * chapter snapshots are kept under their own names (…_ch28.json, …_ch33.json).
 *
 *   (Backend)  npx ts-node --transpile-only scripts/api-inventory.ts
 */
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppModule } from '../src/app.module';

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

async function main() {
  const app = await NestFactory.create(AppModule, { logger: ['error'] });
  app.setGlobalPrefix('api/v1');
  const document = SwaggerModule.createDocument(
    app,
    new DocumentBuilder().setTitle('inventory').addBearerAuth().build(),
  );
  const endpoints: Array<Record<string, unknown>> = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const op = (item as Record<string, any>)[method];
      if (!op) continue;
      endpoints.push({
        method: method.toUpperCase(),
        path,
        tag: (op.tags ?? [])[0] ?? null,
        summary: op.summary ?? null,
        bearer: Array.isArray(op.security) && op.security.some((s: object) => 'bearer' in s),
        responses: Object.keys(op.responses ?? {}),
      });
    }
  }
  await app.close();
  const byTag: Record<string, number> = {};
  for (const e of endpoints) byTag[String(e.tag)] = (byTag[String(e.tag)] ?? 0) + 1;
  const output = {
    generatedUtc: new Date().toISOString(),
    source: 'SwaggerModule.createDocument(AppModule)',
    total: endpoints.length,
    bearer: endpoints.filter((e) => e.bearer).length,
    public: endpoints.filter((e) => !e.bearer).length,
    byTag,
    endpoints,
  };
  const file = join(__dirname, '..', '..', 'Report', 'report_assets', process.env.OUTPUT_NAME ?? 'backend_api_inventory_latest.json');
  writeFileSync(file, JSON.stringify(output, null, 2), 'utf8');
  console.log(`${endpoints.length} endpoints (${output.bearer} bearer) -> ${file}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
