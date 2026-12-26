/**
 * Run the production build on this computer behind a Cloudflare Tunnel, on a
 * database of its own (never the one named in .env).
 *
 *   (Backend)  npx ts-node --transpile-only scripts/public-host.ts setup
 *              npx ts-node --transpile-only scripts/public-host.ts admin --email you@example.com
 *              npx ts-node --transpile-only scripts/public-host.ts copy [--all | --email a@x.com,b@y.com]
 *              npx ts-node --transpile-only scripts/public-host.ts start --url https://app.example.com
 *              npx ts-node --transpile-only scripts/public-host.ts start --local
 *
 * setup  creates the database (PUBLIC_DB_NAME, default food_rec_public) on the
 *        PostgreSQL server of DATABASE_URL and applies every migration.
 * admin  creates an Admin account there (create-user.ts, hidden password prompt).
 * copy   copies accounts of the DATABASE_URL database, with their password, profile,
 *        meal plans and Premium. Without an option it only lists them; --all takes
 *        every account that is not a demo one. An account already in the public
 *        database is left as it is, and the DATABASE_URL database is only read.
 * start  starts the ML service (unless one already answers) and the Backend
 *        with the web client. --local = no public address, e-mail and payment off.
 *        --port (default 3200), --no-ml (do not start the ML service).
 *        The Backend listens on 127.0.0.1 only: other computers reach it through the tunnel.
 *
 * This script does not open the tunnel; cloudflared does, in another terminal.
 * Secrets are read from .env into this process only and never printed.
 * PUBLIC_NO_DOTENV=1: everything comes from the environment (tests).
 */
import { ChildProcess, spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { config } from 'dotenv';
import { createPrismaClient } from '../src/prisma/prisma-client-options';

const ROOT = resolve(__dirname, '..', '..');
const BACKEND = join(ROOT, 'Backend');
const WEB_DIST = join(ROOT, 'Frontend', 'dist');
const MAIN = join(BACKEND, 'dist', 'main.js');

class UsageError extends Error {}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

/** URL of the public database and of the server's maintenance database. */
function databaseUrls() {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new UsageError('DATABASE_URL is not set in .env.');
  const name = process.env.PUBLIC_DB_NAME ?? 'food_rec_public';
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(name) || !name.includes('public')) {
    throw new UsageError('PUBLIC_DB_NAME must be lower-case letters, digits or _, and contain "public".');
  }
  const own = new URL(raw);
  if (decodeURIComponent(own.pathname.slice(1)) === name) {
    throw new UsageError('The public database must not be the database of DATABASE_URL.');
  }
  const target = new URL(raw);
  target.pathname = `/${name}`;
  const server = new URL(raw);
  server.pathname = '/postgres';
  return { name, target: target.toString(), server: server.toString() };
}

function runNode(args: string[], databaseUrl: string): void {
  const result = spawnSync(process.execPath, args, {
    cwd: BACKEND, stdio: 'inherit', env: { ...process.env, DATABASE_URL: databaseUrl },
  });
  if (result.status !== 0) throw new UsageError('The step above failed; nothing more was done.');
}

async function setup(): Promise<void> {
  const { name, target, server } = databaseUrls();
  const prisma = createPrismaClient(server);
  try {
    const found = await prisma.$queryRawUnsafe<unknown[]>('SELECT 1 FROM pg_database WHERE datname = $1', name);
    if (found.length === 0) {
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${name}"`); // name checked in databaseUrls()
      console.log(`Created database ${name}.`);
    } else {
      console.log(`Database ${name} already exists; its data is kept.`);
    }
  } finally {
    await prisma.$disconnect();
  }
  runNode([require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], target);
}

function admin(): void {
  const email = arg('email');
  if (!email) throw new UsageError('Usage: public-host.ts admin --email <address>');
  runNode(
    [require.resolve('ts-node/dist/bin.js'), '--transpile-only', join(__dirname, 'create-user.ts'), '--email', email, '--role', 'admin'],
    databaseUrls().target,
  );
}

/** Rows copied with an account, parents first; $1 = the account ids. */
const PAID = `status IN ('paid', 'failed', 'refunded')`;
const COPIED: [table: string, where: string][] = [
  ['auth.users', 'id = ANY($1::uuid[])'],
  ...[
    'user_profiles', 'health_profiles', 'health_sharing_consents', 'email_preferences', 'recipe_ratings',
    'user_recipe_marks', 'user_recipe_notes', 'recipe_reports', 'support_tickets', 'notifications',
    'meal_plans', 'plan_feedback', 'plan_usage', 'subscriptions',
  ].map((table): [string, string] => [`app.${table}`, 'user_id = ANY($1::uuid[])']),
  ['app.support_messages', 'ticket_id IN (SELECT id FROM app.support_tickets WHERE user_id = ANY($1::uuid[]))'],
  ['app.meal_plan_items', 'meal_plan_id IN (SELECT id FROM app.meal_plans WHERE user_id = ANY($1::uuid[]))'],
  // A payment still waiting for VNPay is settled where it was made.
  ['app.payments', `user_id = ANY($1::uuid[]) AND ${PAID}`],
];
/** Columns that must not arrive as they are: discount codes are not copied, and a lock ends here. */
const RESET: Record<string, string> = {
  'app.payments': `|| '{"discount_code_id": null}'`,
  'auth.users': `|| '{"failed_login_count": 0, "locked_until": null}'`,
};

async function copy(): Promise<void> {
  const { name, target } = databaseUrls();
  const wanted = arg('email')?.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (flag('email') && (!wanted?.length || wanted.some((e) => !e.includes('@')))) {
    throw new UsageError('Usage: public-host.ts copy --email a@x.com,b@y.com');
  }
  if (wanted && flag('all')) throw new UsageError('Give --all or --email, not both.');
  const from = createPrismaClient(process.env.DATABASE_URL);
  const to = createPrismaClient(target);
  try {
    const migrations = `SELECT migration_name AS m FROM auth._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1`;
    const [here, there] = await Promise.all([from, to].map((db) => db.$queryRawUnsafe<{ m: string }[]>(migrations)));
    if (JSON.stringify(here) !== JSON.stringify(there)) {
      throw new UsageError(`The two databases do not have the same migrations; run "public-host.ts setup" first.`);
    }

    const accounts = await from.$queryRawUnsafe<{ id: string; email: string; role: string }[]>(
      `SELECT id::text, email_normalized::text AS email, role::text FROM auth.users
       WHERE email_normalized NOT LIKE 'demo.%' ORDER BY created_at`,
    );
    const taken = new Set((await to.$queryRawUnsafe<{ email: string }[]>('SELECT email_normalized::text AS email FROM auth.users')).map((u) => u.email));
    const missing = (wanted ?? []).filter((e) => !accounts.some((a) => a.email === e));
    if (missing.length) throw new UsageError(`No such account here (demo accounts are not copied): ${missing.join(', ')}`);

    const chosen = accounts.filter((a) => flag('all') || wanted?.includes(a.email));
    for (const a of chosen.length ? chosen : accounts) {
      console.log(`${a.email} (${a.role})${taken.has(a.email) ? ` - already in ${name}, left as it is` : ''}`);
    }
    if (!wanted && !flag('all')) {
      console.log('Nothing copied. Add --all, or --email with the addresses to copy (separated by commas).');
      return;
    }
    const ids = chosen.filter((a) => !taken.has(a.email)).map((a) => a.id);
    if (!ids.length) {
      console.log('Nothing to copy.');
      return;
    }

    // One snapshot of the source; everything arrives in the target or nothing does.
    const rows = await from.$transaction(async (tx) => {
      const read: { table: string; n: number; json: string }[] = [];
      for (const [table, where] of COPIED) {
        const [r] = await tx.$queryRawUnsafe<{ n: number; json: string }[]>(
          `SELECT count(*)::int AS n, coalesce(jsonb_agg(to_jsonb(t) ${RESET[table] ?? ''}), '[]')::text AS json FROM ${table} t WHERE ${where}`, ids,
        );
        read.push({ table, ...r });
      }
      const [{ n }] = await tx.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM app.payments WHERE user_id = ANY($1::uuid[]) AND NOT (${PAID})`, ids,
      );
      if (n) console.log(`Not copied: ${n} payment(s) still waiting for an answer.`);
      return read;
    }, { isolationLevel: 'RepeatableRead', timeout: 60_000 });
    await to.$transaction(async (tx) => {
      for (const { table, n, json } of rows) {
        const done = await tx.$executeRawUnsafe(
          `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, json,
        );
        if (done !== n) throw new UsageError(`${table}: ${done} of ${n} rows; nothing was copied.`);
      }
    }, { timeout: 60_000 });
    console.log(`Copied ${ids.length} account(s) into ${name}:`);
    for (const { table, n } of rows) if (n) console.log(`  ${table}: ${n}`);
  } finally {
    await Promise.all([from.$disconnect(), to.$disconnect()]);
  }
}

function publicOrigin(): string | null {
  if (flag('local')) return null;
  const raw = arg('url');
  let url: URL | null = null;
  try {
    url = raw ? new URL(raw) : null;
  } catch {
    url = null;
  }
  if (!url || url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
    throw new UsageError('Give --url https://your-domain (no path), or --local.');
  }
  return url.origin;
}

function backendEnv(databaseUrl: string, name: string, port: number, origin: string | null): NodeJS.ProcessEnv {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new UsageError('JWT_SECRET is not set in .env.');
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Development settings that must not reach the public server.
  for (const key of ['WEB_ORIGINS', 'AUTH_COOKIE_SECURE', 'SWAGGER_ENABLED', 'RATE_LIMIT_FORCE', 'APP_PUBLIC_URL']) delete env[key];
  Object.assign(env, {
    NODE_ENV: 'production',
    PORT: String(port),
    // The tunnel connects from this computer. Another one on the same network must not reach the port: TRUST_PROXY
    // believes the X-Forwarded-For of whoever connects, so it could make up its address and pass the rate limits.
    LISTEN_HOST: '127.0.0.1',
    DATABASE_URL: databaseUrl,
    // Tokens of the development server are not valid here, and the reverse.
    JWT_SECRET: createHmac('sha256', secret).update(`public-host:${name}`).digest('hex'),
    WEB_DIST_DIR: WEB_DIST,
    APP_LOG_LEVEL: 'warn',
  });
  if (origin) {
    env.TRUST_PROXY = '1'; // cloudflared
    env.APP_PUBLIC_URL = origin;
    env.VNPAY_RETURN_URL = `${origin}/account/payment-result`;
    if (env.EMAIL_DELIVERY !== 'smtp') env.EMAIL_DELIVERY = 'disabled'; // dev-log is refused in production
  } else {
    env.TRUST_PROXY = '0';
    env.EMAIL_DELIVERY = 'disabled';
    env.PAYMENTS = '0';
  }
  return env;
}

async function answers(url: string): Promise<boolean> {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).ok;
  } catch {
    return false;
  }
}

/** Something listens (the ML service answers 503 on /health while it loads). */
async function listens(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function waitFor(url: string, seconds: number, child: ChildProcess | null): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (await answers(url)) return;
    if (child && child.exitCode !== null) throw new UsageError('A service stopped while starting; see its messages above.');
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new UsageError(`No answer from ${url} after ${seconds} s.`);
}

async function start(): Promise<void> {
  const origin = publicOrigin();
  const port = Number(arg('port') ?? '3200');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UsageError('--port must be a port number.');
  if (!existsSync(MAIN)) throw new UsageError('Run "npm run build" in Backend/ first.');
  if (!existsSync(join(WEB_DIST, 'index.html'))) throw new UsageError('Run "npm run build" in Frontend/ first.');
  const { name, target } = databaseUrls();
  const env = backendEnv(target, name, port, origin);
  const health = `http://127.0.0.1:${port}/api/v1/health`;
  if (await listens(health)) throw new UsageError(`Port ${port} is already in use.`);

  const prisma = createPrismaClient(target);
  try {
    await prisma.user.count();
  } catch {
    throw new UsageError(`Database ${name} is not ready; run "public-host.ts setup" first.`);
  } finally {
    await prisma.$disconnect();
  }

  const children: ChildProcess[] = [];
  let stopping = false;
  const stop = (code: number) => {
    if (stopping) return;
    stopping = true;
    for (const child of children) child.kill();
    process.exitCode = code;
  };
  process.on('SIGINT', () => stop(0));
  process.on('SIGTERM', () => stop(0));
  const run = (label: string, command: string, args: string[], cwd: string, childEnv: NodeJS.ProcessEnv) => {
    const child = spawn(command, args, { cwd, env: childEnv, stdio: ['ignore', 'inherit', 'inherit'] });
    children.push(child);
    child.on('error', (error) => { console.error(`${label}: ${error.message}`); stop(1); });
    child.on('exit', () => { if (!stopping) { console.error(`${label} stopped; closing the rest.`); stop(1); } });
    return child;
  };

  try {
    const mlHealth = `${(process.env.ML_SERVICE_URL ?? 'http://127.0.0.1:8001').replace(/\/+$/, '')}/health`;
    if (!flag('no-ml')) {
      let ml: ChildProcess | null = null;
      if (!(await listens(mlHealth))) {
        console.log('Starting the ML service (about 3 GB of memory, 1-2 minutes)...');
        ml = run('ML service', join(ROOT, 'venv', 'Scripts', 'python.exe'), [join(ROOT, 'ML', 'src', 'service', 'server.py')], ROOT, process.env);
      }
      await waitFor(mlHealth, 600, ml);
    }
    const backend = run('Backend', process.execPath, [MAIN], BACKEND, env);
    await waitFor(health, 90, backend);
  } catch (error) {
    stop(1);
    throw error;
  }
  console.log(`Ready on http://localhost:${port} with database ${name}.`);
  if (origin) console.log(`Public address: ${origin} (once the tunnel sends it to http://127.0.0.1:${port}).`);
  console.log(`E-mail: ${env.EMAIL_DELIVERY}. Press Ctrl+C to stop.`);
}

async function main(): Promise<void> {
  if (process.env.PUBLIC_NO_DOTENV !== '1') config({ path: join(ROOT, '.env'), quiet: true } as never);
  const command = process.argv[2];
  if (command === 'setup') await setup();
  else if (command === 'admin') admin();
  else if (command === 'copy') await copy();
  else if (command === 'start') await start();
  else throw new UsageError('Usage: public-host.ts setup | admin --email <address> | copy [--all | --email <a,b>] | start --url https://your-domain | start --local');
}

main().catch((error) => {
  // Driver errors can carry connection details: only their code is shown.
  console.error(error instanceof UsageError ? error.message : `Failed (${(error as { code?: string })?.code ?? 'unknown error'}).`);
  process.exitCode = 1;
});
