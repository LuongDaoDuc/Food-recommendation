/**
 * Sample pictures for the sponsors, sponsored products and campaigns that are in the database
 * (user request 2026-12-21). The pictures are free-licence photos (Wikimedia Commons: public domain,
 * CC0, CC BY, CC BY-SA); each one's source page, author and licence is in sponsor-images/manifest.json.
 *
 *   list        print every sponsor, product and campaign and whether it has a picture
 *   verify      check that each row of the manifest has a picture whose sha256 is that of its file
 *   upload      store each picture of the manifest through AdminSponsoredService (same checks as the
 *               Admin page: JPEG/PNG/WebP, at most 512 KB; same audit event admin.*), as the oldest active
 *               administrator, with a reason. Rows that already have a picture are left alone unless --force.
 *
 * Downloading and resizing is done by sponsor-images/download.py (Python + Pillow) into sponsor-images/files/.
 * Run from Backend/: npx ts-node scripts/sponsor-images.ts <command> [--force]
 */
import { config } from 'dotenv';
import { join } from 'node:path';
if (process.env.UI_NO_DOTENV !== '1') config({ path: join(__dirname, '..', '..', '.env'), quiet: true } as never);

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { USABLE_ADMIN } from '../src/auth/usable-admin';
import { PrismaService } from '../src/prisma/prisma.service';
import { AdminSponsoredService } from '../src/sponsored/admin-sponsored.service';

const DIR = join(__dirname, 'sponsor-images');
const REASON = 'Sample illustration: free-licence photo (source and licence in scripts/sponsor-images/manifest.json)';

interface Entry { kind: 'sponsor' | 'product' | 'campaign'; id: string; name: string; file: string; source: string; author: string; licence: string }

async function list(prisma: PrismaService) {
  const sponsors = await prisma.sponsor.findMany({ orderBy: { createdAt: 'asc' } });
  const products = await prisma.sponsoredProduct.findMany({ orderBy: { createdAt: 'asc' } });
  const campaigns = await prisma.sponsorCampaign.findMany({ orderBy: { createdAt: 'asc' } });
  const out = {
    sponsors: sponsors.map((s) => ({ id: s.id, name: s.name, description: s.description, active: s.active, sample: s.sample, hasLogo: !!s.logoImageId })),
    products: products.map((p) => ({ id: p.id, sponsorId: p.sponsorId, name: p.name, kind: p.kind, sideFoodKey: p.sideFoodKey, description: p.description, active: p.active, hasImage: !!p.imageId })),
    campaigns: campaigns.map((c) => ({ id: c.id, sponsorId: c.sponsorId, name: c.name, headline: c.headline, productIds: c.productIds, disabled: !!c.disabledAt, hasImage: !!c.imageId })),
  };
  console.log(JSON.stringify(out, null, 1));
}

async function upload(prisma: PrismaService, force: boolean) {
  const admin = await prisma.user.findFirst({ where: USABLE_ADMIN, orderBy: { createdAt: 'asc' } });
  if (!admin) throw new Error('No active administrator.');
  const service = new AdminSponsoredService(prisma);
  const entries = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as Entry[];
  const done: string[] = []; const skipped: string[] = [];
  for (const e of entries) {
    const buffer = readFileSync(join(DIR, 'files', e.file));
    const file = { buffer, size: buffer.length, mimetype: 'application/octet-stream' };
    const has = e.kind === 'sponsor'
      ? !!(await prisma.sponsor.findUnique({ where: { id: e.id } }))?.logoImageId
      : e.kind === 'product'
        ? !!(await prisma.sponsoredProduct.findUnique({ where: { id: e.id } }))?.imageId
        : !!(await prisma.sponsorCampaign.findUnique({ where: { id: e.id } }))?.imageId;
    if (has && !force) { skipped.push(`${e.kind} ${e.name}`); continue; }
    if (e.kind === 'sponsor') await service.setSponsorLogo(admin.id, e.id, file, REASON);
    else if (e.kind === 'product') await service.setProductImage(admin.id, e.id, file, REASON);
    else await service.setCampaignImage(admin.id, e.id, file, REASON);
    done.push(`${e.kind} ${e.name} (${Math.round(buffer.length / 1024)} KB)`);
  }
  console.log(JSON.stringify({ uploaded: done.length, skipped: skipped.length, done, skippedRows: skipped }, null, 1));
}

async function verify(prisma: PrismaService) {
  const entries = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8')) as Entry[];
  const rows = [];
  for (const e of entries) {
    const imageId = e.kind === 'sponsor'
      ? (await prisma.sponsor.findUnique({ where: { id: e.id } }))?.logoImageId
      : e.kind === 'product'
        ? (await prisma.sponsoredProduct.findUnique({ where: { id: e.id } }))?.imageId
        : (await prisma.sponsorCampaign.findUnique({ where: { id: e.id } }))?.imageId;
    const image = imageId ? await prisma.sponsorImage.findUnique({ where: { id: imageId } }) : null;
    const fileSha = createHash('sha256').update(readFileSync(join(DIR, 'files', e.file))).digest('hex');
    rows.push({ kind: e.kind, name: e.name, contentType: image?.contentType ?? null, same: image?.sha256 === fileSha });
  }
  console.log(JSON.stringify({ total: rows.length, matching: rows.filter((r) => r.same).length, rows }, null, 1));
}

async function main() {
  const [command = 'list', ...rest] = process.argv.slice(2);
  const prisma = new PrismaService();
  try {
    if (command === 'list') await list(prisma);
    else if (command === 'verify') await verify(prisma);
    else if (command === 'upload') await upload(prisma, rest.includes('--force'));
    else throw new Error(`Unknown command ${command}`);
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
