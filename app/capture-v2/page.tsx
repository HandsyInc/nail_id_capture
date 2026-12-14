import CaptureV2Client from '@/components/capture-v2/CaptureV2Client';
import { validateCaptureToken } from '@/lib/capture-token';
import { prisma } from '@/lib/prisma';

/**
 * PUBLIC, token-gated participant capture entry point.
 *
 * This page previously rendered the entire capture flow for any query
 * string at all — including a mistyped token, an expired one, or no token
 * whatsoever — and only surfaced the problem after the 30th photo, at
 * which point the participant's work was unrecoverable. The token is now
 * checked here, on the server, before the camera is ever offered.
 *
 * The check is a database read, so this route must not be cached or
 * prerendered: an expired link has to read as expired the moment it
 * expires, not whenever a cached shell happens to be revalidated.
 */
export const dynamic = 'force-dynamic';

export default async function CaptureV2Page({
  searchParams,
}: {
  searchParams: { token?: string; debug?: string; native?: string; lite?: string };
}) {
  const result = await validateCaptureToken(searchParams?.token);

  if (!result.ok) {
    return <CaptureLinkProblem title={result.title} message={result.message} />;
  }

  // Lite links (`lite=1`, Dec 14, 2026), for phones with little memory: look
  // up the photos already saved so a reopened link picks up where it left
  // off. Other links skip this lookup entirely.
  const lite = searchParams?.lite === '1';
  let alreadySaved: number[] = [];
  if (lite) {
    try {
      const saved = await prisma.captureImage.findMany({
        where: { sessionId: result.sessionId },
        select: { sequenceNumber: true },
      });
      alreadySaved = saved.map((s) => s.sequenceNumber);
    } catch (error) {
      // Not fatal: she just starts from the first photo.
      console.error('[capture-v2] lite resume lookup failed', error);
    }
  }

  return (
    <CaptureV2Client
      token={result.token}
      shotIndexes={result.shotIndexes}
      debug={searchParams?.debug === '1'}
      // Front and side shots use the phone's own camera (tap-to-focus) by
      // default from Dec 10, 2026. `native=rear` opens the back camera;
      // `native=0` goes back to the in-page camera.
      nativeProfile={searchParams?.native === 'rear' ? 'rear' : searchParams?.native === '0' ? null : 'front'}
      lite={lite}
      alreadySaved={alreadySaved}
    />
  );
}

/**
 * Participant-facing failure screen. Deliberately says nothing about
 * tokens, sessions, or databases, and offers no retry button — none of
 * these states can be fixed by the participant, so every message points
 * them back to their nail artist instead of implying otherwise.
 */
function CaptureLinkProblem({
  title,
  message,
}: {
  title: string;
  message: string;
}) {
  return (
    <div className="min-h-screen bg-black flex flex-col items-center justify-center px-6 py-10 text-white">
      <div className="w-full max-w-sm space-y-4 text-center">
        <div className="text-4xl" aria-hidden="true">
          🔗
        </div>
        <h1 className="text-xl font-bold text-gray-100">{title}</h1>
        <p className="text-sm text-gray-400 leading-relaxed">{message}</p>
      </div>
    </div>
  );
}
