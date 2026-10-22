/**
 * Confirms the card-frame orientation of every stored TOP_DOWN capture,
 * read-only, straight from the live database.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/check-card-orientation.ts "ZZ Stacey Test 02"
 *   npx tsx --tsconfig tsconfig.json scripts/check-card-orientation.ts --session <captureSessionId>
 *
 * Writes nothing. Reads h_matrix, reports what frame each capture is in, and
 * shows what the read-time correction would do. This is the evidence for
 * whether the portrait inversion is real on these specific images.
 */

import { readFileSync } from 'node:fs';

function loadEnvLocal(): void {
  let raw: string;
  try {
    raw = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split('\n')) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    const [, key, value] = match;
    if (process.env[key] !== undefined) continue;
    process.env[key] = value.trim().replace(/^["']|["']$/g, '');
  }
}

loadEnvLocal();

async function main(): Promise<void> {
  const { prisma } = await import('@/lib/prisma');
  const { resolveCardFrame } = await import('@/lib/measure/card-frame');

  const args = process.argv.slice(2);
  const sessionFlag = args.indexOf('--session');
  const sessionId = sessionFlag >= 0 ? args[sessionFlag + 1] : null;
  const clientName = sessionFlag >= 0 ? null : args[0];

  if (!sessionId && !clientName) {
    console.error('Usage: check-card-orientation.ts "<client name>" | --session <id>');
    process.exit(1);
  }

  const session = sessionId
    ? await prisma.captureSession.findUnique({
        where: { id: sessionId },
        include: { client: true },
      })
    : await prisma.captureSession.findFirst({
        where: { client: { name: clientName! } },
        orderBy: { createdAt: 'desc' },
        include: { client: true },
      });

  if (!session) {
    console.error('No capture session found for that client / id.');
    process.exit(1);
  }

  const images = await prisma.captureImage.findMany({
    where: { sessionId: session.id, imageType: 'TOP_DOWN' },
    orderBy: { sequenceNumber: 'asc' },
    select: { id: true, hand: true, finger: true, sequenceNumber: true, h_matrix: true },
  });

  console.log(`\nclient  : ${session.client.name}`);
  console.log(`session : ${session.id}`);
  console.log(`status  : ${session.status}`);
  console.log(`top-down images: ${images.length}\n`);

  let inverted = 0;
  let landscape = 0;
  let missing = 0;

  console.log(
    'seq  hand  finger   edgeRatio  anisotropy  verdict',
  );
  console.log('---  ----  -------  ---------  ----------  -------------------');

  for (const img of images) {
    const label = `${String(img.sequenceNumber).padStart(3)}  ${img.hand.padEnd(5)} ${img.finger.padEnd(7)}`;

    if (img.h_matrix === null) {
      missing++;
      console.log(`${label}       —           —      no card detected (h_matrix null)`);
      continue;
    }

    const { diagnosis } = resolveCardFrame(img.h_matrix as never);

    if (diagnosis.correctionApplied) inverted++;
    else landscape++;

    console.log(
      `${label}  ${diagnosis.observedEdgeRatio.toFixed(4).padStart(9)}  ` +
        `${diagnosis.storedAnisotropy.toFixed(4).padStart(10)}  ` +
        `${diagnosis.correctionApplied ? 'PORTRAIT — inverted' : 'landscape — ok'}`,
    );
  }

  console.log('\nreference values:');
  console.log('  correct frame   → edgeRatio ≈ 1.5858,  anisotropy ≈ 1.00');
  console.log('  inverted frame  → edgeRatio ≈ 0.6306,  anisotropy ≈ 2.51');
  console.log(
    `\nsummary: ${inverted} inverted, ${landscape} ok, ${missing} without a card.`,
  );

  if (inverted > 0) {
    console.log(
      '\nInverted captures will be corrected at read time by /api/measure/chord.',
    );
    console.log('Nothing in the database or R2 has been modified by this script.');
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('check failed:', err);
  process.exit(1);
});
