/**
 * prisma/whoami-db.ts
 *
 * Prints every Artist row directly from the database. Use this instead of
 * GET /api/dev/whoami when you don't want to deal with the Clerk browser
 * session cookie -- that route requires currentUser() to resolve, i.e. you'd
 * have to be logged into the app in a browser and hit the URL there, not via
 * curl. This script talks to Postgres directly with the same DATABASE_URL
 * every other prisma/*.ts script in this repo uses, so it works from a plain
 * terminal with no auth step.
 *
 * Usage:
 *   npx tsx prisma/whoami-db.ts
 */

import path from 'path';
import { config }       from 'dotenv';
import { PrismaClient } from '@prisma/client';
import { PrismaPg }     from '@prisma/adapter-pg';
import { Pool }         from 'pg';

config({ path: path.resolve(process.cwd(), '.env.local') });
config({ path: path.resolve(process.cwd(), '.env') });

const pool    = new Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma  = new PrismaClient({ adapter });

async function main() {
  const artists = await prisma.artist.findMany({
    select: {
      id:    true,
      name:  true,
      email: true,
      _count: { select: { clients: true, captureSessions: true } },
    },
    orderBy: { createdAt: 'asc' },
  });

  if (artists.length === 0) {
    console.error('\nNo Artist rows found in the database.\n');
    process.exit(1);
  }

  console.log('\n══ Artists in database ══════════════════════════════════════\n');
  for (const a of artists) {
    console.log(`  ${a.id}   ${a.name.padEnd(20)} ${a.email}   (${a._count.clients} clients, ${a._count.captureSessions} sessions)`);
  }
  console.log('');
  if (artists.length === 1) {
    console.log(`  SEED_ARTIST_ID=${artists[0].id}\n`);
  } else {
    console.log('  More than one Artist row exists -- pick the right id above for SEED_ARTIST_ID.\n');
  }
}

main()
  .catch(err => { console.error(err); process.exit(1); })
  .finally(async () => { await prisma.$disconnect(); await pool.end(); });
