/**
 * Create an active, already-verified account directly in PostgreSQL.
 * This is the operator bootstrap for Admin accounts (there is no public
 * admin registration) and a quick way to get a test User.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/create-user.ts --email you@example.com --role admin
 *
 * The password is typed at a hidden prompt (twice). For automation only,
 * it can be passed in CREATE_USER_PASSWORD instead; it is never printed.
 * There is no default password. Existing e-mails are never modified.
 */
import { PrismaClient } from '@prisma/client';
import { createPrismaClient } from '../src/prisma/prisma-client-options';
import * as argon2 from 'argon2';
import { config } from 'dotenv';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  PROVISION_ROLES,
  ProvisionRole,
  ProvisioningError,
  provisionAccount,
} from '../src/auth/account-provisioning';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const output = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    let prompted = false;
    output._writeToOutput = (s: string) => {
      if (!prompted) {
        output.output.write(s);
        prompted = true;
      } else if (s.includes('\n')) {
        output.output.write('\n');
      }
    };
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function main() {
  const email = arg('email');
  const role = (arg('role') ?? 'user') as ProvisionRole;
  if (!email || !PROVISION_ROLES.includes(role)) {
    console.error('Usage: create-user.ts --email <address> [--role user|admin]');
    process.exit(2);
  }
  let password = process.env.CREATE_USER_PASSWORD;
  if (!password) {
    if (!process.stdin.isTTY) {
      console.error('No terminal for the password prompt; set CREATE_USER_PASSWORD instead.');
      process.exit(2);
    }
    password = await askHidden('Password (8-128 characters, with a digit and a special character): ');
    const again = await askHidden('Repeat password: ');
    if (password !== again) {
      console.error('Passwords do not match; nothing was created.');
      process.exit(2);
    }
  }
  const prisma = createPrismaClient();
  try {
    const result = await provisionAccount(
      prisma,
      (p) => argon2.hash(p, { type: argon2.argon2id }),
      { email, password, role },
    );
    console.log(`Created ${result.role} ${result.email} (id ${result.id}); e-mail already verified.`);
  } catch (error) {
    console.error(error instanceof ProvisioningError ? error.message : 'Account creation failed.');
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

void main();
