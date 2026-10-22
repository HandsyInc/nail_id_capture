/**
 * Read-only: what has each feedback LINK actually recorded?
 *
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-status.ts "ZZ Stacey Test 02"
 *   npx tsx --tsconfig tsconfig.json scripts/feedback-status.ts --bundle set_<uuid>
 *
 * Reports per link, not per client. The previous version asked whether the
 * client had ANY submitted row and answered yes on the strength of an
 * unrelated single-style link — reporting a combined bundle as successful
 * while all three of its rows were still PENDING. A verdict about one link
 * is now computed only from that link's own rows.
 *
 * Writes nothing.
 */

import { readFileSync } from 'node:fs';

import type { FeedbackRowLike } from '@/lib/feedback-bundle-status';

function loadEnvLocal(): void {
  let raw: string;
  try {
    raw = readFileSync(new URL('../.env.local', import.meta.url), 'utf8');
  } catch {
    return;
  }
  for (const line of raw.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
}

loadEnvLocal();

async function main(): Promise<void> {
  const { prisma } = await import('@/lib/prisma');
  const { groupFeedbackRows, verdictLine } = await import('@/lib/feedback-bundle-status');

  const args = process.argv.slice(2);
  const bundleFlag = args.indexOf('--bundle');
  const bundleToken = bundleFlag >= 0 ? args[bundleFlag + 1] : null;
  const clientName = bundleFlag >= 0 ? null : args[0];

  if (!bundleToken && !clientName) {
    console.error('Usage: feedback-status.ts "<client name>" | --bundle <set_token>');
    process.exit(1);
  }

  const where = bundleToken ? { bundleToken } : { client: { name: clientName! } };

  const dbRows = await prisma.validationFeedback.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: {
      client: { select: { name: true } },
      lockedPrediction: { select: { shape: true } },
    },
  });

  if (dbRows.length === 0) {
    console.log('\nNo feedback rows matched.\n');
    await prisma.$disconnect();
    return;
  }

  const rows: FeedbackRowLike[] = dbRows.map((r) => ({
    token: r.token,
    bundleToken: r.bundleToken,
    shape: r.lockedPrediction.shape,
    status: r.status,
    submittedAt: r.submittedAt,
    fingerCount: Object.keys((r.items as Record<string, unknown> | null) ?? {}).length,
  }));

  console.log(`\nclient: ${dbRows[0].client.name}`);
  console.log(`feedback rows: ${rows.length}`);

  const groups = groupFeedbackRows(rows);
  const combined = groups.filter((g) => g.kind === 'combined');
  const single = groups.filter((g) => g.kind === 'single');
  console.log(`links: ${combined.length} combined, ${single.length} single-style\n`);

  for (const group of groups) {
    const heading =
      group.kind === 'combined'
        ? `COMBINED  /try-these/set/${group.key}`
        : `SINGLE    /try-these/${group.key}`;
    console.log(heading);

    for (const row of group.rows) {
      console.log(
        `    ${row.shape.padEnd(9)}  ${row.status.padEnd(9)}  ` +
          `${(row.submittedAt ? row.submittedAt.toISOString().slice(0, 19) : '—').padEnd(20)}  ` +
          `${row.fingerCount} finger${row.fingerCount === 1 ? '' : 's'}`,
      );
    }

    console.log(`    → ${verdictLine(group)}\n`);
  }

  console.log(
    'A combined link counts as submitted only when EVERY row in that bundle is\n' +
      'submitted. A submitted single-style link says nothing about a bundle.\n',
  );

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('status check failed:', err);
  process.exit(1);
});
