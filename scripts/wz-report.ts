/**
 * Read-only W(z) report for a participant.
 *
 *   npx tsx --tsconfig tsconfig.json scripts/wz-report.ts "ZZ Stacey Test 02"
 *   npx tsx --tsconfig tsconfig.json scripts/wz-report.ts --session <captureSessionId>
 *
 * Confirms how many W(z) records are saved, prints the raw pixel widths, the
 * derived retention percentages, and the L_mm the calibration transform
 * would give. Writes nothing — this is the evidence you look at before
 * pressing Apply in Prepare Geometry.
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
  const { HAND_FINGERS } = await import('@/lib/canonical-geometry');
  const { deriveRetentions, deriveLmm, STATION_KEYS } = await import('@/lib/measure/wz-derive');

  const args = process.argv.slice(2);
  const sessionFlag = args.indexOf('--session');
  const sessionId = sessionFlag >= 0 ? args[sessionFlag + 1] : null;
  const clientName = sessionFlag >= 0 ? null : args[0];

  if (!sessionId && !clientName) {
    console.error('Usage: wz-report.ts "<client name>" | --session <id>');
    process.exit(1);
  }

  const session = sessionId
    ? await prisma.captureSession.findUnique({ where: { id: sessionId }, include: { client: true } })
    : await prisma.captureSession.findFirst({
        where: { client: { name: clientName! } },
        orderBy: { createdAt: 'desc' },
        include: { client: true },
      });

  if (!session) {
    console.error('No capture session found.');
    process.exit(1);
  }

  const gp = await prisma.geometryPackage.findFirst({
    where: { captureSessionId: session.id, isCurrent: true },
    orderBy: { version: 'desc' },
    select: { widthData: true },
  });

  const wz =
    ((gp?.widthData as Record<string, unknown> | null)?.wzMeasurements as Record<
      string,
      { captureImageId?: string; landmarks?: { A?: any; B?: any }; pixels?: any }
    >) ?? {};

  const saved = Object.keys(wz).filter((k) => HAND_FINGERS.includes(k));

  console.log(`\nclient  : ${session.client.name}`);
  console.log(`session : ${session.id}`);
  console.log(`W(z) records saved: ${saved.length}/10\n`);

  if (saved.length === 0) {
    console.log('Nothing saved. Open /measure/wz, complete all ten fingers,');
    console.log('then press "Save to session" in the Summary panel.\n');
    await prisma.$disconnect();
    return;
  }

  const ids = Object.values(wz).map((r) => r?.captureImageId).filter(Boolean) as string[];
  const images = await prisma.captureImage.findMany({
    where: { id: { in: ids } },
    select: { id: true, h_matrix: true },
  });
  const hById = new Map(images.map((i) => [i.id, i.h_matrix]));

  console.log('finger          W25     W50     W75    W100   max    L_mm    notes');
  console.log('------------  ------  ------  ------  ------  -----  ------  ---------------');

  let derivable = 0;
  let lmmOk = 0;

  for (const hf of HAND_FINGERS) {
    const rec = wz[hf];
    if (!rec) {
      console.log(`${hf.padEnd(12)}      —       —       —       —      —       —  no W(z) record`);
      continue;
    }

    const d = deriveRetentions(rec.pixels ?? {});
    const l = deriveLmm(rec.landmarks?.A, rec.landmarks?.B, rec.captureImageId ? hById.get(rec.captureImageId) : null);
    if (d.ok) derivable++;
    if (l.ok) lmmOk++;

    const cells = d.ok
      ? STATION_KEYS.map((k) => d.retentions[k].toFixed(2).padStart(6)).join('  ')
      : '     —       —       —       —';
    const max = d.ok ? d.maxStations.join('+').padStart(5) : '    —';
    const lm = l.ok ? l.L_mm.toFixed(2).padStart(6) : '     —';
    const note = d.ok ? (d.warnings.length ? '⚠ see warnings' : '') : `not derivable`;

    console.log(`${hf.padEnd(12)}  ${cells}  ${max}  ${lm}  ${note}`);
  }

  console.log(`\nderivable: ${derivable}/10 retentions · ${lmmOk}/10 L_mm`);
  console.log('\nW25–W100 are retention percentages of each finger\'s own sampled maximum.');
  console.log('W0 is excluded. Exactly one station per finger should read 100.00.');
  console.log('L_mm is card-calibrated and inherits the h=25 / D=269 depth assumption —');
  console.log('review it before entering; it is never auto-applied.\n');

  for (const hf of HAND_FINGERS) {
    const rec = wz[hf];
    if (!rec) continue;
    const d = deriveRetentions(rec.pixels ?? {});
    const l = deriveLmm(rec.landmarks?.A, rec.landmarks?.B, rec.captureImageId ? hById.get(rec.captureImageId) : null);
    const warnings = [...(d.ok ? d.warnings : [d.reason]), ...(l.ok ? [] : [l.reason])].filter(Boolean);
    if (warnings.length) {
      console.log(`${hf}:`);
      for (const w of warnings) console.log(`  - ${w}`);
    }
  }

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('report failed:', err);
  process.exit(1);
});
