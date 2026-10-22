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
  const clients = await prisma.client.findMany({
    where: { name: 'Alexa' },
    select: {
      id: true, name: true, email: true, status: true, handsyFitId: true,
      captureSessions: {
        select: {
          id: true, status: true, captureLinkToken: true, submittedAt: true,
          images: { select: { imageType: true }, distinct: ['imageType'] },
          geometryPackages: { select: { id: true, version: true, isCurrent: true, icData: true, longitudinalData: true } },
        },
      },
    },
  });
  console.log(JSON.stringify(clients, null, 2));
}

main().catch(e => { console.error(e); process.exit(1); }).finally(async () => { await prisma.$disconnect(); await pool.end(); });
