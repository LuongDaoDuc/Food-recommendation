/**
 * SMTP login check for a 535 (authentication failed) error. Reads the root
 * .env the same way the Backend does, checks the shape of the settings and
 * tries one SMTP login (no e-mail is sent). Never prints the user, password
 * or any other value; writes no file.
 *
 *   (Backend)  npx ts-node --transpile-only scripts/smtp-login-check.ts
 */
import { config } from 'dotenv';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createTransport } from 'nodemailer';

config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

function present(name: string): boolean {
  return (process.env[name] ?? '') !== '';
}

async function main() {
  // Was the file really saved, and is a key defined twice (the last one wins)?
  const envPath = join(__dirname, '..', '..', '.env');
  console.log(`.env last saved: ${statSync(envPath).mtime.toLocaleString()} (now ${new Date().toLocaleString()})`);
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const name of ['EMAIL_DELIVERY', 'NODE_ENV', 'SMTP_USER', 'SMTP_PASSWORD']) {
    const count = lines.filter((l) => new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(l)).length;
    console.log(`Lines defining ${name}: ${count}${count > 1 ? '  <- duplicate: the LAST one is used' : ''}`);
  }
  for (const name of ['EMAIL_DELIVERY', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'EMAIL_FROM']) {
    console.log(`${name}: ${present(name) ? 'set' : 'MISSING'}`);
  }
  // Not secrets: the delivery mode decides whether the Backend uses SMTP at all.
  console.log(`EMAIL_DELIVERY value used: ${process.env.EMAIL_DELIVERY ?? '(unset)'}  NODE_ENV: ${process.env.NODE_ENV ?? '(unset)'}`);
  const host = process.env.SMTP_HOST ?? '';
  const port = Number(process.env.SMTP_PORT ?? 587);
  const secure = process.env.SMTP_SECURE === 'true';
  const user = process.env.SMTP_USER ?? '';
  const password = process.env.SMTP_PASSWORD ?? '';
  const from = process.env.EMAIL_FROM ?? '';

  console.log(`\nSMTP_HOST is smtp.gmail.com: ${host === 'smtp.gmail.com'}  port=${port} secure=${secure}`);
  console.log(`SMTP_USER looks like a full address (has @): ${user.includes('@')}`);
  console.log(`SMTP_USER has spaces or quotes: ${/[\s"']/.test(user)}`);
  console.log(`SMTP_USER domain: ${user.split('@')[1] ?? '-'}  local part length: ${(user.split('@')[0] ?? '').length}`);
  console.log(`SMTP_PASSWORD length: ${password.length} (Gmail App Password = 16 letters, no spaces)`);
  console.log(`SMTP_PASSWORD has spaces: ${/\s/.test(password)}  has quotes: ${/["']/.test(password)}`);
  console.log(`SMTP_PASSWORD only letters a-z: ${/^[a-z]+$/i.test(password)}`);
  const fromAddress = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  console.log(`EMAIL_FROM address equals SMTP_USER: ${fromAddress !== '' && fromAddress === user.trim().toLowerCase()}`);

  const transport = createTransport({ host, port, secure, auth: user ? { user, pass: password } : undefined });
  try {
    await transport.verify();
    console.log('\nSMTP login: OK');
  } catch (error) {
    const e = error as { code?: string; responseCode?: number; response?: string };
    console.log(`\nSMTP login: FAILED code=${e.code ?? '-'} responseCode=${e.responseCode ?? '-'}`);
    // The server's reply text (no credentials in it), e.g. Gmail 5.7.8 / 5.7.9.
    if (e.response) console.log(`Server reply: ${e.response.replace(/\s+/g, ' ').slice(0, 300)}`);
  } finally {
    transport.close();
  }
}

void main();
